import { describe, it, expect, vi } from "vitest";
import { VolumePlanService } from "../../../src/modules/ingestion/volume-plan.service.js";
import type { MangaDexClient } from "../../../src/modules/ingestion/mangadex.client.js";
import type { AniListClient, AniListMangaInfo } from "../../../src/modules/ingestion/anilist.client.js";
import type { MangaDexAggregateResponse, MangaDexMangaData } from "../../../src/modules/ingestion/ingestion.types.js";
import { AppError } from "../../../src/shared/errors/AppError.js";

function manga(id: string, title: string): MangaDexMangaData {
  return {
    id,
    type: "manga",
    attributes: {
      title: { en: title },
      altTitles: [],
      description: {},
      status: "ongoing",
      contentRating: "safe",
      tags: [],
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    relationships: [],
  } as unknown as MangaDexMangaData;
}

function aggregate(volumes: Record<string, string[]>): MangaDexAggregateResponse {
  return {
    result: "ok",
    volumes: Object.fromEntries(
      Object.entries(volumes).map(([volume, chapters]) => [
        volume,
        {
          volume,
          count: chapters.length,
          chapters: Object.fromEntries(
            chapters.map((chapter) => [chapter, { chapter, id: `id-${chapter}`, others: [], count: 1 }])
          ),
        },
      ])
    ),
  };
}

function anilistInfo(overrides: Partial<AniListMangaInfo> = {}): AniListMangaInfo {
  return { id: 1, title: "Series", status: "FINISHED", volumes: null, chapters: null, ...overrides };
}

function makeService(options: {
  candidates?: MangaDexMangaData[];
  byId?: MangaDexMangaData;
  aggregate?: MangaDexAggregateResponse;
  aggregateError?: Error;
  anilist?: AniListMangaInfo | null;
}) {
  const mangadex = {
    searchMangaCandidates: vi.fn().mockResolvedValue(options.candidates ?? []),
    getManga: vi.fn().mockResolvedValue(options.byId),
    getAggregateAllLanguages: options.aggregateError
      ? vi.fn().mockRejectedValue(options.aggregateError)
      : vi.fn().mockResolvedValue(options.aggregate ?? aggregate({})),
  };
  const anilist = { findManga: vi.fn().mockResolvedValue(options.anilist ?? null) };

  const service = new VolumePlanService(
    mangadex as unknown as MangaDexClient,
    anilist as unknown as AniListClient
  );
  return { service, mangadex, anilist };
}

const VALID_ID = "d7d6829b-ceab-4346-a033-22387aeff297";

describe("VolumePlanService", () => {
  it("builds a plan from the MangaDex map found by title", async () => {
    const { service, mangadex } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1", "2", "3"], "2": ["4", "5", "6"] }),
    });

    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2", "3", "4"] });

    expect(mangadex.searchMangaCandidates).toHaveBeenCalledWith("Series", 5);
    expect(plan.source).toBe("mangadex");
    expect(plan.mangadex?.id).toBe(VALID_ID);
    expect(plan.volumes.map((v) => [v.number, v.status])).toEqual([
      [1, "complete"],
      [2, "partial"],
    ]);
    expect(plan.progress.mangadexVolumesMapped).toBe(2);
    expect(plan.progress.mangadexLastMappedChapter).toBe("6");
  });

  it("prefers the candidate whose title matches exactly over the most followed one", async () => {
    const { service } = makeService({
      candidates: [manga("spin-off-id", "Series: Side Story"), manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1"] }),
    });

    const plan = await service.buildPlan({ title: "series", chapters: ["1"] });
    expect(plan.mangadex?.id).toBe(VALID_ID);
  });

  it("uses the MangaDex URL when it is given, without searching by title", async () => {
    const { service, mangadex } = makeService({
      byId: manga(VALID_ID, "Series"),
      aggregate: aggregate({ "1": ["1", "2"] }),
    });

    const plan = await service.buildPlan({
      mangadex: `https://mangadex.org/title/${VALID_ID}/series`,
      chapters: ["1", "2"],
    });

    expect(mangadex.searchMangaCandidates).not.toHaveBeenCalled();
    expect(mangadex.getManga).toHaveBeenCalledWith(VALID_ID);
    expect(plan.source).toBe("mangadex");
  });

  it("rejects a MangaDex value that is not a URL or an id", async () => {
    const { service } = makeService({});
    await expect(service.buildPlan({ mangadex: "not-a-url", chapters: ["1"] })).rejects.toBeInstanceOf(AppError);
  });

  it("rejects a list without any readable chapter number", async () => {
    const { service } = makeService({});
    await expect(service.buildPlan({ title: "Series", chapters: ["Extra", "Omake"] })).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      statusCode: 400,
    });
  });

  it("warns about the folders it could not read but keeps going", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1", "2"] }),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2", "Extra"] });
    expect(plan.warnings.some((w) => w.code === "INVALID_CHAPTERS")).toBe(true);
    expect(plan.source).toBe("mangadex");
  });

  it("warns when MangaDex maps fewer volumes than AniList reports", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1", "2"], "2": ["3", "4"] }),
      anilist: anilistInfo({ volumes: 16 }),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2", "3", "4"] });
    expect(plan.warnings.map((w) => w.code)).toContain("VOLUME_COUNT_MISMATCH");
  });

  it("looks the series up on AniList by its MangaDex title first, then by what the admin typed", async () => {
    const { service, anilist } = makeService({
      candidates: [manga(VALID_ID, "Canonical Title")],
      aggregate: aggregate({ "1": ["1"] }),
    });
    anilist.findManga.mockResolvedValueOnce(null).mockResolvedValueOnce(anilistInfo({ volumes: 3 }));

    const plan = await service.buildPlan({ title: "Canonical Titel", chapters: ["1"] });

    expect(anilist.findManga.mock.calls.map((call) => call[0])).toEqual(["Canonical Title", "Canonical Titel"]);
    expect(plan.progress.anilist?.volumes).toBe(3);
  });

  it("tells the admin when the series is still running", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1", "2"] }),
      anilist: anilistInfo({ status: "RELEASING" }),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2"] });
    expect(plan.warnings.map((w) => w.code)).toContain("SERIES_ONGOING");
    expect(plan.progress.anilist?.status).toBe("RELEASING");
  });

  it("reports the chapters that no volume claims", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({ "1": ["1", "2", "3"] }),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2", "3", "4", "5"] });
    expect(plan.unassignedChapters).toEqual(["4", "5"]);
    expect(plan.warnings.map((w) => w.code)).toContain("UNASSIGNED_CHAPTERS");
  });

  it("splits evenly when MangaDex has no map and AniList says the series is finished", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Pluto")],
      aggregate: aggregate({}),
      anilist: anilistInfo({ status: "FINISHED", volumes: 8 }),
    });
    const chapters = Array.from({ length: 64 }, (_, i) => String(i + 1));

    const plan = await service.buildPlan({ title: "Pluto", chapters });

    expect(plan.source).toBe("estimated");
    expect(plan.volumes).toHaveLength(8);
    expect(plan.volumes.every((v) => v.status === "estimated")).toBe(true);
    expect(plan.warnings.map((w) => w.code)).toContain("ESTIMATED");
  });

  it("does not guess a split for a series that is still running", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregate: aggregate({}),
      anilist: anilistInfo({ status: "RELEASING", volumes: 3 }),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2", "3"] });
    expect(plan.source).toBe("none");
    expect(plan.volumes).toEqual([]);
    expect(plan.unassignedChapters).toEqual(["1", "2", "3"]);
  });

  it("returns a plan with a warning when MangaDex cannot be reached", async () => {
    const { service } = makeService({
      candidates: [manga(VALID_ID, "Series")],
      aggregateError: new Error("network down"),
    });
    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2"] });
    expect(plan.source).toBe("none");
    expect(plan.warnings.map((w) => w.code)).toContain("MANGADEX_UNAVAILABLE");
  });

  it("warns when the series is not on MangaDex", async () => {
    const { service } = makeService({ candidates: [] });
    const plan = await service.buildPlan({ title: "Unknown", chapters: ["1"] });
    expect(plan.mangadex).toBeNull();
    expect(plan.warnings.map((w) => w.code)).toContain("MANGADEX_NOT_FOUND");
  });
});

describe("VolumePlanService page estimate", () => {
  const pages = (chapters: string[], each: number) => Object.fromEntries(chapters.map((c) => [c, each]));
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

  it("groups chapters by pages when no source has volumes, keeping sub-chapters together", async () => {
    const chapters = [...range(1, 9), "9.5", ...range(10, 20)];
    const { service } = makeService({ anilist: anilistInfo({ status: "RELEASING" }) });

    const plan = await service.buildPlan({ title: "Series", chapters, chapterPages: pages(chapters, 20) });

    expect(plan.source).toBe("estimated");
    expect(plan.unassignedChapters).toEqual([]);
    expect(plan.volumes.map((v) => [v.number, v.status])).toEqual([[1, "estimated"], [2, "estimated"]]);
    expect(plan.volumes.flatMap((v) => v.chapters.map((c) => c.chapter))).toEqual(chapters);
    expect(plan.volumes[0]?.chapters.map((c) => c.chapter)).toContain("9.5");
    expect(plan.warnings.map((w) => w.code)).toContain("ESTIMATED");
  });

  it("estimates only the chapters newer than the map and numbers them after it", async () => {
    const chapters = range(1, 25);
    const { service } = makeService({
      candidates: [manga("abc", "Series")],
      aggregate: aggregate({ "1": range(1, 5), "2": range(6, 10) }),
    });

    const plan = await service.buildPlan({ title: "Series", chapters, chapterPages: pages(chapters, 20) });

    expect(plan.source).toBe("mangadex");
    expect(plan.volumes.map((v) => v.number)).toEqual([1, 2, 3, 4]);
    expect(plan.volumes[2]?.chapters[0]?.chapter).toBe("11");
    expect(plan.unassignedChapters).toEqual([]);
  });

  it("makes no page estimate when a chapter has no page count", async () => {
    const { service } = makeService({});

    const plan = await service.buildPlan({ title: "Series", chapters: ["1", "2"], chapterPages: { "1": 20 } });

    expect(plan.source).toBe("none");
    expect(plan.unassignedChapters).toEqual(["1", "2"]);
  });
});

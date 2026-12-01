import { describe, it, expect } from "vitest";
import {
  buildVolumeMap,
  estimateVolumes,
  lastMappedChapter,
  matchChaptersToVolumes,
  normalizeChapterNumber,
  normalizeUploadedChapters,
} from "../../../src/modules/ingestion/volume-plan.js";
import type { MangaDexAggregateResponse } from "../../../src/modules/ingestion/ingestion.types.js";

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

function range(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
}

describe("normalizeChapterNumber", () => {
  it("normalizes padded and trailing-zero numbers", () => {
    expect(normalizeChapterNumber("043")).toBe("43");
    expect(normalizeChapterNumber("43.30")).toBe("43.3");
    expect(normalizeChapterNumber(" 12 ")).toBe("12");
  });

  it("rejects text that is not a chapter number", () => {
    expect(normalizeChapterNumber("Extra")).toBeNull();
    expect(normalizeChapterNumber("12-13")).toBeNull();
    expect(normalizeChapterNumber("")).toBeNull();
  });
});

describe("normalizeUploadedChapters", () => {
  it("de-duplicates, sorts numerically and reports what it could not read", () => {
    const result = normalizeUploadedChapters(["10", "2", "2.0", "x", "1.5"]);
    expect(result.chapters).toEqual(["2", "1.5", "10"].sort((a, b) => Number(a) - Number(b)));
    expect(result.invalid).toEqual(["x"]);
  });
});

describe("buildVolumeMap", () => {
  it("keeps a clean sequence of volumes", () => {
    const { volumes, droppedVolumes } = buildVolumeMap(aggregate({ "1": ["1", "2"], "2": ["3", "4"] }));
    expect([...volumes.keys()]).toEqual([1, 2]);
    expect(droppedVolumes).toEqual([]);
  });

  it("ignores the 'none' bucket", () => {
    const { volumes } = buildVolumeMap(aggregate({ "1": ["1"], none: ["2", "3"] }));
    expect([...volumes.keys()]).toEqual([1]);
  });

  it("drops noisy volumes that come after a gap (Dandadan: volumes 23 and 26 in a series at volume 10)", () => {
    const { volumes, droppedVolumes } = buildVolumeMap(
      aggregate({ "1": ["1", "2"], "2": ["3", "4"], "23": ["201.5"], "26": ["225", "226"] })
    );
    expect([...volumes.keys()]).toEqual([1, 2]);
    expect(droppedVolumes).toEqual([23, 26]);
  });

  it("drops a volume that moves back in chapter numbers", () => {
    const { volumes, droppedVolumes } = buildVolumeMap(
      aggregate({ "1": ["1", "2", "3"], "2": ["2.5", "4"], "3": ["5"] })
    );
    expect([...volumes.keys()]).toEqual([1]);
    expect(droppedVolumes).toEqual([2, 3]);
  });

  it("returns nothing when volume 1 is missing", () => {
    const { volumes } = buildVolumeMap(aggregate({ "2": ["5", "6"] }));
    expect(volumes.size).toBe(0);
  });

  it("lets a volume start at the chapter where the previous one ended (Yotsuba: 83-90 then 90-97.2)", () => {
    const { volumes } = buildVolumeMap(aggregate({ "1": ["83", "90"], "2": ["90.1", "97.2"] }));
    expect([...volumes.keys()]).toEqual([1, 2]);
  });
});

describe("matchChaptersToVolumes", () => {
  // Isekai Shoukan wa Nidome desu: volume 9 lists its sub-chapters, volume 10 lists 42..46 as whole chapters.
  it("assigns exact matches, sub-chapters included", () => {
    const map = new Map<number, string[]>([
      [9, ["38", "38.1", "38.2", "38.3", "39", "40", "41"]],
    ]);
    const { volumes } = matchChaptersToVolumes(["38", "38.1", "41"], map);
    expect(volumes).toHaveLength(1);
    expect(volumes[0]?.chapters.every((c) => c.assignment === "exact")).toBe(true);
  });

  it("assigns sub-chapters the map does not list to the volume of their whole chapter", () => {
    const map = new Map<number, string[]>([
      [9, ["38", "39", "40", "41"]],
      [10, ["42", "43", "44", "45", "46"]],
    ]);
    const { volumes, unassigned } = matchChaptersToVolumes(["41", "42.1", "42.2", "42.3", "43.1", "43.2", "43.3"], map);

    expect(unassigned).toEqual([]);
    const volume10 = volumes.find((v) => v.number === 10);
    expect(volume10?.chapters.map((c) => [c.chapter, c.assignment])).toEqual([
      ["42.1", "base"],
      ["42.2", "base"],
      ["42.3", "base"],
      ["43.1", "base"],
      ["43.2", "base"],
      ["43.3", "base"],
    ]);
    // 42 and 43 are covered through their sub-chapters; 44, 45 and 46 are missing, so the volume is partial.
    expect(volume10?.missingChapters).toEqual(["44", "45", "46"]);
    expect(volume10?.status).toBe("partial");
  });

  it("marks a volume complete when every listed chapter is present", () => {
    const map = new Map<number, string[]>([[1, ["1", "2", "3"]]]);
    const { volumes } = matchChaptersToVolumes(["1", "2", "3"], map);
    expect(volumes[0]?.status).toBe("complete");
    expect(volumes[0]?.missingChapters).toEqual([]);
  });

  it("counts a whole chapter as covered when the source split it into parts (Isekai Shoukan: 20 listed, 20.1 and 20.2 present)", () => {
    const map = new Map<number, string[]>([[5, ["20", "20.1", "20.2", "21", "22"]]]);
    const { volumes } = matchChaptersToVolumes(["20.1", "20.2", "21", "22"], map);
    expect(volumes[0]?.missingChapters).toEqual([]);
    expect(volumes[0]?.status).toBe("complete");
  });

  it("still reports a part as missing when only another part of the chapter is present", () => {
    const map = new Map<number, string[]>([[5, ["20", "20.1", "20.2", "21"]]]);
    const { volumes } = matchChaptersToVolumes(["20.1", "21"], map);
    expect(volumes[0]?.missingChapters).toEqual(["20.2"]);
    expect(volumes[0]?.status).toBe("missing_extras");
  });

  it("marks a volume missing_extras when only decimal chapters are missing (Isekai NTR: 34.5)", () => {
    const map = new Map<number, string[]>([[4, ["26", "27", "28", "29", "30", "31", "32", "33", "34", "34.5"]]]);
    const { volumes } = matchChaptersToVolumes(range(26, 34), map);
    expect(volumes[0]?.status).toBe("missing_extras");
    expect(volumes[0]?.missingChapters).toEqual(["34.5"]);
  });

  it("assigns an unlisted chapter between two chapters of the same volume (interpolated)", () => {
    const map = new Map<number, string[]>([[1, ["1", "2", "4", "5"]]]);
    const { volumes, unassigned } = matchChaptersToVolumes(["1", "2", "3", "4", "5"], map);
    expect(unassigned).toEqual([]);
    expect(volumes[0]?.chapters.find((c) => c.chapter === "3")?.assignment).toBe("interpolated");
    expect(volumes[0]?.status).toBe("complete");
  });

  it("does not interpolate across a volume boundary", () => {
    const map = new Map<number, string[]>([
      [1, ["1", "2"]],
      [2, ["4", "5"]],
    ]);
    const { unassigned } = matchChaptersToVolumes(["1", "2", "3", "4", "5"], map);
    expect(unassigned).toEqual(["3"]);
  });

  it("leaves chapters newer than the last volume unassigned", () => {
    const map = new Map<number, string[]>([[1, ["1", "2", "3"]]]);
    const { volumes, unassigned } = matchChaptersToVolumes(["1", "2", "3", "4", "5"], map);
    expect(unassigned).toEqual(["4", "5"]);
    expect(volumes).toHaveLength(1);
  });

  it("flags the last volume of the map", () => {
    const map = new Map<number, string[]>([
      [1, ["1", "2"]],
      [2, ["3", "4"]],
    ]);
    const { volumes } = matchChaptersToVolumes(["1", "2", "3"], map);
    expect(volumes.map((v) => [v.number, v.isLastKnown])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(volumes[1]?.status).toBe("partial");
  });

  it("Death March: 101 whole chapters leave volume 16 partial and volumes before it complete", () => {
    const map = new Map<number, string[]>([
      [14, ["86", "87", "88", "89", "90", "91", "91.5"]],
      [15, ["92", "93", "94", "95", "96", "97", "98", "98.5"]],
      [16, ["99", "100", "101", "102", "103", "104", "105", "105.5"]],
    ]);
    const { volumes } = matchChaptersToVolumes(range(86, 101), map);
    expect(volumes.find((v) => v.number === 15)?.status).toBe("missing_extras");
    expect(volumes.find((v) => v.number === 16)?.status).toBe("partial");
    expect(volumes.find((v) => v.number === 16)?.missingChapters).toEqual(["102", "103", "104", "105", "105.5"]);
  });
});

describe("estimateVolumes", () => {
  it("splits the chapters evenly and marks every volume as estimated", () => {
    const volumes = estimateVolumes(range(1, 65), 8);
    expect(volumes).toHaveLength(8);
    expect(volumes.every((v) => v.status === "estimated")).toBe(true);
    expect(volumes.flatMap((v) => v.chapters).length).toBe(65);
    expect(volumes[volumes.length - 1]?.isLastKnown).toBe(true);
  });

  it("returns nothing without chapters or volumes", () => {
    expect(estimateVolumes([], 8)).toEqual([]);
    expect(estimateVolumes(["1"], 0)).toEqual([]);
  });
});

describe("lastMappedChapter", () => {
  it("returns the highest chapter of the map", () => {
    expect(
      lastMappedChapter(
        new Map([
          [1, ["1", "2"]],
          [2, ["3", "10.5"]],
        ])
      )
    ).toBe("10.5");
  });

  it("returns null for an empty map", () => {
    expect(lastMappedChapter(new Map())).toBeNull();
  });
});

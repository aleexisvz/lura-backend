import { logger } from "../../config/logger.js";
import { AppError } from "../../shared/errors/AppError.js";
import { badRequest } from "../../shared/errors/error-factory.js";
import { AniListClient, type AniListMangaInfo } from "./anilist.client.js";
import type { MangaDexMangaData } from "./ingestion.types.js";
import { MangaDexClient } from "./mangadex.client.js";
import {
  buildVolumeMap,
  estimateVolumes,
  estimateVolumesByPages,
  lastMappedChapter,
  PAGES_PER_VOLUME,
  matchChaptersToVolumes,
  normalizeChapterNumber,
  normalizeUploadedChapters,
  type PlannedVolume,
  type VolumeMap,
} from "./volume-plan.js";

export interface VolumePlanInput {
  /** Series title, used to find it on MangaDex and AniList. */
  title?: string | undefined;
  /** MangaDex URL or id. Wins over the title search. */
  mangadex?: string | undefined;
  /** Chapter numbers the admin has, as written in the folder names ("42", "43.3"). */
  chapters: string[];
  /** Pages of each chapter, keyed by chapter number. Used to estimate volumes no source knows about. */
  chapterPages?: Record<string, number> | undefined;
}

export type VolumePlanWarningCode =
  | "INVALID_CHAPTERS"
  | "MANGADEX_NOT_FOUND"
  | "MANGADEX_UNAVAILABLE"
  | "NO_VOLUME_MAP"
  | "INCONSISTENT_VOLUMES_IGNORED"
  | "UNASSIGNED_CHAPTERS"
  | "VOLUMES_WITHOUT_CHAPTERS"
  | "VOLUME_COUNT_MISMATCH"
  | "ESTIMATED"
  | "SERIES_ONGOING";

export interface VolumePlanWarning {
  code: VolumePlanWarningCode;
  severity: "info" | "warning";
  message: string;
}

export interface VolumePlan {
  /** Where the volumes came from: the MangaDex map, an estimate, or nowhere (no plan). */
  source: "mangadex" | "estimated" | "none";
  mangadex: { id: string; title: string; url: string } | null;
  progress: {
    anilist: AniListMangaInfo | null;
    mangadexVolumesMapped: number;
    mangadexLastMappedChapter: string | null;
  };
  volumes: PlannedVolume[];
  unassignedChapters: string[];
  warnings: VolumePlanWarning[];
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function displayTitle(manga: MangaDexMangaData): string {
  const titles = manga.attributes.title;
  return titles["en"] ?? titles["ja-ro"] ?? Object.values(titles)[0] ?? "Sin título";
}

function allTitles(manga: MangaDexMangaData): string[] {
  return [...Object.values(manga.attributes.title), ...manga.attributes.altTitles.flatMap((alt) => Object.values(alt))];
}

function describeVolumes(numbers: number[]): string {
  return numbers.join(", ");
}

/**
 * Plans how a series that was downloaded chapter by chapter splits into volumes. It reads the chapter ->
 * volume map from MangaDex, checks the total number of volumes against AniList, and reports what is
 * missing. It only plans: the admin reviews the result and the upload itself is unchanged.
 */
export class VolumePlanService {
  constructor(
    private mangadex: MangaDexClient = new MangaDexClient(),
    private anilist: AniListClient = new AniListClient()
  ) {}

  async buildPlan(input: VolumePlanInput): Promise<VolumePlan> {
    const warnings: VolumePlanWarning[] = [];
    const { chapters, invalid } = normalizeUploadedChapters(input.chapters);

    if (chapters.length === 0) {
      throw badRequest("INVALID_PARAMS", "No chapter number could be read from the list", { invalid });
    }
    if (invalid.length > 0) {
      warnings.push({
        code: "INVALID_CHAPTERS",
        severity: "warning",
        message: `Se ignoraron ${invalid.length} carpetas cuyo nombre no es un número de capítulo: ${invalid.slice(0, 5).join(", ")}${invalid.length > 5 ? "…" : ""}`,
      });
    }

    let mangadexManga: { id: string; title: string } | null = null;
    let volumeMap: VolumeMap | null = null;

    try {
      mangadexManga = await this.resolveMangaDex(input);
      if (mangadexManga) {
        volumeMap = buildVolumeMap(await this.mangadex.getAggregateAllLanguages(mangadexManga.id));
      } else {
        warnings.push({
          code: "MANGADEX_NOT_FOUND",
          severity: "warning",
          message: "No se encontró la serie en MangaDex. Pega su URL para reintentar.",
        });
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn(`[VolumePlan] MangaDex no disponible: ${(err as Error).message}`);
      warnings.push({
        code: "MANGADEX_UNAVAILABLE",
        severity: "warning",
        message: "No se pudo consultar MangaDex en este momento.",
      });
    }

    const anilist = await this.findAniList([mangadexManga?.title, input.title]);

    let source: VolumePlan["source"] = "none";
    let volumes: PlannedVolume[] = [];
    let unassignedChapters: string[] = chapters;

    if (volumeMap && volumeMap.volumes.size > 0) {
      const match = matchChaptersToVolumes(chapters, volumeMap.volumes);
      if (match.volumes.length > 0) {
        source = "mangadex";
        volumes = match.volumes;
        unassignedChapters = match.unassigned;
      }
    } else if (mangadexManga) {
      warnings.push({
        code: "NO_VOLUME_MAP",
        severity: "warning",
        message: "MangaDex no tiene información de volúmenes para esta serie.",
      });
    }

    if (source === "none" && anilist?.status === "FINISHED" && anilist.volumes && anilist.volumes > 0) {
      volumes = estimateVolumes(chapters, anilist.volumes);
      source = "estimated";
      unassignedChapters = [];
      warnings.push({
        code: "ESTIMATED",
        severity: "warning",
        message: `Reparto aproximado: ${chapters.length} capítulos divididos en partes iguales entre los ${anilist.volumes} volúmenes que AniList indica. Revísalo antes de publicar.`,
      });
    }

    // Whatever is still without a volume is grouped by page count. With a map, only the chapters newer
    // than it are estimated: an older one that the map skips is left for the admin to look at.
    const mappedUpTo = volumeMap ? lastMappedChapter(volumeMap.volumes) : null;
    const pending = unassignedChapters.filter(
      (chapter) => mappedUpTo === null || Number(chapter) > Number(mappedUpTo)
    );
    const byPages = estimateVolumesByPages(
      pending,
      this.readPageCounts(input.chapterPages),
      Math.max(0, ...(volumeMap?.volumes.keys() ?? [])) + 1
    );
    if (byPages.length > 0) {
      const estimated = new Set(pending);
      volumes = [...volumes, ...byPages];
      unassignedChapters = unassignedChapters.filter((chapter) => !estimated.has(chapter));
      if (source === "none") source = "estimated";
      warnings.push({
        code: "ESTIMATED",
        severity: "warning",
        message: `Reparto aproximado: ${pending.length} capítulos sin datos de volumen agrupados en ${byPages.length} tomos de unas ${PAGES_PER_VOLUME} páginas. Revísalo antes de publicar.`,
      });
    }

    this.addMapWarnings(warnings, { source, volumeMap, volumes, unassignedChapters, anilist });

    return {
      source,
      mangadex: mangadexManga
        ? { id: mangadexManga.id, title: mangadexManga.title, url: `https://mangadex.org/title/${mangadexManga.id}` }
        : null,
      progress: {
        anilist,
        mangadexVolumesMapped: volumeMap?.volumes.size ?? 0,
        mangadexLastMappedChapter: volumeMap ? lastMappedChapter(volumeMap.volumes) : null,
      },
      volumes,
      unassignedChapters,
      warnings,
    };
  }

  /** Keys the page counts like the chapter list, so "043" and "43" are the same chapter. */
  private readPageCounts(chapterPages: Record<string, number> = {}): Map<string, number> {
    const counts = new Map<string, number>();
    for (const [chapter, pages] of Object.entries(chapterPages)) {
      const normalized = normalizeChapterNumber(chapter);
      if (normalized !== null) counts.set(normalized, pages);
    }
    return counts;
  }

  private addMapWarnings(
    warnings: VolumePlanWarning[],
    context: {
      source: VolumePlan["source"];
      volumeMap: VolumeMap | null;
      volumes: PlannedVolume[];
      unassignedChapters: string[];
      anilist: AniListMangaInfo | null;
    }
  ): void {
    const { source, volumeMap, volumes, unassignedChapters, anilist } = context;

    if (volumeMap && volumeMap.droppedVolumes.length > 0) {
      warnings.push({
        code: "INCONSISTENT_VOLUMES_IGNORED",
        severity: "info",
        message: `MangaDex traía datos de volumen incoherentes (volúmenes ${describeVolumes(volumeMap.droppedVolumes)}); se ignoraron.`,
      });
    }

    if (source === "mangadex" && unassignedChapters.length > 0) {
      const shown = unassignedChapters.slice(0, 6).join(", ");
      warnings.push({
        code: "UNASSIGNED_CHAPTERS",
        severity: "warning",
        message: `${unassignedChapters.length} capítulos no tienen volumen en MangaDex (${shown}${unassignedChapters.length > 6 ? "…" : ""}). Suelen ser capítulos más nuevos que el último tomo publicado.`,
      });
    }

    if (source === "mangadex" && volumes.length > 1) {
      const first = volumes[0]?.number ?? 0;
      const last = volumes[volumes.length - 1]?.number ?? 0;
      const present = new Set(volumes.map((volume) => volume.number));
      const gaps: number[] = [];
      for (let number = first; number <= last; number += 1) {
        if (!present.has(number)) gaps.push(number);
      }
      if (gaps.length > 0) {
        warnings.push({
          code: "VOLUMES_WITHOUT_CHAPTERS",
          severity: "warning",
          message: `Ninguno de tus capítulos cae en los volúmenes ${describeVolumes(gaps)}.`,
        });
      }
    }

    if (volumeMap && anilist?.volumes && volumeMap.volumes.size > 0 && volumeMap.volumes.size < anilist.volumes) {
      warnings.push({
        code: "VOLUME_COUNT_MISMATCH",
        severity: "warning",
        message: `MangaDex mapea ${volumeMap.volumes.size} de los ${anilist.volumes} volúmenes que AniList indica; el final del mapa puede estar incompleto.`,
      });
    }

    if (anilist?.status === "RELEASING") {
      warnings.push({
        code: "SERIES_ONGOING",
        severity: "info",
        message: "La serie sigue en emisión: el último volumen puede estar incompleto y crecer con nuevos capítulos.",
      });
    }
  }

  /**
   * Tries each title in order and returns the first AniList match. The MangaDex title goes first: it is the
   * canonical spelling, while the admin's text may have a typo that AniList's stricter search misses.
   */
  private async findAniList(titles: (string | undefined)[]): Promise<AniListMangaInfo | null> {
    const tried = new Set<string>();
    for (const title of titles) {
      if (!title || tried.has(title)) continue;
      tried.add(title);
      const found = await this.anilist.findManga(title);
      if (found) return found;
    }
    return null;
  }

  private async resolveMangaDex(input: VolumePlanInput): Promise<{ id: string; title: string } | null> {
    if (input.mangadex) {
      let id: string;
      try {
        id = MangaDexClient.extractMangaId(input.mangadex);
      } catch {
        throw badRequest("INVALID_PARAMS", "The MangaDex URL or id is not valid");
      }
      const manga = await this.mangadex.getManga(id);
      return { id: manga.id, title: displayTitle(manga) };
    }

    if (!input.title) return null;

    const candidates = await this.mangadex.searchMangaCandidates(input.title, 5);
    if (candidates.length === 0) return null;

    const wanted = normalizeTitle(input.title);
    const exact = candidates.find((candidate) => allTitles(candidate).some((title) => normalizeTitle(title) === wanted));
    const chosen = exact ?? candidates[0];
    return chosen ? { id: chosen.id, title: displayTitle(chosen) } : null;
  }
}

import type { MangaDexAggregateResponse } from "./ingestion.types.js";

/**
 * Pure logic that turns a chapter -> volume map (from MangaDex) and the list of chapters an admin has
 * on disk into a volume plan. No network and no database: the service feeds it.
 */

export type ChapterAssignment = "exact" | "base" | "interpolated" | "estimated";

export interface PlannedChapter {
  chapter: string;
  assignment: ChapterAssignment;
}

/**
 * - complete: every chapter the map lists for the volume is covered.
 * - missing_extras: only decimal chapters (e.g. 34.5) are missing; every whole chapter is covered.
 * - partial: at least one whole chapter of the volume is missing.
 * - estimated: the volume was not read from a map, the chapters were split evenly.
 */
export type PlannedVolumeStatus = "complete" | "missing_extras" | "partial" | "estimated";

export interface PlannedVolume {
  number: number;
  chapters: PlannedChapter[];
  missingChapters: string[];
  status: PlannedVolumeStatus;
  isLastKnown: boolean;
}

export interface VolumeMap {
  /** Volume number -> chapters the map lists for it, normalized and sorted. */
  volumes: Map<number, string[]>;
  /** Volumes of the raw map that were discarded because they broke the sequence. */
  droppedVolumes: number[];
}

export interface MatchResult {
  volumes: PlannedVolume[];
  unassigned: string[];
}

/** "043" -> "43", "43.30" -> "43.3". Returns null when the text is not a chapter number. */
export function normalizeChapterNumber(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? String(value) : null;
}

function compareChapters(a: string, b: string): number {
  return Number(a) - Number(b);
}

function baseChapter(chapter: string): string {
  return String(Math.floor(Number(chapter)));
}

function isWholeChapter(chapter: string): boolean {
  return Number.isInteger(Number(chapter));
}

/** Normalizes, de-duplicates and sorts the uploaded chapter numbers. `invalid` keeps what could not be read. */
export function normalizeUploadedChapters(raw: string[]): { chapters: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const invalid: string[] = [];
  for (const item of raw) {
    const normalized = normalizeChapterNumber(item);
    if (normalized === null) invalid.push(item);
    else seen.add(normalized);
  }
  return { chapters: [...seen].sort(compareChapters), invalid };
}

/**
 * Reads the MangaDex aggregate into a trustworthy volume map. MangaDex data is community-made and noisy
 * (a chapter 201.5 assigned to "volume 23" in a series that stops at volume 10), so a volume is only kept
 * when it continues the sequence: volumes must start at 1, have no gaps, and not move back in chapter
 * numbers. The first volume that breaks a rule, and everything after it, is dropped.
 */
export function buildVolumeMap(aggregate: MangaDexAggregateResponse): VolumeMap {
  const raw: { number: number; chapters: string[] }[] = [];

  for (const [key, volume] of Object.entries(aggregate.volumes ?? {})) {
    if (!/^\d+$/.test(key)) continue; // "none" and anything that is not a volume number
    const number = Number(key);
    if (number < 1) continue;

    const chapters = [
      ...new Set(
        Object.keys(volume.chapters ?? {})
          .map(normalizeChapterNumber)
          .filter((chapter): chapter is string => chapter !== null)
      ),
    ].sort(compareChapters);
    if (chapters.length === 0) continue;

    raw.push({ number, chapters });
  }

  raw.sort((a, b) => a.number - b.number);

  const volumes = new Map<number, string[]>();
  const droppedVolumes: number[] = [];
  let expectedNumber = 1;
  let previousLast = -Infinity;
  let sequenceBroken = false;

  for (const volume of raw) {
    const first = Number(volume.chapters[0]);
    const last = Number(volume.chapters[volume.chapters.length - 1]);

    if (!sequenceBroken && volume.number === expectedNumber && first >= previousLast) {
      volumes.set(volume.number, volume.chapters);
      expectedNumber += 1;
      previousLast = last;
    } else {
      sequenceBroken = true;
      droppedVolumes.push(volume.number);
    }
  }

  return { volumes, droppedVolumes };
}

/**
 * Assigns each uploaded chapter to a volume of the map:
 * 1. exact: the map lists that chapter number.
 * 2. base: a sub-chapter (42.1) the map does not list follows its whole chapter (42).
 * 3. interpolated: the map does not list it, but the chapters right before and after it in the map belong
 *    to the same volume.
 * Anything else stays unassigned (typically chapters newer than the last volume of the map).
 */
export function matchChaptersToVolumes(uploadedChapters: string[], volumeMap: Map<number, string[]>): MatchResult {
  const chapterToVolume = new Map<string, number>();
  for (const [volumeNumber, chapters] of volumeMap) {
    for (const chapter of chapters) {
      if (!chapterToVolume.has(chapter)) chapterToVolume.set(chapter, volumeNumber);
    }
  }

  const mappedSorted = [...chapterToVolume.entries()]
    .map(([chapter, volume]) => ({ value: Number(chapter), volume }))
    .sort((a, b) => a.value - b.value);

  const interpolate = (chapter: string): number | null => {
    const value = Number(chapter);
    let previous: number | null = null;
    let next: number | null = null;
    for (const entry of mappedSorted) {
      if (entry.value < value) previous = entry.volume;
      else if (entry.value > value) {
        next = entry.volume;
        break;
      }
    }
    return previous !== null && previous === next ? previous : null;
  };

  const assigned = new Map<number, PlannedChapter[]>();
  const unassigned: string[] = [];
  const satisfied = new Map<number, Set<string>>();

  const place = (volumeNumber: number, chapter: string, assignment: ChapterAssignment, satisfies?: string) => {
    const list = assigned.get(volumeNumber) ?? [];
    list.push({ chapter, assignment });
    assigned.set(volumeNumber, list);

    // A whole chapter the map lists ("20") is covered by its parts ("20.1", "20.2") when the source split it.
    const covers = [satisfies, isWholeChapter(chapter) ? undefined : baseChapter(chapter)];
    const set = satisfied.get(volumeNumber) ?? new Set<string>();
    for (const key of covers) {
      if (key !== undefined) set.add(key);
    }
    satisfied.set(volumeNumber, set);
  };

  for (const chapter of uploadedChapters) {
    const exact = chapterToVolume.get(chapter);
    if (exact !== undefined) {
      place(exact, chapter, "exact", chapter);
      continue;
    }

    if (!isWholeChapter(chapter)) {
      const base = baseChapter(chapter);
      const baseVolume = chapterToVolume.get(base);
      if (baseVolume !== undefined) {
        place(baseVolume, chapter, "base", base);
        continue;
      }
    }

    const between = interpolate(chapter);
    if (between !== null) {
      place(between, chapter, "interpolated");
      continue;
    }

    unassigned.push(chapter);
  }

  const lastKnownVolume = Math.max(...volumeMap.keys(), 0);
  const volumes: PlannedVolume[] = [];

  for (const volumeNumber of [...assigned.keys()].sort((a, b) => a - b)) {
    const required = volumeMap.get(volumeNumber) ?? [];
    const covered = satisfied.get(volumeNumber) ?? new Set<string>();
    const missingChapters = required.filter((chapter) => !covered.has(chapter));

    let status: PlannedVolumeStatus = "complete";
    if (missingChapters.some(isWholeChapter)) status = "partial";
    else if (missingChapters.length > 0) status = "missing_extras";

    volumes.push({
      number: volumeNumber,
      chapters: (assigned.get(volumeNumber) ?? []).sort((a, b) => compareChapters(a.chapter, b.chapter)),
      missingChapters,
      status,
      isLastKnown: volumeNumber === lastKnownVolume,
    });
  }

  return { volumes, unassigned };
}

/**
 * Last resort when no map exists: split the chapters evenly across the known number of volumes. It is an
 * approximation, so every volume comes back as "estimated" for the admin to review.
 */
export function estimateVolumes(uploadedChapters: string[], totalVolumes: number): PlannedVolume[] {
  if (uploadedChapters.length === 0 || totalVolumes < 1) return [];

  const perVolume = Math.ceil(uploadedChapters.length / totalVolumes);
  const volumes: PlannedVolume[] = [];

  for (let start = 0; start < uploadedChapters.length; start += perVolume) {
    const number = volumes.length + 1;
    volumes.push({
      number,
      chapters: uploadedChapters
        .slice(start, start + perVolume)
        .map((chapter) => ({ chapter, assignment: "estimated" as const })),
      missingChapters: [],
      status: "estimated",
      isLastKnown: false,
    });
  }

  const last = volumes[volumes.length - 1];
  if (last) last.isLastKnown = true;
  return volumes;
}

/** A printed volume usually holds 170 to 220 pages. */
export const PAGES_PER_VOLUME = 200;

/**
 * Groups consecutive chapters into volumes of about PAGES_PER_VOLUME pages, for chapters that no source
 * places in a volume. The pages are spread evenly, so the last volume is not left with a tiny remainder,
 * and sub-chapters (42.5) stay with their whole chapter. Returns nothing unless every chapter has a page
 * count.
 */
export function estimateVolumesByPages(
  chapters: string[],
  pageCounts: ReadonlyMap<string, number>,
  firstNumber = 1
): PlannedVolume[] {
  if (chapters.length === 0 || chapters.some((chapter) => !pageCounts.get(chapter))) return [];

  const groups: { chapters: string[]; pages: number }[] = [];
  for (const chapter of chapters) {
    const pages = pageCounts.get(chapter) ?? 0;
    const previous = groups[groups.length - 1];
    if (previous && baseChapter(previous.chapters[0] ?? "") === baseChapter(chapter)) {
      previous.chapters.push(chapter);
      previous.pages += pages;
    } else {
      groups.push({ chapters: [chapter], pages });
    }
  }

  const totalPages = groups.reduce((sum, group) => sum + group.pages, 0);
  const volumeCount = Math.min(groups.length, Math.max(1, Math.round(totalPages / PAGES_PER_VOLUME)));

  const volumes: PlannedVolume[] = [];
  let next = 0;
  let usedPages = 0;

  for (let index = 1; index <= volumeCount; index += 1) {
    const target = (totalPages * index) / volumeCount;
    const volumesLeft = volumeCount - index;
    const own: string[] = [];

    while (next < groups.length - volumesLeft) {
      const group = groups[next]!;
      const overshoots = Math.abs(usedPages + group.pages - target) > Math.abs(usedPages - target);
      if (own.length > 0 && volumesLeft > 0 && overshoots) break;
      own.push(...group.chapters);
      usedPages += group.pages;
      next += 1;
    }

    volumes.push({
      number: firstNumber + index - 1,
      chapters: own.map((chapter) => ({ chapter, assignment: "estimated" as const })),
      missingChapters: [],
      status: "estimated",
      isLastKnown: volumesLeft === 0,
    });
  }

  return volumes;
}

/** The highest chapter number the map lists, used to tell how far the series is known to go. */
export function lastMappedChapter(volumeMap: Map<number, string[]>): string | null {
  let last: string | null = null;
  for (const chapters of volumeMap.values()) {
    for (const chapter of chapters) {
      if (last === null || compareChapters(chapter, last) > 0) last = chapter;
    }
  }
  return last;
}

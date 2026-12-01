import { logger } from "../../config/logger.js";

export interface AniListMangaInfo {
  id: number;
  title: string;
  /** RELEASING, FINISHED, HIATUS, CANCELLED, NOT_YET_RELEASED */
  status: string | null;
  /** Total volumes. AniList leaves it empty for series that are still running. */
  volumes: number | null;
  /** Total chapters. AniList leaves it empty for series that are still running. */
  chapters: number | null;
}

interface AniListMedia {
  id: number;
  title: { romaji: string | null; english: string | null };
  status: string | null;
  volumes: number | null;
  chapters: number | null;
  format: string | null;
}

const SEARCH_QUERY = `
  query ($search: String) {
    Page(perPage: 5) {
      media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
        id
        title { romaji english }
        status
        volumes
        chapters
        format
      }
    }
  }
`;

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Reads series-level facts from AniList: how many volumes the series has and whether it is still running.
 * AniList does not say which chapters belong to which volume, so it is only used to check the MangaDex map
 * and to tell the admin how far the series has gone.
 */
export class AniListClient {
  private endpoint = "https://graphql.anilist.co";
  private timeoutMs = 10_000;

  /**
   * Returns the best match for the title, or null when nothing matches or AniList cannot be reached.
   * It never throws: AniList is an extra check, not a requirement.
   */
  async findManga(title: string): Promise<AniListMangaInfo | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "User-Agent": "Lura-Reader/1.0" },
        body: JSON.stringify({ query: SEARCH_QUERY, variables: { search: title } }),
      });

      if (!res.ok) {
        logger.warn(`[AniList] HTTP ${res.status} buscando "${title}"`);
        return null;
      }

      const json = (await res.json()) as { data?: { Page?: { media?: AniListMedia[] } } };
      const mangas = (json.data?.Page?.media ?? []).filter((media) => media.format !== "NOVEL");
      if (mangas.length === 0) return null;

      const wanted = normalizeTitle(title);
      const exact = mangas.find(
        (media) =>
          normalizeTitle(media.title.romaji ?? "") === wanted ||
          normalizeTitle(media.title.english ?? "") === wanted
      );
      const match = exact ?? mangas[0];
      if (!match) return null;

      return {
        id: match.id,
        title: match.title.romaji ?? match.title.english ?? title,
        status: match.status,
        volumes: match.volumes,
        chapters: match.chapters,
      };
    } catch (err) {
      logger.warn(`[AniList] No se pudo consultar "${title}": ${(err as Error).message}`);
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

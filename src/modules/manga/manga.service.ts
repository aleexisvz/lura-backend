import type { MangaKind, TagScope } from "@prisma/client";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { MangaRepository, type MangaListFilter } from "./manga.repository.js";
import { CloudStorageService } from "../../infrastructure/storage/CloudStorageService.js";
import { naturalSortByFilename } from "../../shared/utils/natural-sort.js";
import { splitPage, type PageRequest } from "../../shared/http/pagination.js";
import { notFound, conflict, badRequest } from "../../shared/errors/error-factory.js";
import { getImageContentType } from "../../shared/utils/get-image-content-type.js";
import { detectImageKind } from "../../shared/utils/file-signature.js";
import { toVolumeCoverThumbnail } from "../../shared/utils/volume-cover.js";
import { newImageFileName, removeReplacedImage } from "../../shared/utils/image-file.js";
import { TagsRepository } from "../tags/tags.repository.js";
import { logger } from "../../config/logger.js";

type RawManga = {
  id: string;
  title: string;
  titleKanji: string | null;
  author: string | null;
  description: string | null;
  coverPath: string | null;
  status: "EN_EMISION" | "FINALIZADO";
  kind: MangaKind;
  createdAt: Date;
  volumes?: RawVolume[];
  mangaTags?: Array<{
    Tag: {
      id: string;
      scope: TagScope;
      name: string;
      slug: string;
    };
  }>;
};

type RawVolume = {
  id: string;
  mangaId: string;
  number: number;
  title: string | null;
  coverPath: string | null;
  status: "UPLOADING" | "READY";
  pagesCount: number;
  language?: "ES" | "EN";
  isFallback?: boolean;
  version?: number;
  createdAt: Date;
};

export class MangaService {
  constructor(
    private repo: MangaRepository,
    private storage: CloudStorageService,
    private tagsRepo: TagsRepository
  ) {}

  /**
   * Deletes a manga, takes the reading it produced out of every user's totals, and
   * removes its files. The database goes first: if storage fails afterwards, the only
   * leftover is unreferenced files, never a manga that points at missing files.
   */
  async deleteManga(mangaId: string) {
    const manga = await this.repo.findMangaWithTracker(mangaId);
    if (!manga) {
      throw notFound("MANGA_NOT_FOUND", "Manga not found");
    }

    const externalMangaId = manga.ingestionTracker?.externalMangaId;
    const summary = await this.repo.deleteMangaAndReverseStats(
      mangaId,
      externalMangaId ? { externalMangaId, title: manga.title } : null
    );

    let storageCleaned = true;
    try {
      await this.storage.deleteMangaFiles(mangaId);
    } catch (err) {
      storageCleaned = false;
      logger.error({ err, mangaId }, "Manga deleted but its files could not be removed from storage");
    }

    return { id: manga.id, title: manga.title, ...summary, storageCleaned };
  }

  async getAllMangas(filter: MangaListFilter = { tagIds: [], search: "" }) {
    const mangas = await this.repo.findAllMangas(filter);
    return mangas.map((manga) => this.toPublicManga(manga));
  }

  async getMangasPage(filter: MangaListFilter, page: NonNullable<PageRequest>) {
    const [mangas, total] = await Promise.all([
      this.repo.findAllMangas(filter, page),
      this.repo.countMangas(filter),
    ]);
    const { items, nextCursor } = splitPage(mangas, page.limit);
    return { items: items.map((manga) => this.toPublicManga(manga)), nextCursor, total };
  }

  async getFeatured(limit = 6, kind?: MangaKind) {
    const mangas = await this.repo.findFeaturedMangas(limit, kind);
    return mangas.map((m) => this.toPublicMangaWithLatest(m));
  }

  async getRecentUpdates(limit = 12, kind?: MangaKind) {
    const mangas = await this.repo.findRecentUpdates(limit, kind);
    return mangas.map((m) => this.toPublicMangaWithLatest(m));
  }

  async getRankings(limit = 10, kind?: MangaKind) {
    const list = await this.repo.findTopRankings(limit, kind);
    return list.map((item, index) => ({
      rank: index + 1,
      readersCount: item.readersCount,
      manga: this.toPublicMangaWithLatest(item.manga),
    }));
  }

  async getMangaById(id: string) {
    const manga = await this.repo.findMangaById(id);
    return manga ? this.toPublicManga(manga) : null;
  }

  async getVolumesByMangaId(mangaId: string) {
    const volumes = await this.repo.findVolumesByMangaId(mangaId);
    return volumes.map((volume) => this.toPublicVolume(volume));
  }

  async createManga(
    title: string,
    author?: string,
    tagIds: string[] = [],
    titleKanji?: string,
    description?: string,
    status?: "EN_EMISION" | "FINALIZADO",
    kind?: MangaKind
  ) {
    // Light novels use the manga tags.
    const validTagIds = await this.assertTagIdsForScope(tagIds, "MANGA");
    const created = await this.repo.createManga({
      title,
      ...(titleKanji !== undefined ? { titleKanji } : {}),
      ...(author && { author }),
      ...(description !== undefined ? { description } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(kind !== undefined ? { kind } : {}),
      tagIds: validTagIds,
    });

    return this.toPublicManga(created);
  }

  async updateManga(
    mangaId: string,
    data: {
      title?: string;
      titleKanji?: string;
      author?: string;
      description?: string;
      tagIds?: string[];
      status?: "EN_EMISION" | "FINALIZADO";
      kind?: MangaKind;
    }
  ) {
    const existing = await this.repo.findMangaById(mangaId);
    if (!existing) {
      throw notFound("MANGA_NOT_FOUND", "Manga not found");
    }

    const validTagIds =
      data.tagIds !== undefined ? await this.assertTagIdsForScope(data.tagIds, "MANGA") : undefined;

    const updated = await this.repo.updateManga(mangaId, {
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.titleKanji !== undefined ? { titleKanji: data.titleKanji } : {}),
      ...(data.author !== undefined ? { author: data.author } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(validTagIds !== undefined ? { tagIds: validTagIds } : {}),
      ...(data.kind !== undefined ? { kind: data.kind } : {}),
    });

    return this.toPublicManga(updated);
  }

  async createVolume(mangaId: string, number: number, title?: string) {
    const manga = await this.repo.findMangaById(mangaId);
    if (!manga) {
      throw notFound("MANGA_NOT_FOUND", "Manga not found");
    }

    const duplicated = await this.repo.findVolumeByMangaAndNumber(mangaId, number);
    if (duplicated) {
      throw conflict("VOLUME_NUMBER_DUPLICATE", "Volume number already exists for this manga");
    }

    const created = await this.repo.createVolume({
      mangaId,
      number,
      title: title || `Volume ${number}`,
    });

    return this.toPublicVolume(created);
  }

  async updateVolume(
    mangaId: string,
    volumeId: string,
    data: { title?: string; number?: number }
  ) {
    const volume = await this.repo.findVolumeById(volumeId);
    if (!volume || volume.mangaId !== mangaId) {
      throw notFound("VOLUME_NOT_FOUND", "Volume not found");
    }

    if (data.number !== undefined && data.number !== volume.number) {
      const duplicated = await this.repo.findVolumeByMangaAndNumber(mangaId, data.number);
      if (duplicated && duplicated.id !== volumeId) {
        throw conflict("VOLUME_NUMBER_DUPLICATE", "Volume number already exists for this manga");
      }
    }

    const updated = await this.repo.updateVolume(volumeId, {
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.number !== undefined ? { number: data.number } : {}),
    });

    return this.toPublicVolume(updated);
  }

  async uploadPages(req: FastifyRequest, mangaId: string, volumeId: string) {
    const parts = req.parts();
    const uploadedFiles: { buffer: Buffer; originalFilename: string }[] = [];
    for await (const part of parts) {
      if (part.type !== "file") continue;
      const originalFilename = part.filename ?? `${randomUUID()}.jpeg`;

      const buffer = await part.toBuffer();
      if (!buffer || buffer.length < 10) {
        req.log.warn({ filename: originalFilename }, "Skipping empty or invalid file buffer in uploadPages");
        continue;
      }

      let webpBuffer: Buffer;
      try {
        webpBuffer = await sharp(buffer)
          .resize({ width: 1000, withoutEnlargement: true })
          .webp({ quality: 75, effort: 4 })
          .toBuffer();
      } catch (err: any) {
        req.log.error({ err: err?.message, filename: originalFilename }, "Sharp failed to process image");
        throw badRequest("INVALID_IMAGE_FILE", `El archivo "${originalFilename}" no es una imagen válida o está dañado: ${err?.message}`);
      }

      uploadedFiles.push({
        buffer: webpBuffer,
        originalFilename,
      });
    }

    const sortedFiles = naturalSortByFilename(uploadedFiles);

    if (sortedFiles.length === 0) {
      throw badRequest("NO_FILES_UPLOADED", "No files uploaded");
    }

    const pages: { index: number; filename: string }[] = [];

    // Concurrency limit for parallel uploads to S3 / Cloudflare R2
    const CONCURRENCY_LIMIT = 10;
    const uploadTasks: (() => Promise<void>)[] = [];

    for (const [position, original] of sortedFiles.entries()) {
      const index = position + 1;
      const newName = `${String(index).padStart(3, "0")}.webp`;
      const dest = this.storage.resolveMangaPagePath(mangaId, volumeId, newName);

      pages.push({
        index,
        filename: newName,
      });

      uploadTasks.push(async () => {
        await this.storage.saveStream(Readable.from(original.buffer), dest);
      });
    }

    // Execute S3 uploads in concurrent batches
    for (let i = 0; i < uploadTasks.length; i += CONCURRENCY_LIMIT) {
      const batch = uploadTasks.slice(i, i + CONCURRENCY_LIMIT);
      await Promise.all(batch.map((fn) => fn()));
    }

    // Pages are cached by the browser until their URL changes, and the URL carries the volume version, so
    // replacing pages that were already there needs a new version.
    const replacingPages = Boolean((await this.repo.findVolumeById(volumeId))?.pagesCount);

    await this.repo.deletePagesByVolumeId(volumeId);
    await this.repo.createPages(volumeId, pages);
    await this.repo.updateVolumeStatus(volumeId, pages.length, { bumpVersion: replacingPages });

    return {
      uploaded: pages.length,
    };
  }

  async uploadMangaCover(req: FastifyRequest, mangaId: string) {
    const manga = await this.repo.findMangaById(mangaId);
    if (!manga) {
      throw notFound("MANGA_NOT_FOUND", "Manga not found");
    }

    const file = await this.getRequiredFile(req);
    const original = await file.toBuffer();
    if (!detectImageKind(original)) {
      throw badRequest("INVALID_PARAMS", "Invalid image file");
    }
    const coverKey = this.storage.resolveMangaCoverPath(mangaId, newImageFileName("cover", ".webp"));

    const webpBuffer = await sharp(original)
      .resize({ width: 600, withoutEnlargement: true })
      .webp({ quality: 75, effort: 6 })
      .toBuffer();

    await this.storage.saveStream(Readable.from(webpBuffer), coverKey);
    await this.repo.updateMangaCoverPath(mangaId, coverKey);
    await removeReplacedImage(this.storage, manga.coverPath, coverKey);

    return { uploaded: true };
  }

  async uploadVolumeCover(req: FastifyRequest, mangaId: string, volumeId: string) {
    const volume = await this.repo.findVolumeById(volumeId);
    if (!volume) {
      throw notFound("VOLUME_NOT_FOUND", "Volume not found");
    }

    const file = await this.getRequiredFile(req);
    const original = await file.toBuffer();
    if (!detectImageKind(original)) {
      throw badRequest("INVALID_PARAMS", "Invalid image file");
    }
    const coverKey = this.storage.resolveVolumeCoverPath(mangaId, volumeId, newImageFileName("cover", ".webp"));

    const webpBuffer = await toVolumeCoverThumbnail(original);

    await this.storage.saveStream(Readable.from(webpBuffer), coverKey);
    await this.repo.updateVolumeCoverPath(volumeId, coverKey);
    await removeReplacedImage(this.storage, volume.coverPath, coverKey);

    return { uploaded: true };
  }

  async listVolumePages(mangaId: string, volumeId: string) {
    const volume = await this.repo.findVolumeById(volumeId);

    if (!volume || volume.mangaId !== mangaId) {
      throw notFound("VOLUME_NOT_FOUND", "Volume not found");
    }

    const pages = await this.repo.findPagesByVolume(volumeId);
    const versionQuery = volume.version && volume.version > 1 ? `?v=${volume.version}` : "";

    return {
      volume: {
        id: volume.id,
        number: volume.number,
        title: volume.title,
        pagesCount: volume.pagesCount,
        status: volume.status,
        language: volume.language ?? "ES",
        isFallback: volume.isFallback ?? false,
        version: volume.version ?? 1,
        coverUrl: this.toCoverUrl(volume.coverPath),
      },
      pages: pages.map((page) => ({
        index: page.index,
        imageUrl: `${this.storage.getPublicUrl(this.storage.resolveMangaPagePath(mangaId, volumeId, page.filename))}${versionQuery}`,
      })),
    };
  }

  private async assertTagIdsForScope(tagIds: string[], scope: TagScope) {
    if (tagIds.length === 0) {
      return [];
    }

    const uniqueIds = Array.from(new Set(tagIds));
    const tags = await this.tagsRepo.findByIds(uniqueIds);

    if (tags.length !== uniqueIds.length) {
      throw badRequest("TAG_NOT_FOUND", "One or more tags do not exist");
    }

    const invalidTag = tags.find((tag) => tag.scope !== scope);
    if (invalidTag) {
      throw badRequest("TAG_SCOPE_MISMATCH", "One or more tags have invalid scope");
    }

    return uniqueIds;
  }

  private async getRequiredFile(req: FastifyRequest) {
    let file: Awaited<ReturnType<FastifyRequest["file"]>>;
    try {
      file = await req.file();
    } catch {
      throw badRequest("NO_FILES_UPLOADED", "No files uploaded");
    }

    if (!file) {
      throw badRequest("NO_FILES_UPLOADED", "No files uploaded");
    }

    return file;
  }

  private toCoverUrl(coverPath: string | null) {
    return coverPath ? this.storage.getPublicUrl(coverPath) : null;
  }

  private toPublicManga(manga: RawManga) {
    const tags = (manga.mangaTags ?? []).map((mangaTag) => ({
      id: mangaTag.Tag.id,
      name: mangaTag.Tag.name,
      slug: mangaTag.Tag.slug,
    }));

    return {
      id: manga.id,
      title: manga.title,
      titleKanji: manga.titleKanji,
      author: manga.author,
      description: manga.description,
      status: manga.status,
      kind: manga.kind,
      tags,
      categories: tags.map((tag) => tag.name),
      coverUrl: this.toCoverUrl(manga.coverPath),
      createdAt: manga.createdAt,
    };
  }

  private toPublicMangaWithLatest(manga: RawManga & { volumes?: RawVolume[] }) {
    const base = this.toPublicManga(manga);
    const latestVol = manga.volumes && manga.volumes.length > 0 ? manga.volumes[0] : null;
    return {
      ...base,
      latestVolume: latestVol ? this.toPublicVolume(latestVol) : null,
    };
  }

  private toPublicVolume(volume: RawVolume) {
    return {
      id: volume.id,
      mangaId: volume.mangaId,
      number: volume.number,
      title: volume.title,
      status: volume.status,
      pagesCount: volume.pagesCount,
      language: volume.language ?? "ES",
      isFallback: volume.isFallback ?? false,
      version: volume.version ?? 1,
      coverUrl: this.toCoverUrl(volume.coverPath),
      createdAt: volume.createdAt,
    };
  }
}

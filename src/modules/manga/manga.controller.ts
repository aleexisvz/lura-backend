import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { MangaService } from "./manga.service.js";
import { notFound } from "../../shared/errors/error-factory.js";
import { NEXT_CURSOR_HEADER, TOTAL_COUNT_HEADER, parsePageRequest } from "../../shared/http/pagination.js";

const tagIdsSchema = z.array(z.string().trim().min(1)).max(100);

const MangaIdParamsSchema = z.object({
  mangaId: z.string().trim().min(1),
});

const MangaVolumeParamsSchema = z.object({
  mangaId: z.string().trim().min(1),
  volumeId: z.string().trim().min(1),
});

const PageImageParamsSchema = z.object({
  mangaId: z.string().trim().min(1),
  volumeId: z.string().trim().min(1),
  pageNumber: z.coerce.number().int().positive(),
});

const mangaKindSchema = z.enum(["MANGA", "LIGHT_NOVEL"]);

const MangaListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  tagIds: z.string().optional(),
  kind: mangaKindSchema.optional(),
});

const MangaKindQuerySchema = z.object({
  kind: mangaKindSchema.optional(),
});

const CreateMangaSchema = z.object({
  title: z.string().trim().min(1),
  titleKanji: z.string().trim().min(1).optional(),
  author: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  tagIds: tagIdsSchema.optional(),
  status: z.enum(["EN_EMISION", "FINALIZADO"]).optional(),
  kind: mangaKindSchema.optional(),
});

const UpdateMangaSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    titleKanji: z.string().trim().min(1).optional(),
    author: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    tagIds: tagIdsSchema.optional(),
    status: z.enum(["EN_EMISION", "FINALIZADO"]).optional(),
    kind: mangaKindSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

const CreateVolumeSchema = z.object({
  number: z.coerce.number().int().positive(),
  title: z.string().trim().min(1).optional(),
});

const UpdateVolumeSchema = z
  .object({
    number: z.coerce.number().int().positive().optional(),
    title: z.string().trim().min(1).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

export class MangaController {
  constructor(private service: MangaService) {}

  getAllMangas = async (req: FastifyRequest, reply: FastifyReply) => {
    const { tagIds, q, kind } = MangaListQuerySchema.parse(req.query);
    const filter = {
      tagIds: tagIds
        ? tagIds
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean)
        : [],
      search: q ?? "",
      ...(kind ? { kind } : {}),
    };

    const page = parsePageRequest(req.query);
    if (page) {
      const { items, nextCursor, total } = await this.service.getMangasPage(filter, page);
      if (nextCursor) reply.header(NEXT_CURSOR_HEADER, nextCursor);
      reply.header(TOTAL_COUNT_HEADER, String(total));
      return reply.send(items);
    }

    const mangas = await this.service.getAllMangas(filter);
    return reply.send(mangas);
  };

  getFeatured = async (req: FastifyRequest, reply: FastifyReply) => {
    const { kind } = MangaKindQuerySchema.parse(req.query);
    const featured = await this.service.getFeatured(6, kind);
    return reply.send(featured);
  };

  getRecentUpdates = async (req: FastifyRequest, reply: FastifyReply) => {
    const { kind } = MangaKindQuerySchema.parse(req.query);
    const updates = await this.service.getRecentUpdates(12, kind);
    return reply.send(updates);
  };

  getRankings = async (req: FastifyRequest, reply: FastifyReply) => {
    const { kind } = MangaKindQuerySchema.parse(req.query);
    const rankings = await this.service.getRankings(5, kind);
    return reply.send(rankings);
  };

  listVolumes = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const volumes = await this.service.getVolumesByMangaId(mangaId);
    return reply.send(volumes);
  };

  getMangaById = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const manga = await this.service.getMangaById(mangaId);

    if (!manga) {
      throw notFound("MANGA_NOT_FOUND", "Manga not found");
    }

    return reply.send(manga);
  };

  createManga = async (req: FastifyRequest, reply: FastifyReply) => {
    const { title, titleKanji, author, description, tagIds, status, kind } = CreateMangaSchema.parse(req.body);

    const manga = await this.service.createManga(
      title,
      author,
      tagIds ?? [],
      titleKanji,
      description,
      status,
      kind
    );

    return reply.send(manga);
  };

  updateManga = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const body = UpdateMangaSchema.parse(req.body);
    const payload = {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.titleKanji !== undefined ? { titleKanji: body.titleKanji } : {}),
      ...(body.author !== undefined ? { author: body.author } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.tagIds !== undefined ? { tagIds: body.tagIds } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.kind !== undefined ? { kind: body.kind } : {}),
    };

    const manga = await this.service.updateManga(mangaId, payload);
    return reply.send(manga);
  };

  deleteManga = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const result = await this.service.deleteManga(mangaId);
    return reply.send(result);
  };

  createVolume = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const { number, title } = CreateVolumeSchema.parse(req.body);

    const volume = await this.service.createVolume(mangaId, number, title);

    return reply.send(volume);
  };

  updateVolume = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId, volumeId } = MangaVolumeParamsSchema.parse(req.params);
    const body = UpdateVolumeSchema.parse(req.body);
    const payload = {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.number !== undefined ? { number: body.number } : {}),
    };

    const volume = await this.service.updateVolume(mangaId, volumeId, payload);
    return reply.send(volume);
  };

  uploadPages = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId, volumeId } = MangaVolumeParamsSchema.parse(req.params);

    const result = await this.service.uploadPages(req, mangaId, volumeId);

    return reply.send(result);
  };

  uploadMangaCover = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId } = MangaIdParamsSchema.parse(req.params);
    const result = await this.service.uploadMangaCover(req, mangaId);
    return reply.send(result);
  };

  uploadVolumeCover = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId, volumeId } = MangaVolumeParamsSchema.parse(req.params);
    const result = await this.service.uploadVolumeCover(req, mangaId, volumeId);
    return reply.send(result);
  };

  listVolumePages = async (req: FastifyRequest, reply: FastifyReply) => {
    const { mangaId, volumeId } = MangaVolumeParamsSchema.parse(req.params);

    const result = await this.service.listVolumePages(mangaId, volumeId);

    return reply.send(result);
  };

}

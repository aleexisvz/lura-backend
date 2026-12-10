import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../src/infrastructure/database/prisma.js";
import { IngestionRepository } from "../../../src/modules/ingestion/ingestion.repository.js";
import { disconnectTestDatabase, resetTestDatabase } from "../../helpers/db.js";

describe("IngestionRepository.syncMangaTags", () => {
  const repo = new IngestionRepository();

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("stores tags in lowercase and reuses the existing one whatever the input case", async () => {
    const existing = await prisma.tag.create({
      data: { scope: "MANGA", name: "comedia", slug: "comedia" },
    });
    const manga = await prisma.manga.create({ data: { title: "Test manga" } });

    await repo.syncMangaTags(manga.id, ["comEdIa", "  Vida   Escolar "]);

    const tags = await prisma.tag.findMany({ orderBy: { name: "asc" } });
    expect(tags.map(({ name, slug }) => ({ name, slug }))).toEqual([
      { name: "comedia", slug: "comedia" },
      { name: "vida escolar", slug: "vida-escolar" },
    ]);
    expect(await prisma.mangaTag.count({ where: { mangaId: manga.id, tagId: existing.id } })).toBe(1);
  });
});

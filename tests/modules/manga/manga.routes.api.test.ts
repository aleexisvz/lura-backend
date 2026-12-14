import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../src/infrastructure/database/prisma.js";
import { buildApp } from "../../../src/app.js";
import { buildAuthHeader } from "../../helpers/auth.js";
import { disconnectTestDatabase, resetTestDatabase } from "../../helpers/db.js";

describe("Manga routes (api)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await app.close();
    await disconnectTestDatabase();
  });

  it("GET /manga should return all mangas", async () => {
    await prisma.manga.create({
      data: {
        title: "Older",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    });

    await prisma.manga.create({
      data: {
        title: "Newer",
        createdAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/manga",
      headers: buildAuthHeader(app, "USER"),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().map((manga: { title: string }) => manga.title)).toEqual([
      "Newer",
      "Older",
    ]);
  });

  it("GET /manga?kind should list only that kind, and no kind lists both", async () => {
    await prisma.manga.create({ data: { title: "A manga" } });
    await prisma.manga.create({ data: { title: "A light novel", kind: "LIGHT_NOVEL" } });

    const lightNovels = await app.inject({
      method: "GET",
      url: "/manga?kind=LIGHT_NOVEL",
      headers: buildAuthHeader(app, "USER"),
    });
    expect(lightNovels.statusCode).toBe(200);
    expect(lightNovels.json()).toEqual([
      expect.objectContaining({ title: "A light novel", kind: "LIGHT_NOVEL" }),
    ]);

    const mangas = await app.inject({
      method: "GET",
      url: "/manga?kind=MANGA",
      headers: buildAuthHeader(app, "USER"),
    });
    expect(mangas.json().map((manga: { title: string }) => manga.title)).toEqual(["A manga"]);

    const all = await app.inject({ method: "GET", url: "/manga", headers: buildAuthHeader(app, "USER") });
    expect(all.json()).toHaveLength(2);
  });

  it("POST /manga should create a light novel when kind is given", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manga",
      headers: buildAuthHeader(app, "ADMIN"),
      payload: { title: "Spice and Wolf", kind: "LIGHT_NOVEL" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ title: "Spice and Wolf", kind: "LIGHT_NOVEL" });
  });

  it("GET /manga?tagIds should filter by OR logic", async () => {
    const actionTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "action",
        slug: "action",
      },
    });
    const dramaTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "drama",
        slug: "drama",
      },
    });
    const sportsTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "sports",
        slug: "sports",
      },
    });

    await prisma.manga.create({
      data: {
        title: "Action manga",
        mangaTags: {
          create: [{ tagId: actionTag.id }],
        },
      },
    });

    await prisma.manga.create({
      data: {
        title: "Drama manga",
        mangaTags: {
          create: [{ tagId: dramaTag.id }],
        },
      },
    });

    await prisma.manga.create({
      data: {
        title: "No match",
        mangaTags: {
          create: [{ tagId: sportsTag.id }],
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/manga?tagIds=${actionTag.id},${dramaTag.id}`,
      headers: buildAuthHeader(app, "USER"),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().map((manga: { title: string }) => manga.title).sort()).toEqual([
      "Action manga",
      "Drama manga",
    ]);
  });

  it("GET /manga/:mangaId should return manga by id", async () => {
    const manga = await prisma.manga.create({
      data: {
        title: "Spy x Family",
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/manga/${manga.id}`,
      headers: buildAuthHeader(app, "USER"),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        id: manga.id,
        title: "Spy x Family",
      })
    );
  });

  it("GET /manga/:mangaId should return 404 when manga is missing", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/manga/missing-manga-id",
      headers: buildAuthHeader(app, "USER"),
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      code: "MANGA_NOT_FOUND",
      message: "Manga not found",
      details: null,
    });
  });

  it("POST /manga should create manga for admin", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manga",
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        title: "One Piece",
        titleKanji: "ワンピース",
        author: "Eiichiro Oda",
        description: "Piratas y aventura",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        title: "One Piece",
        titleKanji: "ワンピース",
        author: "Eiichiro Oda",
        description: "Piratas y aventura",
      })
    );
  });

  it("PATCH /manga/:mangaId should update metadata", async () => {
    const oldTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "old",
        slug: "old",
      },
    });
    const actionTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "Action",
        slug: "action",
      },
    });
    const dramaTag = await prisma.tag.create({
      data: {
        scope: "MANGA",
        name: "drama",
        slug: "drama",
      },
    });

    const manga = await prisma.manga.create({
      data: {
        title: "Old title",
        mangaTags: {
          create: [{ tagId: oldTag.id }],
        },
      },
    });

    const response = await app.inject({
      method: "PATCH",
      url: `/manga/${manga.id}`,
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        title: "New title",
        titleKanji: "転生したらスライムだった件",
        description: "Nueva descripcion",
        tagIds: [actionTag.id, actionTag.id, dramaTag.id],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        title: "New title",
        titleKanji: "転生したらスライムだった件",
        description: "Nueva descripcion",
        categories: ["Action", "drama"],
      })
    );
  });

  it("POST /manga should validate invalid params", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manga",
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        title: "",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(
      expect.objectContaining({ code: "INVALID_PARAMS" })
    );
  });

  it("POST /manga/:mangaId/volumes should create volume", async () => {
    const manga = await prisma.manga.create({
      data: {
        title: "Chainsaw Man",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/manga/${manga.id}/volumes`,
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        number: 1,
        title: "Volume 1",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        mangaId: manga.id,
        number: 1,
        title: "Volume 1",
      })
    );
  });

  it("POST /manga/:mangaId/volumes should reject duplicate volume number", async () => {
    const manga = await prisma.manga.create({
      data: {
        title: "Jujutsu Kaisen",
      },
    });

    await prisma.volume.create({
      data: {
        mangaId: manga.id,
        number: 1,
        title: "Volume 1",
        status: "READY",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/manga/${manga.id}/volumes`,
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        number: 1,
        title: "Volume duplicate",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "VOLUME_NUMBER_DUPLICATE",
      })
    );
  });

  it("POST /manga/:mangaId/volumes should fail when manga does not exist", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manga/missing-manga/volumes",
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        number: 1,
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "MANGA_NOT_FOUND",
      })
    );
  });

  it("POST /manga/:mangaId/volumes should validate invalid params", async () => {
    const manga = await prisma.manga.create({
      data: {
        title: "Blue Lock",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/manga/${manga.id}/volumes`,
      headers: buildAuthHeader(app, "ADMIN"),
      payload: {
        number: 0,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "INVALID_PARAMS",
      })
    );
  });

  it("GET /manga/:mangaId should validate invalid params", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/manga/%20",
      headers: buildAuthHeader(app, "USER"),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "INVALID_PARAMS",
      })
    );
  });

  describe("GET /manga pagination", () => {
    const seed = async () => {
      await prisma.manga.create({ data: { id: "manga-old", title: "Oldest", createdAt: new Date("2026-01-01T00:00:00Z") } });
      await prisma.manga.create({ data: { id: "manga-tie-a", title: "Tie A", createdAt: new Date("2026-02-01T00:00:00Z") } });
      await prisma.manga.create({ data: { id: "manga-tie-b", title: "Tie B", createdAt: new Date("2026-02-01T00:00:00Z") } });
    };

    it("returns every manga with no pagination header when limit and cursor are not sent", async () => {
      await seed();

      const response = await app.inject({ method: "GET", url: "/manga", headers: buildAuthHeader(app, "USER") });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toHaveLength(3);
      expect(response.headers["x-next-cursor"]).toBeUndefined();
    });

    it("pages through all mangas with limit and the next cursor, without duplicates", async () => {
      await seed();
      const headers = buildAuthHeader(app, "USER");

      const first = await app.inject({ method: "GET", url: "/manga?limit=2", headers });
      expect(first.statusCode).toBe(200);
      const firstIds = first.json().map((m: { id: string }) => m.id);
      const cursor = first.headers["x-next-cursor"];
      expect(firstIds).toHaveLength(2);
      expect(typeof cursor).toBe("string");

      const second = await app.inject({ method: "GET", url: `/manga?limit=2&cursor=${cursor}`, headers });
      expect(second.statusCode).toBe(200);
      const secondIds = second.json().map((m: { id: string }) => m.id);

      expect(second.headers["x-next-cursor"]).toBeUndefined();
      expect([...firstIds, ...secondIds].sort()).toEqual(["manga-old", "manga-tie-a", "manga-tie-b"]);
    });

    it("rejects a limit above 100 and a malformed cursor with 400", async () => {
      const headers = buildAuthHeader(app, "USER");

      const tooLarge = await app.inject({ method: "GET", url: "/manga?limit=101", headers });
      expect(tooLarge.statusCode).toBe(400);

      const badCursor = await app.inject({ method: "GET", url: "/manga?cursor=nope", headers });
      expect(badCursor.statusCode).toBe(400);
      expect(badCursor.json()).toMatchObject({ code: "INVALID_PARAMS" });
    });
  });

  describe("GET /manga search and total", () => {
    const seed = async () => {
      await prisma.manga.create({ data: { id: "manga-one", title: "One Piece", author: "Eiichiro Oda" } });
      await prisma.manga.create({ data: { id: "manga-kanji", title: "Hunter", titleKanji: "ハンター" } });
      await prisma.manga.create({ data: { id: "manga-naruto", title: "Naruto", author: "Masashi Kishimoto" } });
    };

    it("searches title, kanji title and author without caring about case", async () => {
      await seed();
      const headers = buildAuthHeader(app, "USER");

      const byTitle = await app.inject({ method: "GET", url: "/manga?q=one%20piece", headers });
      expect(byTitle.json().map((m: { id: string }) => m.id)).toEqual(["manga-one"]);

      const byAuthor = await app.inject({ method: "GET", url: "/manga?q=KISHIMOTO", headers });
      expect(byAuthor.json().map((m: { id: string }) => m.id)).toEqual(["manga-naruto"]);

      const byKanji = await app.inject({ method: "GET", url: "/manga?q=%E3%83%8F%E3%83%B3", headers });
      expect(byKanji.json().map((m: { id: string }) => m.id)).toEqual(["manga-kanji"]);
    });

    it("sends the total of matching mangas with every paged response", async () => {
      await seed();
      const headers = buildAuthHeader(app, "USER");

      const all = await app.inject({ method: "GET", url: "/manga?limit=1", headers });
      expect(all.headers["x-total-count"]).toBe("3");
      expect(all.json()).toHaveLength(1);

      const matching = await app.inject({ method: "GET", url: "/manga?limit=10&q=naruto", headers });
      expect(matching.headers["x-total-count"]).toBe("1");
      expect(matching.json()).toHaveLength(1);
    });
  });

  describe("DELETE /manga/:mangaId", () => {
    it("should reject a non-admin user", async () => {
      const manga = await prisma.manga.create({ data: { title: "Protected" } });

      const response = await app.inject({
        method: "DELETE",
        url: `/manga/${manga.id}`,
        headers: buildAuthHeader(app, "USER"),
      });

      expect(response.statusCode).toBe(403);
      expect(await prisma.manga.count({ where: { id: manga.id } })).toBe(1);
    });

    it("should return 404 for an unknown manga", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: "/manga/does-not-exist",
        headers: buildAuthHeader(app, "ADMIN"),
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe("MANGA_NOT_FOUND");
    });

    it("should delete the manga for an admin and report what was reversed", async () => {
      const manga = await prisma.manga.create({ data: { title: "Gone" } });

      const response = await app.inject({
        method: "DELETE",
        url: `/manga/${manga.id}`,
        headers: buildAuthHeader(app, "ADMIN"),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: manga.id, title: "Gone", usersAffected: 0 });
      expect(await prisma.manga.count({ where: { id: manga.id } })).toBe(0);
    });
  });
});

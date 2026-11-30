import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../src/infrastructure/database/prisma.js";
import { MangaRepository } from "../../../src/modules/manga/manga.repository.js";
import { ReadingSessionRepository } from "../../../src/modules/reading/reading-session.repository.js";
import { buildReadingLevelSnapshot } from "../../../src/modules/reading/reading-xp.js";
import { disconnectTestDatabase, resetTestDatabase } from "../../helpers/db.js";

describe("Manga deletion reverses reading stats (integration)", () => {
  const mangaRepo = new MangaRepository();
  const sessionRepo = new ReadingSessionRepository();
  let userId: string;
  let otherUserId: string;
  let mangaId: string;
  let keptMangaId: string;
  let volumeId: string;

  async function readSession(user: string, contentId: string, seconds: number, xp: number) {
    const session = await sessionRepo.create({
      userId: user,
      contentType: "MANGA",
      contentId,
      startedAt: new Date("2026-03-18T10:00:00Z"),
    });
    await sessionRepo.closeWithAward({
      sessionId: session.id,
      userId: user,
      endedAt: new Date("2026-03-18T10:30:00Z"),
      durationSeconds: seconds,
      xpAwarded: xp,
      contentType: "MANGA",
    });
  }

  beforeEach(async () => {
    await resetTestDatabase();

    userId = (await prisma.user.create({ data: { email: "a@test.dev", username: "reader_a", password: "x" } })).id;
    otherUserId = (await prisma.user.create({ data: { email: "b@test.dev", username: "reader_b", password: "x" } })).id;

    mangaId = (await prisma.manga.create({ data: { title: "To delete" } })).id;
    keptMangaId = (await prisma.manga.create({ data: { title: "To keep" } })).id;

    const volume = await prisma.volume.create({
      data: { mangaId, number: 1, status: "READY", pagesCount: 10 },
    });
    volumeId = volume.id;
    await prisma.page.create({ data: { volumeId, index: 1, filename: "001.webp" } });

    await prisma.mangaProgress.create({ data: { userId, mangaId, volumeId, page: 4, historicalPagesRead: 6 } });
    await prisma.volumeCompletion.create({ data: { userId, volumeId, mangaId } });
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("records the XP, time and sessions per manga when a session closes", async () => {
    await readSession(userId, mangaId, 1200, 40);
    await readSession(userId, mangaId, 600, 20);

    const stats = await prisma.mangaReadingStats.findUnique({
      where: { userId_mangaId: { userId, mangaId } },
    });

    expect(stats).toMatchObject({ xp: 60, seconds: 1800, sessions: 2 });
  });

  it("subtracts only that manga's XP, time and sessions, so the level drops", async () => {
    await readSession(userId, mangaId, 1800, 100);
    await readSession(userId, keptMangaId, 600, 20);
    await readSession(otherUserId, keptMangaId, 600, 30);

    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(before.readingXpTotal).toBe(120);

    const summary = await mangaRepo.deleteMangaAndReverseStats(mangaId, null);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(summary).toEqual({ usersAffected: 1, xpRemoved: 100, secondsRemoved: 1800, sessionsRemoved: 1 });
    expect(after).toMatchObject({
      readingXpTotal: 20,
      readingTimeTotalSeconds: 600,
      readingTimeMangaSeconds: 600,
      readingSessionsCount: 1,
    });
    expect(buildReadingLevelSnapshot(after.readingXpTotal).readingLevel).toBeLessThan(
      buildReadingLevelSnapshot(before.readingXpTotal).readingLevel
    );

    // Another manga and another user are untouched.
    const other = await prisma.user.findUniqueOrThrow({ where: { id: otherUserId } });
    expect(other.readingXpTotal).toBe(30);
    expect(await prisma.mangaReadingStats.count({ where: { userId, mangaId: keptMangaId } })).toBe(1);
  });

  it("leaves no rows behind for the deleted manga", async () => {
    await readSession(userId, mangaId, 1800, 100);
    await sessionRepo.create({
      userId: otherUserId,
      contentType: "MANGA",
      contentId: mangaId,
      startedAt: new Date(),
    });

    await mangaRepo.deleteMangaAndReverseStats(mangaId, null);

    expect(await prisma.manga.count({ where: { id: mangaId } })).toBe(0);
    expect(await prisma.volume.count({ where: { mangaId } })).toBe(0);
    expect(await prisma.page.count({ where: { volumeId } })).toBe(0);
    expect(await prisma.mangaProgress.count({ where: { mangaId } })).toBe(0);
    expect(await prisma.volumeCompletion.count({ where: { mangaId } })).toBe(0);
    expect(await prisma.mangaReadingStats.count({ where: { mangaId } })).toBe(0);
    expect(await prisma.readingSession.count({ where: { contentId: mangaId } })).toBe(0);
  });

  it("never takes a total below zero", async () => {
    await readSession(userId, mangaId, 1800, 100);
    // Totals smaller than the ledger, for example after a manual correction.
    await prisma.user.update({
      where: { id: userId },
      data: {
        readingXpTotal: 30,
        readingTimeTotalSeconds: 100,
        readingTimeMangaSeconds: 100,
        readingSessionsCount: 0,
      },
    });

    await mangaRepo.deleteMangaAndReverseStats(mangaId, null);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(after).toMatchObject({
      readingXpTotal: 0,
      readingTimeTotalSeconds: 0,
      readingTimeMangaSeconds: 0,
      readingSessionsCount: 0,
    });
  });

  it("records the MangaDex id as excluded when one is given", async () => {
    await mangaRepo.deleteMangaAndReverseStats(mangaId, { externalMangaId: "ext-1", title: "To delete" });

    const excluded = await prisma.excludedManga.findUnique({ where: { externalMangaId: "ext-1" } });
    expect(excluded?.title).toBe("To delete");
  });

  it("rolls everything back when the deletion fails", async () => {
    await readSession(userId, mangaId, 1800, 100);

    await expect(
      mangaRepo.deleteMangaAndReverseStats("does-not-exist", { externalMangaId: "ext-2", title: "Ghost" })
    ).rejects.toThrow();

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.readingXpTotal).toBe(100);
    expect(await prisma.excludedManga.count()).toBe(0);
  });
});

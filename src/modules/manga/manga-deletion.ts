import type { Prisma } from "@prisma/client";

export type MangaDeletionSummary = {
  usersAffected: number;
  xpRemoved: number;
  secondsRemoved: number;
  sessionsRemoved: number;
};

/**
 * Deletes a manga and everything that only exists because of it, and takes the reading
 * it produced out of each user's cached totals (XP, reading time, session count).
 * Page counts, completed volumes and completed mangas are computed from the rows deleted
 * here, so they need no adjustment. Must run inside a transaction.
 *
 * The XP level is derived from `readingXpTotal`, so it drops with the XP.
 */
export async function deleteMangaAndReverseStats(
  tx: Prisma.TransactionClient,
  mangaId: string
): Promise<MangaDeletionSummary> {
  const ledger = await tx.mangaReadingStats.findMany({ where: { mangaId } });

  for (const entry of ledger) {
    // One atomic statement per user: it clamps at zero and cannot race with a session closing.
    await tx.$executeRaw`
      UPDATE "User" SET
        "readingXpTotal" = GREATEST(0, "readingXpTotal" - ${entry.xp}),
        "readingTimeTotalSeconds" = GREATEST(0, "readingTimeTotalSeconds" - ${entry.seconds}),
        "readingTimeMangaSeconds" = GREATEST(0, "readingTimeMangaSeconds" - ${entry.seconds}),
        "readingSessionsCount" = GREATEST(0, "readingSessionsCount" - ${entry.sessions})
      WHERE "id" = ${entry.userId}
    `;
  }

  await tx.mangaReadingStats.deleteMany({ where: { mangaId } });
  // Includes sessions still open: they never awarded anything, and closing one later
  // answers "not found" instead of crediting a manga that no longer exists.
  await tx.readingSession.deleteMany({ where: { contentType: "MANGA", contentId: mangaId } });

  await tx.mangaProgress.deleteMany({ where: { mangaId } });
  await tx.volumeCompletion.deleteMany({ where: { mangaId } });
  await tx.mangaTag.deleteMany({ where: { mangaId } });
  await tx.mangaIngestionTracker.deleteMany({ where: { mangaId } });

  const volumes = await tx.volume.findMany({ where: { mangaId }, select: { id: true } });
  if (volumes.length > 0) {
    await tx.page.deleteMany({ where: { volumeId: { in: volumes.map((v) => v.id) } } });
    await tx.volume.deleteMany({ where: { mangaId } });
  }

  await tx.manga.delete({ where: { id: mangaId } });

  return {
    usersAffected: ledger.length,
    xpRemoved: ledger.reduce((sum, e) => sum + e.xp, 0),
    secondsRemoved: ledger.reduce((sum, e) => sum + e.seconds, 0),
    sessionsRemoved: ledger.reduce((sum, e) => sum + e.sessions, 0),
  };
}

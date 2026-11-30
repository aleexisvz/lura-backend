-- CreateTable
CREATE TABLE "MangaReadingStats" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mangaId" TEXT NOT NULL,
    "xp" INTEGER NOT NULL DEFAULT 0,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "sessions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MangaReadingStats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExcludedManga" (
    "id" TEXT NOT NULL,
    "externalMangaId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExcludedManga_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MangaReadingStats_mangaId_idx" ON "MangaReadingStats"("mangaId");

-- CreateIndex
CREATE UNIQUE INDEX "MangaReadingStats_userId_mangaId_key" ON "MangaReadingStats"("userId", "mangaId");

-- CreateIndex
CREATE UNIQUE INDEX "ExcludedManga_externalMangaId_key" ON "ExcludedManga"("externalMangaId");

-- AddForeignKey
ALTER TABLE "MangaReadingStats" ADD CONSTRAINT "MangaReadingStats_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill from the sessions that still exist. The daily purge deletes older sessions,
-- so this is approximate for history that was already purged; from now on the ledger is exact.
INSERT INTO "MangaReadingStats" ("id", "userId", "mangaId", "xp", "seconds", "sessions", "updatedAt")
SELECT
    gen_random_uuid()::text,
    s."userId",
    s."contentId",
    COALESCE(SUM(s."xpAwarded"), 0),
    COALESCE(SUM(s."durationSeconds"), 0),
    COUNT(*),
    CURRENT_TIMESTAMP
FROM "ReadingSession" s
JOIN "Manga" m ON m."id" = s."contentId"
WHERE s."contentType" = 'MANGA' AND s."endedAt" IS NOT NULL
GROUP BY s."userId", s."contentId";

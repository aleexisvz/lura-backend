-- A manga row is either a manga or a light novel. Existing rows are manga.
CREATE TYPE "MangaKind" AS ENUM ('MANGA', 'LIGHT_NOVEL');

ALTER TABLE "Manga" ADD COLUMN "kind" "MangaKind" NOT NULL DEFAULT 'MANGA';

CREATE INDEX "Manga_kind_idx" ON "Manga"("kind");

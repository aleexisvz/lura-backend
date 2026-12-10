-- Tag names are stored in lowercase with single spaces, and their slugs follow the name.
-- Tags that become equal after this (for example "Comedia" and "comedia") are merged into
-- the oldest one of the same scope, keeping every manga and book linked to it.

BEGIN;

CREATE TEMPORARY TABLE "TagNormalization" AS
SELECT
    "id",
    "name",
    first_value("id") OVER (
        PARTITION BY "scope", replace("name", ' ', '-')
        ORDER BY "createdAt", "id"
    ) AS "keptId"
FROM (
    SELECT
        "id",
        "scope",
        "createdAt",
        lower(btrim(regexp_replace("name", '\s+', ' ', 'g'))) AS "name"
    FROM "Tag"
) AS "normalized";

INSERT INTO "MangaTag" ("mangaId", "tagId")
SELECT mt."mangaId", n."keptId"
FROM "MangaTag" mt
INNER JOIN "TagNormalization" n ON n."id" = mt."tagId"
WHERE n."id" <> n."keptId"
ON CONFLICT DO NOTHING;

INSERT INTO "BookTag" ("bookId", "tagId")
SELECT bt."bookId", n."keptId"
FROM "BookTag" bt
INNER JOIN "TagNormalization" n ON n."id" = bt."tagId"
WHERE n."id" <> n."keptId"
ON CONFLICT DO NOTHING;

DELETE FROM "MangaTag"
WHERE "tagId" IN (SELECT "id" FROM "TagNormalization" WHERE "id" <> "keptId");

DELETE FROM "BookTag"
WHERE "tagId" IN (SELECT "id" FROM "TagNormalization" WHERE "id" <> "keptId");

DELETE FROM "Tag"
WHERE "id" IN (SELECT "id" FROM "TagNormalization" WHERE "id" <> "keptId");

UPDATE "Tag" t
SET "name" = n."name",
    "slug" = replace(n."name", ' ', '-'),
    "updatedAt" = NOW()
FROM "TagNormalization" n
WHERE t."id" = n."id"
  AND (t."name" <> n."name" OR t."slug" <> replace(n."name", ' ', '-'));

DROP TABLE "TagNormalization";

COMMIT;

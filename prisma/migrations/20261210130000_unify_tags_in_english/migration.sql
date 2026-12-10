-- Tags use English names, as MangaDex sends them ("shōnen" keeps its macron). Spanish names,
-- typos and alternative spellings are renamed, and tags that end up with the same name are
-- merged, keeping every manga and book linked to them.

BEGIN;

CREATE TEMPORARY TABLE "TagRename" ("from" TEXT PRIMARY KEY, "to" TEXT NOT NULL);

INSERT INTO "TagRename" ("from", "to") VALUES
    ('a color', 'official colored'),
    ('acción', 'action'),
    ('alienígenas', 'aliens'),
    ('animales', 'animals'),
    ('artes marciales', 'martial arts'),
    ('aventura', 'adventure'),
    ('ciencia ficción', 'sci-fi'),
    ('comedia', 'comedy'),
    ('comedia romántica', 'romantic comedy'),
    ('comedia romática', 'romantic comedy'),
    ('crimen', 'crime'),
    ('demonios', 'demons'),
    ('deportes', 'sports'),
    ('espacio', 'space'),
    ('fantasia', 'fantasy'),
    ('fantasía', 'fantasy'),
    ('fantasmas', 'ghosts'),
    ('filosófico', 'philosophical'),
    ('galardonado', 'award winning'),
    ('histórico', 'historical'),
    ('magia', 'magic'),
    ('militar', 'military'),
    ('misterio', 'mystery'),
    ('monstruos', 'monsters'),
    ('música', 'music'),
    ('parodia', 'parody'),
    ('policíaco', 'police'),
    ('post-apocalíptico', 'post-apocalyptic'),
    ('psicológico', 'psychological'),
    ('recuentos de la vida', 'slice of life'),
    ('reencarnación', 'reincarnation'),
    ('samurái', 'samurai'),
    ('shounen', 'shōnen'),
    ('sobrenatural', 'supernatural'),
    ('superhéroes', 'superheroes'),
    ('supervivencia', 'survival'),
    ('suspenso', 'thriller'),
    ('terror', 'horror'),
    ('tragedia', 'tragedy'),
    ('vampiros', 'vampires'),
    ('viajes en el tiempo', 'time travel'),
    ('vida escolar', 'school life'),
    ('videojuegos', 'video games'),
    ('villana', 'villainess'),
    ('zombis', 'zombies');

CREATE TEMPORARY TABLE "TagMerge" AS
SELECT
    t."id",
    COALESCE(r."to", t."name") AS "name",
    first_value(t."id") OVER (
        PARTITION BY t."scope", COALESCE(r."to", t."name")
        -- Prefer the tag that already has the final name.
        ORDER BY (r."to" IS NULL) DESC, t."createdAt", t."id"
    ) AS "keptId"
FROM "Tag" t
LEFT JOIN "TagRename" r ON r."from" = t."name";

INSERT INTO "MangaTag" ("mangaId", "tagId")
SELECT mt."mangaId", m."keptId"
FROM "MangaTag" mt
INNER JOIN "TagMerge" m ON m."id" = mt."tagId"
WHERE m."id" <> m."keptId"
ON CONFLICT DO NOTHING;

INSERT INTO "BookTag" ("bookId", "tagId")
SELECT bt."bookId", m."keptId"
FROM "BookTag" bt
INNER JOIN "TagMerge" m ON m."id" = bt."tagId"
WHERE m."id" <> m."keptId"
ON CONFLICT DO NOTHING;

DELETE FROM "MangaTag"
WHERE "tagId" IN (SELECT "id" FROM "TagMerge" WHERE "id" <> "keptId");

DELETE FROM "BookTag"
WHERE "tagId" IN (SELECT "id" FROM "TagMerge" WHERE "id" <> "keptId");

DELETE FROM "Tag"
WHERE "id" IN (SELECT "id" FROM "TagMerge" WHERE "id" <> "keptId");

UPDATE "Tag" t
SET "name" = m."name",
    "slug" = replace(m."name", ' ', '-'),
    "updatedAt" = NOW()
FROM "TagMerge" m
WHERE t."id" = m."id"
  AND t."name" <> m."name";

DROP TABLE "TagMerge";
DROP TABLE "TagRename";

COMMIT;

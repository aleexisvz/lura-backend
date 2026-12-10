-- Volumes without a title of their own are named "Volume <number>". The ingestion stored them as
-- "Tomo <number>" and the manual upload left them empty. Custom titles are kept.

UPDATE "Volume"
SET "title" = 'Volume ' || "number"
WHERE "title" IS NULL
   OR btrim("title") = ''
   OR btrim("title") ~* '^(tomo|volumen|volume|vol\.?)(\s*[0-9]+)?$';

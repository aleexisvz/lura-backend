# Lura — API Contracts

## Standard Error Response Shape

All API errors (Fastify validation, route errors, business logic exceptions, and unhandled server errors) return this standard JSON shape:

```json
{
  "code": "ERROR_CODE",
  "message": "Human readable explanation",
  "details": null
}
```

- `code`: Stable, machine-readable string identifier for programmatic handling on the client (e.g. `UNAUTHORIZED`, `NOT_FOUND`, `INVALID_PARAMS`, `CONFLICT`).
- `message`: User-facing description.
- `details`: Optional validation issues array (e.g. Zod validation issues) or extra diagnostic context; defaults to `null`.

---

## Pagination

Catalog lists (`GET /manga`, `GET /books`) can be paged:

- `limit`: integer from 1 to 100, default 50. Sending `limit` or `cursor` turns paging on.
- `cursor`: opaque value taken from the `X-Next-Cursor` response header of the previous page. Send it back unchanged.
- `X-Next-Cursor`: present only when another page exists. Lists are ordered newest first.
- `X-Total-Count`: number of items matching the filters and search, sent with every paged response.
- `q`: case-insensitive search. Books match title or author; mangas match title, kanji title or author. Combines with `tagIds` and paging.
- Without `limit` and `cursor`, the response is the full list, as before.
- An out-of-range `limit` or a malformed `cursor` returns 400 with `INVALID_PARAMS`.

---

## Health (`/health`)

No authentication, and excluded from the rate limit. Intended for monitors and hosting platforms.

- `GET /health` — Liveness: the process is running. Returns `{ "status": "ok" }`.
- `GET /health/ready` — Readiness: runs `SELECT 1` on the database. Returns `{ "status": "ok", "checks": { "database": "ok" } }` with 200, or 503 with `{ "code": "DATABASE_UNAVAILABLE", "message": "Database is unavailable", "details": null }`. The database error itself is logged, not returned.

---

## Authentication (`/auth`)

- `POST /auth/register` — Register a new account (`username`, `email`, `password`). It is always a `USER`; a `role` in the body is ignored. 403 `REGISTRATION_DISABLED` when registration is closed (`REGISTRATION_ENABLED`; closed by default in production).
- `POST /auth/login` — Authenticate and receive a Bearer JWT token (`email`, `password`). The token expires after `JWT_EXPIRES_IN` (default 15 minutes); keep the session with `/auth/refresh`. A token without an expiry is rejected.
- `POST /auth/refresh` (Bearer token) — Trade a still valid token for a new one. No body. Returns the same `{ token, user }` as login, with the user read again from the database. 401 `SESSION_EXPIRED` once `SESSION_MAX_AGE_SECONDS` (default 12 hours) have passed since login, 401 `INVALID_TOKEN` if the token expired or the account no longer exists.
- `POST /auth/promote` (Admin) — Promote a target user to `ADMIN` role (`userId`).

---

## Users (`/users`)

- `GET /users/me` — Retrieve the authenticated user profile, stats, and role.
- `PATCH /users/me` — Update user profile details (e.g. `username`).
- `POST /users/me/upload-profile-image` — Upload avatar image (multipart form-data). Must be JPEG, PNG or WebP by content; otherwise 400 `INVALID_PARAMS`. Returns `{ profileImageUrl }` as an absolute CDN URL.
- `GET /users/search?q=` — Search users by username (`query` is accepted as an alias of `q`). Optional `limit` (1–50, default 10). Returns `[{ id, username, profileImageUrl, readingLevel, readingXpTotal }]`.
- `GET /users/rankings?limit=` — Top users by XP. `limit` 1–50, default 5. Returns `[{ rank, id, username, profileImageUrl, readingLevel, readingXpTotal, readingTimeTotalSeconds, role }]`.
- `GET /users/:username` — Public profile: `{ id, username, role, createdAt, profileImageUrl, readingXpTotal, readingLevel, stats, recentSeries: { manga, lightNovels, books }, continueReading }`. `stats` has the same fields as `GET /users/me/reading-stats`.

---

## Manga Catalog (`/manga`)

Light novels live in this catalog too: each manga has a `kind`, `MANGA` or `LIGHT_NOVEL`, returned in every manga payload. The four list endpoints below take an optional `kind` query parameter; without it they return both kinds.

- `GET /manga` — List mangas. Optional `tagIds` filter, `q` search and `kind` filter, and optional paging (see Pagination).
- `GET /manga/featured` — Retrieve featured mangas. Optional `kind`.
- `GET /manga/recent-updates` — Retrieve recently updated manga series. Optional `kind`.
- `GET /manga/rankings` — Retrieve popular/top-rated manga series. Optional `kind`: only that kind's reading sessions are counted.
- `GET /manga/:mangaId` — Retrieve manga series details, description, genres, and volume list.
- `GET /manga/:mangaId/volumes` — List volumes for a specific manga.
- `GET /manga/:mangaId/volumes/:volumeId/pages` — List pages of a volume:
  ```json
  {
    "volume": {
      "id": "vol_id",
      "volumeNumber": 1,
      "title": "Volume 1",
      "totalPages": 20
    },
    "pages": [
      { "pageNumber": 1, "imageUrl": "https://pub-...r2.dev/manga/.../pages/001.webp" }
    ]
  }
  ```
- `POST /manga` (Admin) — Create a manga entry. Optional `kind` (default `MANGA`).
- `PATCH /manga/:mangaId` (Admin) — Update manga metadata, `kind` included.
- `DELETE /manga/:mangaId` (Admin) — Delete a manga and take its reading out of every user's XP, level, reading time and session count. Returns what was reversed. See "Deleting a Manga" in the domain rules.
  ```json
  { "id": "...", "title": "...", "usersAffected": 3, "xpRemoved": 240, "secondsRemoved": 7200, "sessionsRemoved": 12, "storageCleaned": true }
  ```
- `POST /manga/:mangaId/upload-cover` (Admin) — Upload series cover image.
- `POST /manga/:mangaId/volumes` (Admin) — Create a new volume record.
- `PATCH /manga/:mangaId/volumes/:volumeId` (Admin) — Update volume details.
- `POST /manga/:mangaId/volumes/:volumeId/upload-cover` (Admin) — Upload volume cover image.
- `POST /manga/:mangaId/volumes/:volumeId/upload` (Admin) — Upload volume page images (multipart form-data).

---

## Volume Planning (`/ingestion`)

- `POST /ingestion/volume-plan` (Admin) — Plan how a series downloaded chapter by chapter splits into volumes. It does not create or upload anything; the admin reviews the plan and the wizard then creates the volumes with the usual endpoints.

  Request. Send `title` or `mangadex` (a MangaDex URL or id, which wins over the title). `chapters` are the chapter numbers as written in the folder names, at most 5000. `chapterPages` is optional: the page count of each chapter, used to estimate the volumes no source knows about.
  ```json
  { "title": "Isekai Shoukan wa Nidome desu", "mangadex": "https://mangadex.org/title/<uuid>", "chapters": ["41", "42.1", "42.2", "43.1"], "chapterPages": { "41": 22, "42.1": 12, "42.2": 11, "43.1": 14 } }
  ```

  Response:
  ```json
  {
    "source": "mangadex",
    "mangadex": { "id": "...", "title": "...", "url": "https://mangadex.org/title/..." },
    "progress": {
      "anilist": { "id": 103308, "title": "...", "status": "FINISHED", "volumes": 16, "chapters": 216 },
      "mangadexVolumesMapped": 14,
      "mangadexLastMappedChapter": "62"
    },
    "volumes": [
      {
        "number": 10,
        "status": "partial",
        "isLastKnown": false,
        "missingChapters": ["44", "45", "46"],
        "chapters": [{ "chapter": "42.1", "assignment": "base" }]
      }
    ],
    "unassignedChapters": [],
    "warnings": [{ "code": "VOLUME_COUNT_MISMATCH", "severity": "warning", "message": "..." }]
  }
  ```

  - `source`: `mangadex` (volumes read from the MangaDex map), `estimated` (no usable map: an even split for a finished series, or groups of about 200 pages when `chapterPages` is sent; with a map, chapters newer than it are also grouped by pages, in `estimated` volumes) or `none` (no plan; every chapter is unassigned).
  - `volumes[].status`: `complete`, `missing_extras` (only decimal chapters such as 34.5 are missing), `partial` (a whole chapter is missing) or `estimated`.
  - `volumes[].chapters[].assignment`: `exact` (the map lists the number), `base` (a sub-chapter such as 42.1 follows its whole chapter 42), `interpolated` (between two chapters of the same volume) or `estimated`.
  - A plan is a proposal. Chapters beyond the last mapped volume come back in `unassignedChapters`, and the last volume is often `partial` for a series that is still running.
  - A 400 with `INVALID_PARAMS` means no chapter number could be read, or the MangaDex value is not a URL or id. A MangaDex or AniList outage is not an error: the plan comes back with a warning.

---

## Books Catalog (`/books`)

- `GET /books` — List books with metadata and cover CDN URLs. Optional `tagIds` filter and `q` search, and optional paging (see Pagination).
- `GET /books/:bookId` — Retrieve single book details.
- `GET /books/:bookId/file` — Retrieve book EPUB file stream or CDN location.
- `GET /books/rankings?limit=` — Most-read books. `limit` 1–50, default 5. Returns `[{ rank, readersCount, book }]`.
- `GET /books/:bookId/readers` — Up to 10 users with the most recent progress on the book. Returns `[{ id, username, profileImageUrl, readingLevel, readingXpTotal, lastReadAt }]`.
- `GET /books/:bookId/progress` — Retrieve the user's reading progress for the book. Returns `null` when the user has no progress for it:
  ```json
  {
    "userId": "usr_id",
    "bookId": "bk_id",
    "spineIndex": 4,
    "sectionHref": "chapter1.xhtml",
    "locator": "epubcfi(/6/14[chapter1]!/4/2/10/1:0)",
    "progressPercent": 42.5,
    "currentPage": 85,
    "totalPages": 200,
    "completed": false,
    "updatedAt": "2026-09-12T10:00:00.000Z"
  }
  ```
- `PUT /books/:bookId/progress` — Save/sync reading progress for the book. Returns the saved record. Returns `404 BOOK_NOT_FOUND` if the book does not exist. Completion and `totalPages` rules are in `domain-rules.md`.
- `POST /books` (Admin) — Create a book record (`title`, `author`, `description`, `tagIds`).
- `PATCH /books/:bookId` (Admin) — Update book metadata.
- `POST /books/:bookId/upload-epub` (Admin) — Upload EPUB file (multipart form-data). Must be an EPUB by content (ZIP with a `mimetype` entry); otherwise 400 `INVALID_PARAMS`.
- `POST /books/:bookId/upload-cover` (Admin) — Upload book cover image (multipart form-data). Must be JPEG, PNG or WebP by content; otherwise 400 `INVALID_PARAMS`.

---

## Reading Sessions, Progress & Stats

- `POST /reading/sessions/start` — Start an active reading session:
  - Body: `{ "contentType": "MANGA" | "BOOK", "contentId": "..." }`
  - Returns: `{ "sessionId": "...", "startedAt": "..." }`
- `POST /reading/sessions/:sessionId/end` — End a reading session and award XP:
  - Returns: `{ "durationSeconds": 900, "xpAwarded": 60 }`
- `GET /users/me/reading-stats` — Unified statistics across Manga, Light Novels and Books. Reading time and pages are one total for every format. `totalVolumesRead` and `totalMangasRead` count manga only; `totalLightNovelVolumesRead` and `totalLightNovelsRead` count light novels:
  ```json
  {
    "totalSessions": 15,
    "totalMinutes": 180,
    "totalSeconds": 10800,
    "mangaSeconds": 7200,
    "bookSeconds": 3600,
    "totalPagesRead": 350,
    "mangaPagesRead": 250,
    "bookPagesRead": 100,
    "totalVolumesRead": 4,
    "totalMangasRead": 2,
    "totalSeriesRead": 2,
    "totalLightNovelVolumesRead": 3,
    "totalLightNovelsRead": 1,
    "totalBooksRead": 1,
    "readingLevel": 5,
    "readingXpTotal": 420,
    "xpInLevel": 20,
    "xpToNextLevel": 100,
    "xpProgressPercent": 20,
    "activeXpEvent": "Hot Weekend",
    "isHotWeekend": true,
    "xpMultiplier": 2,
    "xpPerMinute": 4
  }
  ```
- `GET /users/me/continue-reading` — Items in progress (unifying manga, light novels and books) sorted by last read. Manga and light novel items have `contentType: "MANGA"` and a `kind` (`MANGA` or `LIGHT_NOVEL`).
- `GET /users/me/recent-series` — Recently read series: `{ manga, lightNovels, books }`, each list up to `limit` items.
- `GET /manga/:mangaId/progress` — Current reading cursor for manga.
- `POST /manga/:mangaId/progress` — Update manga reading position (`volumeId`, `page`).
- `GET /manga/:mangaId/readers` — Up to 10 users with the most recent progress on the manga. Returns `[{ id, username, profileImageUrl, readingLevel, readingXpTotal, lastReadAt }]`.
- `GET /manga/:mangaId/volumes/:volumeId/complete` — Check volume completion status.
- `POST /manga/:mangaId/volumes/:volumeId/complete` — Mark volume as completed.
- `DELETE /manga/:mangaId/volumes/:volumeId/complete` — Reset volume completion to restart reading.

---

## Tags Taxonomy (`/tags`)

- `GET /tags?scope=MANGA|BOOK` — List available tags filtered by content scope.
- `POST /tags` (Admin) — Create a new tag (`name`, `scope`). The name is stored in lowercase with single spaces and the slug is derived from it; a name that differs only in case or spacing returns `TAG_ALREADY_EXISTS`.

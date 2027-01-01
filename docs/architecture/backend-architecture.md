# Lura — Backend Architecture

## Directory Structure

```
src/
├── config/             # Environment variables (Zod), logger (Pino), Fastify plugins
├── infrastructure/     # External integrations: Cloudflare R2 / S3 (CloudStorageService), DB adapter
├── modules/
│   ├── auth/           # Registration, login, JWT issuance, admin promotion
│   ├── book/           # EPUB book catalog, uploads, covers, and per-user reading progress (`BookProgress`)
│   ├── collections/    # User custom collections and shelf organization
│   ├── ingestion/      # Filesystem directory watchers and automated chapter import
│   ├── manga/          # Manga series, volumes, pages, covers, rankings, and featured queries
│   ├── reading/        # Reading sessions, reading XP gamification, progress tracking, volume completion
│   ├── tags/           # Tagging taxonomy (genres, themes) scoped by content type
│   └── users/          # User profile management, avatar uploads, and personal settings
└── shared/             # Cross-cutting concerns: AppError, auth guards, HTTP helpers (incl. health routes), graceful shutdown, schemas
```

---

## Architectural Pattern

**Modular by Feature**: The codebase is strictly partitioned into domain modules rather than global functional layers.

Each module follows a consistent 4-tier lifecycle:
- **Routes / Controller**: Thin HTTP transport layer (`FastifyInstance` routes + request/reply controllers). Validates input schemas (Zod) and maps errors.
- **Service**: Pure business logic, authorization rules, coordinates storage, and calculates domain values (e.g. XP calculation, volume status transitions).
- **Repository**: Isolated database access through Prisma Client with `@prisma/adapter-pg`. Never call Prisma directly from services.
- **Types / Schemas**: Strongly typed domain models, input/output DTOs, and validation schemas.

---

## Execution Flow

```
HTTP Request
    │
    ▼
Fastify Hooks (Rate Limit, Auth Guard, Request Logging)
    │
    ▼
Module Controller (Unpacks params, query, body)
    │
    ▼
Module Service (Business logic, transactions, rules)
    ├──► Infrastructure (CloudStorageService / Cloudflare R2)
    └──► Module Repository
             │
             ▼
        Prisma ORM (@prisma/adapter-pg)
             │
             ▼
        PostgreSQL Database
```

---

## Process Lifecycle

- **Health endpoints**: `/health` (liveness) and `/health/ready` (readiness, checks the database with `SELECT 1`). Both skip authentication and the rate limit. Details in `api-contracts.md`.
- **Graceful shutdown**: on `SIGTERM` or `SIGINT`, `src/shared/graceful-shutdown.ts` stops the cron jobs, closes the HTTP server (waiting for in-flight requests, at most 10 s), and then closes the database connections. Repeated signals share one shutdown. The exit code is 0 on success and 1 if a step failed.

## Testing

- Integration tests run against a local PostgreSQL 16 (`docker compose up -d`), by default `localhost:5432/lura_test`. They never use the Neon database unless `DATABASE_URL_TEST` is set to another `*_test` database.
- Tests that call `resetTestDatabase()` refuse to run on a database whose name does not end in `_test`.
- Vitest timeouts for tests and hooks are 30 s, because queries can be slow on a remote database.

## Storage Architecture (Cloudflare R2)

All binary assets (manga page images, covers, avatars, and EPUB files) are managed via `CloudStorageService` using `@aws-sdk/client-s3`:

1. **Object Key Hierarchy**:
   - Manga pages: `manga/{mangaId}/volumes/{volumeId}/pages/{filename}`
   - Manga covers: `manga/{mangaId}/cover/cover-{timestamp}.{ext}`
   - Volume covers: `manga/{mangaId}/volumes/{volumeId}/cover/cover-{timestamp}.{ext}`
   - Book EPUB files: `books/{bookId}/book.epub`
   - Book covers: `books/{bookId}/cover/cover-{timestamp}.{ext}`
   - User avatars: `users/{userId}/profile/avatar-{timestamp}.{ext}`

   Image sizes: manga pages are WebP up to 1000px wide, manga covers WebP up to 600px, and volume covers WebP thumbnails up to 450px (`VOLUME_COVER_WIDTH` in `src/shared/utils/volume-cover.ts`). Ingestion and the manual volume cover upload share that helper. A volume list shows every volume cover at once, so a page-sized cover there costs a lot of decoding on phones.

   To shrink covers that were stored at full size, run `pnpm run images:volume-covers:thumbnails`. It is a dry run unless `--apply` is passed, writes to the same key (no database change) and is safe to run again.

   **Replacing a cover or avatar.** Every cover and avatar upload gets a new file name (`newImageFileName` in `src/shared/utils/image-file.ts`), so the public URL changes and neither browsers nor the CDN keep showing the previous image. The old file is deleted after the database points to the new one; a failed delete is logged and leaves an unused file behind.

   **Browser caching.** `CloudStorageService.saveStream` sends a `Cache-Control` header chosen from the key (`cacheControlForKey` in `src/infrastructure/storage/cache-control.ts`): manga pages get `public, max-age=31536000, immutable`, and manga, volume and book covers get `public, max-age=86400`. EPUB files get none, because they are replaced under the same URL and the change has to show at once. User avatars get none either. Page URLs can be immutable because they carry `?v=<volume.version>` (see `listVolumePages`), so **whoever replaces the pages of a volume must bump `Volume.version`**: the manual page upload (`uploadPages`) and `IngestionService.processVolume` do it when the volume already had pages. A new write path that overwrites page files without a new version would leave browsers showing the old pages for up to a year.

   To set the header on objects uploaded before this, run `pnpm run images:cache-control`. It lists the `manga/` and `books/` keys, is a dry run unless `--apply` is passed, copies each object onto itself keeping its content, content type and metadata, and skips what already has the right value.

2. **CDN Delivery**:
   - Backend **never proxies or streams** image content in production.
   - All response DTOs provide absolute, public Cloudflare R2 CDN URLs (`storage.getPublicUrl(key)`).
   - Internal storage keys, S3 buckets, and local filesystem paths are strictly withheld from client responses.

---

## EPUB Cache

- EPUB files are cached in memory per process, bounded in total by `EPUB_CACHE_MAX_MB` (200 MB by default), with least-recently-used eviction. An upload invalidates the cached file.
- EPUB downloads still pass through the backend (`GET /books/:bookId/file`). The rule against proxying applies to images; moving EPUB delivery to the CDN is a pending decision.

## Error Pipeline & Logging

- Centralized `AppError` class with predefined domain codes (`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_PARAMS`, etc.).
- Dual-hook response normalization (`preSerialization` and `onSend`) ensures that **every** error response strictly satisfies:
  ```json
  {
    "code": "ERROR_CODE",
    "message": "Human readable explanation",
    "details": null
  }
  ```
- **Adaptive Logging**: In development, request summaries are logged with response times in milliseconds. In production, structured JSON logging is handled by Pino.

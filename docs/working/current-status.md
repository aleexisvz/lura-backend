# Current Status — Lura Platform

## Implemented Capabilities

### 1. Authentication & Users
- JWT-based authentication with strict rate limiting on `/auth/login` and `/auth/register`.
- Tokens expire after `JWT_EXPIRES_IN`; `POST /auth/refresh` renews a session in use for up to `SESSION_MAX_AGE_SECONDS` since login.
- Registration can be closed with `REGISTRATION_ENABLED`, and is closed by default in production.
- Role-based authorization (`ADMIN` and `USER`).
- User profile management with avatar uploads to Cloudflare R2.

### 2. Content Management
- Manga: Multi-volume management, cover image uploads, batch page uploads.
- Light Novels: stored as manga with `kind = LIGHT_NOVEL` (page images, volumes, manga tags), uploaded by hand.
- Books: EPUB uploads, cover image uploads, metadata editing, tag associations.
- Ingestion: Background directory watcher and automatic chapter mapper.
- Volume planning: `POST /ingestion/volume-plan` splits a series downloaded by chapters into volumes from the MangaDex map, checked against AniList (see `api-contracts.md`).

### 3. Media & Storage Delivery
- Cloudflare R2 integration via `@aws-sdk/client-s3` and `@aws-sdk/lib-storage`.
- Global CDN URL generation for all images and binary files.
- Zero server-side image proxying: native browser fetching directly from CDN.

### 4. Reading Tracking & Gamification
- Active reading sessions with automatic closing of stale sessions.
- Gamified XP rewards system with configurable caps and "Hot Weekend" 2x multipliers.
- Unified reading stats combining manga and EPUB reading metrics.
- Volume completion tracking with replay support that preserves historical pages read.
- Per-user book progress persisted in PostgreSQL (`BookProgress`), storing CFI locators, spine indices, and percentage completion.

### 5. Logging & Diagnostics
- Pino logger integrated with Fastify.
- Adaptive request logging in development (one-line method/path/status/duration).
- Centralized error normalization enforcing `{ code, message, details }`.

### 6. Frontend SPA
- React 18 + Vite + TypeScript + TanStack Query.
- Manga reader with 3-page forward and 1-page backward prefetching, hotkeys, and AFK timer.
- Book reader with `epub.js`, dual-page spread layout, theme switcher, TOC drawer, bookmarks, and notes.

### 7. Operations & Tooling
- Health endpoints: `/health` (liveness) and `/health/ready` (readiness, checks the database).
- Graceful shutdown on `SIGTERM` and `SIGINT`: stops cron jobs, drains HTTP requests, closes database connections.
- Bounded in-memory EPUB cache (`EPUB_CACHE_MAX_MB`, 200 MB by default, least-recently-used eviction).
- Typecheck (`tsc --noEmit`) runs in CI before the tests.
- pnpm is the only package manager, pinned through `packageManager`.
- Local test database through `docker compose`; tests no longer use Neon by default.
- Book progress is stored in PostgreSQL (`BookProgress`); the old JSON store was removed.
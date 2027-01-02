# Decisions Log — Lura Backend

## Architecture
- **Feature-based Modular Structure**: Adopted over global horizontal layers to keep routes, services, repositories, and domain types grouped by domain concept.
- **Repository Pattern**: Strict isolation of Prisma Client in the repository layer to prevent ORM leaks into business logic.

## Storage
- **Cloudflare R2 Object Storage**: Replaced local filesystem storage with Cloudflare R2 (S3 API compatibility). This eliminates local disk saturation and enables direct client CDN streaming.
- **Direct CDN Delivery**: All media endpoints return absolute CDN URLs. The backend does not stream image bytes directly.

## Reading Engine
- **Session Auto-Closing**: Starting a new reading session automatically finalizes any open, dangling session, preventing inflated reading times caused by abrupt browser crashes.
- **Session Duration Capping**: Maximum reading duration per session is capped (default 30 minutes) to prevent idle session exploitation.
- **Monotonic Lifetime Stats**: When resetting a volume's progress to re-read, read pages are accumulated into `historicalPagesRead` so cumulative profile statistics never drop.
- **Per-Manga Reading Ledger**: `MangaReadingStats` keeps the XP, time and sessions per user and manga, because the session purge makes the sessions unreliable as a source. Deleting a manga reverses it, so XP and level are no longer strictly monotonic. The backfill is approximate for purged history.
- **Deleted Mangas Stay Deleted**: Deleting a MangaDex manga records it in `ExcludedManga`, and ingestion refuses it unless `allowExcluded` is set. The database is deleted before R2, so a storage failure leaves only orphan files.
- **Weekend XP Event**: Automated 2x multiplier applied during Saturday and Sunday (UTC) to incentivize reading activity.

## Volume Planning
- **Volumes From a Metadata Map, Not From the Files**: A series downloaded chapter by chapter is split into volumes using the chapter -> volume map of MangaDex, read across every language (`getAggregateAllLanguages`). Language only matters for the content, not for which volume a chapter belongs to, so the English-only aggregate lost most of the map. The content itself (the images) always comes from the admin's files.
- **A Map Is Trusted Only If It Is a Sequence**: MangaDex volume data is community-made and noisy (a chapter 201.5 in "volume 23" of a series that ends at volume 10). A volume is kept only if the volumes start at 1, have no gaps and do not move back in chapter numbers; the first one that breaks the rule and everything after it is dropped.
- **Sub-Chapters Follow Their Whole Chapter**: Sources number differently (`42.1`, `42.2` against MangaDex's `42`). A sub-chapter the map does not list goes to the volume of its whole chapter, and the plan says it was assigned by base chapter, not by exact match.
- **AniList Checks, MangaDex Assigns**: AniList has no chapter -> volume data, only the volume count and release status. It is used to warn when MangaDex maps fewer volumes than exist and when a series is still running. It never fails the plan.
- **Estimate When No Source Knows**: Sources come first. For a finished series with no map, the chapters are split evenly across AniList's volume count. Otherwise, and for chapters newer than the map, they are grouped into volumes of about 200 pages (printed volumes usually hold 170 to 220), keeping sub-chapters with their whole chapter. Every such volume is marked `estimated` for the admin to review.
- **Comick and Kitsu Rejected**: Comick blocks server requests on its chapter endpoint (403), and Kitsu sets `volumeNumber` to 1 on every chapter.

## Authentication
- **Sliding Renewal, Not Refresh Tokens**: A still valid token is traded for a new one, up to 12 hours after login. It needs no new table or token storage, and keeps a stolen token short-lived unless it is renewed. There is no revocation or logout on the server; refresh tokens are the next step if that is needed. A token from the last renewal can outlive the 12 hours by one token lifetime.
- **Expiry Set on Every Sign**: Options passed to `jwt.sign` replace the plugin defaults, which had left tokens without an expiry. The service passes `expiresIn` itself, and verification requires `exp`.
- **Registration Closed by Default in Production**: The deployment is for personal use. An unset variable leaves it closed, so forgetting it cannot open the library to strangers.

## Observability
- **Pino Adaptive Request Logging**: Replaced noisy multi-line logs with concise single-line HTTP summaries in development, retaining structured JSON output for production environments.

## Operations
- **Global Rate Limit of 300 per Minute**: Each IP may send 300 requests per minute, because browsing the app quickly reached the earlier limit of 100. `/auth/login` and `/auth/register` stay at 10 per minute to slow down password guessing.
- **Proxy Hops, Not "Trust Everything"**: The client IP comes from `X-Forwarded-For` only for the number of proxies in `TRUST_PROXY_HOPS`. Trusting the whole header would let a client send a fake address and avoid the login limit.
- **Health Endpoints Without Rate Limit**: `/health` and `/health/ready` are exempt from the global rate limit, because monitors poll them often and a 429 would make a healthy instance look down.
- **Readiness Error Body**: The 503 body follows the standard `{ code, message, details }` contract, because the app normalizes every error response to that shape. Internal database errors are logged, not returned.
- **Graceful Shutdown Budget**: The HTTP close is capped at 10 s; after that the process closes the database and exits, so a stuck request cannot block a deploy.
- **Local Test Database by Default**: Tests use `localhost:5432/lura_test` unless `DATABASE_URL_TEST` is set. Shared remote databases are not used for tests, because the reset helper truncates tables and remote locks made runs flaky.
- **Backups Outside Neon, Tested on Every Run**: Neon's free plan only keeps a few hours of history, so a daily GitHub Actions job dumps the database to a private R2 bucket. Each dump is restored into a scratch database before the upload, because an untested backup may not work. Dumps are never workflow artifacts: the repository is public, and they hold emails and password hashes. The job uses a read-only database role and a token for that bucket only, so a leaked secret cannot change the library.

## Tooling & Process
- **pnpm Only**: `pnpm-lock.yaml` is the only lockfile. `package-lock.json` was removed because two lockfiles gave two sources of truth. The version is fixed in `packageManager`; the CI workflow must not set a second version.
- **Three-Level Commit Workflow**: Branches are PRs, groups of commits are solutions, and commits are small logical changes. PRs are merged with rebase so every commit reaches `main`.
- **Test Timeouts**: Tests and hooks have a 30 s timeout, because queries against a remote database can be slow.

## Storage & Reading
- **Book Progress in PostgreSQL**: Moved from `storage/book-progress.json` to the `BookProgress` table with a unique `(userId, bookId)` key. The old store had a cross-user fallback key, which is why it was replaced.
- **Bounded EPUB Cache**: The in-memory EPUB cache is capped (`EPUB_CACHE_MAX_MB`, 200 MB by default) with least-recently-used eviction, so memory does not grow with every book opened.
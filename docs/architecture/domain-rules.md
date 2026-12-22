# Lura — Domain Rules

## Content Model & Ownership

- **Global Entities**: Manga, Volume, Page, Book, and Tag entities are global and shared across all platform users.
- **Light Novels**: A light novel is a `Manga` with `kind = LIGHT_NOVEL`: volumes of page images, the manga tags (`MANGA` scope), and the same progress, completion and reading sessions (`contentType = MANGA`). Only the reading direction (left to right, in the frontend) and the finished counts in the profile stats tell it apart. Light novels are uploaded by hand; MangaDex ingestion only creates manga.
- **Tag Names**: Always stored in lowercase with single spaces, whether an admin creates the tag or ingestion imports it from MangaDex.
- **Tag Language**: Tag names are in English, as MangaDex sends them; ingestion does not translate them and stores `shounen` as `shōnen`.
- **Volume Titles**: A volume without a title of its own is stored as `Volume <number>`, whether it comes from ingestion or from a manual upload.
- **Admin Accounts**: Registration only creates `USER` accounts. An admin promotes others with `/auth/promote`, which is disabled in production. The first admin, and any admin in production, is set in the database.
- **Admin Managed**: Only users with the `ADMIN` role can create, update, delete, or upload media (pages, EPUBs, covers). Regular users do not own content records.
- **User Ownership**: Users own their reading progress (`MangaProgress`, book progress), reading sessions, reading statistics, user profile customization, and custom collections.

---

## Storage & CDN Delivery Rules

- **Cloudflare R2**: All storage objects are persisted in Cloudflare R2 through S3 API compatibility.
- **Path Abstraction**: Storage keys (`manga/{mangaId}/...`, `books/{bookId}/...`) and internal filenames must **never** be exposed in public API payloads.
- **Absolute Public URLs**: All media references returned in DTOs (`imageUrl`, `coverUrl`, `profileImageUrl`) must be absolute, fully-qualified public CDN URLs.
- **No Backend Streaming**: Media files are consumed directly from Cloudflare R2's global edge network. Fastify does not proxy or stream page images.

---

## Reading Sessions & Gamification (XP)

- **One Active Session**: A user can only have one active reading session at any given time. Starting a new session automatically closes any lingering unclosed session.
- **Session Duration Cap**: Auto-closed or manually submitted sessions are capped (default 30 minutes / `READING_XP_SESSION_CAP_SECONDS`) to prevent time inflation or cheating from background tabs.
- **XP Formula**:
  - Base XP: `durationMinutes * READING_XP_PER_MINUTE` (default: 2 XP/min).
  - Multipliers: On weekends (UTC Saturday/Sunday), the "Hot Weekend" event activates, multiplying XP awards by `READING_XP_WEEKEND_MULTIPLIER` (default: 2x).
- **Level Calculation**: Level increases progressively according to `level * 20` XP requirements per tier. Level and accumulated XP only go up while reading. The one exception is deleting a manga (see below), which takes back the XP it produced, so the level can drop.

---

## Deleting a Manga

- **Admin only**: `DELETE /manga/:mangaId`. The manga, its volumes and pages, every user's progress and completions on it, and its reading sessions are removed.
- **Reading stats are reversed**: `MangaReadingStats` records the XP, reading time and sessions each user earned on each manga. Deleting the manga subtracts those from `User.readingXpTotal`, `readingTimeTotalSeconds`, `readingTimeMangaSeconds` and `readingSessionsCount` (never below zero), so the level and the profile totals no longer count it. Pages read, volumes read and mangas read are computed from the deleted rows, so they update on their own.
- **Approximate history**: the daily purge deletes reading sessions older than 30 days, so the ledger was backfilled only from the sessions that still existed when it was added. Reading from before that and already purged is not reversed. Reading since then is exact.
- **Storage after the database**: R2 files are deleted after the database commit. If that fails, the manga is still gone and only unreferenced files remain; the failure is logged and the response has `storageCleaned: false`.
- **Not re-imported**: deleting a manga that came from MangaDex adds its MangaDex id to `ExcludedManga`. Ingestion refuses it with `MANGA_EXCLUDED` unless `--allow-excluded` is passed, which also lifts the exclusion. Mangas uploaded by hand have no MangaDex id and are not excluded.

---

## Volume Completion vs. Reading Progress

- **Completion Trigger**: A volume is marked as completed automatically when reaching the final page index, or manually by the user.
- **Progress Tracking**: `MangaProgress` tracks the active reading cursor (`page`, `volumeId`, `updatedAt`).
- **Resetting Volume Reading**:
  - When a user resets volume progress to page 1 to re-read, the volume completion is deactivated, but `timesCompleted` is preserved.
  - The read pages are safely accumulated into `historicalPagesRead` in `MangaProgress`, ensuring lifetime reading statistics (total pages read) never decrease.

---

## Book Reading Progress

- **Isolation**: Book reading progress is isolated per user and book (`userId:bookId`).
- **Progress State**: Records CFI locator, spine index, section href, progress percentage (0–100%), current estimated page, and total book pages.
- **Downgrade Protection**: The stored `totalPages` of an entire book cannot be overwritten or downgraded by transient chapter page counts emitted during EPUB section loads.
- **Completion on save**: A book is completed when any of these holds:
  - it was explicitly marked as completed;
  - its progress reaches 100%;
  - it is on its last page (`currentPage >= totalPages`, with `totalPages > 1`) and progress is at least 95%.
- **Completion is sticky**: once a book is completed, reopening it (for example at page 1) keeps it completed and keeps the original `completedAt`. `completedAt` is cleared only if the book was never completed.
- **Completed books in statistics**: the "books completed" count uses the same rule as the save path.
- **Continue reading**: the in-progress list shows the books whose stored `completed` flag is false, so it uses the same rule as the statistics. A book on its last page below 95% stays in the list and is not counted as completed.
- **Missing progress**: reading a book with no saved progress returns `null`, never another user's progress.

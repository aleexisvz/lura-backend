import cron from "node-cron";
import { logger } from "../../config/logger.js";
import { ReadingSessionRepository } from "./reading-session.repository.js";
import { ReadingSessionService } from "./reading-session.service.js";

const repo = new ReadingSessionRepository();
const service = new ReadingSessionService(repo);

export function startReadingSessionCronJobs() {
    // Run every day at 03:00 AM
    const purgeTask = cron.schedule("0 3 * * *", async () => {
        try {
            logger.info("[Cron] Starting reading session purge...");
            const deletedCount = await repo.purgeOldSessions(30);
            logger.info(`[Cron] Purged ${deletedCount} old reading sessions.`);
        } catch (error) {
            logger.error({ err: error }, "[Cron] Failed to purge reading sessions");
        }
    });

    // Run at the start of every hour
    const sweepTask = cron.schedule("0 * * * *", async () => {
        try {
            const closedCount = await service.closeStaleSessions();
            if (closedCount > 0) {
                logger.info(`[Cron] Closed ${closedCount} stale reading sessions.`);
            }
        } catch (error) {
            logger.error({ err: error }, "[Cron] Failed to close stale reading sessions");
        }
    });

    logger.info("[Cron] Reading session purge job scheduled (03:00 AM daily).");
    logger.info("[Cron] Stale reading session sweep scheduled (hourly).");
    return [purgeTask, sweepTask];
}

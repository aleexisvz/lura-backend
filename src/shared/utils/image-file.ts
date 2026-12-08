import path from "node:path";
import { logger } from "../../config/logger.js";
import type { CloudStorageService } from "../../infrastructure/storage/CloudStorageService.js";

/**
 * Every upload gets its own file name, so a replaced image gets a new public URL and browsers and the
 * CDN do not keep showing the cached one.
 */
export function newImageFileName(baseName: "cover" | "avatar", extension: string) {
  return `${baseName}-${Date.now()}${extension}`;
}

/**
 * Deletes the file of a replaced image. Call it after the new image is saved. A failure only leaves an
 * unused file behind, so it is logged and the upload still succeeds.
 */
export async function removeReplacedImage(
  storage: Pick<CloudStorageService, "removeFilesByPrefix">,
  previousKey: string | null,
  newKey: string
) {
  if (!previousKey || previousKey === newKey) {
    return;
  }

  try {
    await storage.removeFilesByPrefix(path.posix.dirname(previousKey), path.posix.basename(previousKey));
  } catch (error) {
    logger.warn({ err: error, key: previousKey }, "Could not delete the replaced image");
  }
}

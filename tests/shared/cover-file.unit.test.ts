import { afterEach, describe, expect, it, vi } from "vitest";
import { newCoverFileName, removeReplacedCover } from "../../src/shared/utils/cover-file.js";

describe("cover files (unit)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives each upload its own file name, so the public URL changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const first = newCoverFileName(".webp");
    vi.setSystemTime(2000);

    expect(first).toBe("cover-1000.webp");
    expect(newCoverFileName(".webp")).toBe("cover-2000.webp");
  });

  it("deletes the replaced file", async () => {
    const storage = { removeFilesByPrefix: vi.fn() };

    await removeReplacedCover(storage, "manga/m1/cover/cover.webp", "manga/m1/cover/cover-2.webp");

    expect(storage.removeFilesByPrefix).toHaveBeenCalledWith("manga/m1/cover", "cover.webp");
  });

  it("deletes nothing without a previous cover or when the key did not change", async () => {
    const storage = { removeFilesByPrefix: vi.fn() };

    await removeReplacedCover(storage, null, "books/b1/cover/cover-2.jpg");
    await removeReplacedCover(storage, "books/b1/cover/cover-2.jpg", "books/b1/cover/cover-2.jpg");

    expect(storage.removeFilesByPrefix).not.toHaveBeenCalled();
  });

  it("does not fail the upload when the delete fails", async () => {
    const storage = { removeFilesByPrefix: vi.fn().mockRejectedValue(new Error("R2 is down")) };

    await expect(
      removeReplacedCover(storage, "books/b1/cover/cover.jpg", "books/b1/cover/cover-2.jpg")
    ).resolves.toBeUndefined();
  });
});

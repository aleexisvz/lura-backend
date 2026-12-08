import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { UsersService } from "../../../src/modules/users/users.service.js";

describe("UsersService profile image (unit)", () => {
  it("saves under a new key and deletes the old avatar afterwards", async () => {
    const repo = {
      findUserById: vi.fn().mockResolvedValue({ id: "u1", profileImagePath: "users/u1/profile/avatar.png" }),
      updateProfileImagePath: vi.fn(async (_userId: string, profileImagePath: string) => ({ profileImagePath })),
    };
    const storage = {
      resolveUserProfileImagePath: vi.fn((userId: string, fileName: string) => `users/${userId}/profile/${fileName}`),
      saveStream: vi.fn(),
      removeFilesByPrefix: vi.fn(),
      getPublicUrl: vi.fn((key: string) => `https://cdn.example.com/${key}`),
    };
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
    const req = { file: vi.fn().mockResolvedValue({ file: Readable.from(png) }) };
    const service = new UsersService(repo as any, storage as any, {} as any, {} as any);

    const result = await service.uploadProfileImage(req as any, "u1");

    const key = repo.updateProfileImagePath.mock.calls[0]![1];
    expect(key).toMatch(/^users\/u1\/profile\/avatar-\d+\.png$/);
    expect(result.profileImageUrl).toBe(`https://cdn.example.com/${key}`);
    expect(storage.removeFilesByPrefix).toHaveBeenCalledWith("users/u1/profile", "avatar.png");
    expect(repo.updateProfileImagePath.mock.invocationCallOrder[0]!).toBeLessThan(
      storage.removeFilesByPrefix.mock.invocationCallOrder[0]!
    );
  });
});

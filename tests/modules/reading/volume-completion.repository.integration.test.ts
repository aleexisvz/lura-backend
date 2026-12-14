import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../src/infrastructure/database/prisma.js";
import { VolumeCompletionRepository } from "../../../src/modules/reading/volume-completion.repository.js";
import { disconnectTestDatabase, resetTestDatabase } from "../../helpers/db.js";

describe("VolumeCompletionRepository (integration)", () => {
    const repo = new VolumeCompletionRepository();
    let userId: string;

    beforeEach(async () => {
        await resetTestDatabase();
        const user = await prisma.user.create({
            data: { email: "reader@test.dev", username: "reader_test", password: "hash" },
        });
        userId = user.id;
    });

    afterAll(async () => {
        await disconnectTestDatabase();
    });

    async function completeSeries(kind: "MANGA" | "LIGHT_NOVEL", volumes: number) {
        const manga = await prisma.manga.create({ data: { title: `${kind} series`, kind } });
        for (let number = 1; number <= volumes; number++) {
            const volume = await prisma.volume.create({
                data: { mangaId: manga.id, number, status: "READY", pagesCount: 10 },
            });
            await repo.upsert(userId, volume.id, manga.id);
        }
    }

    it("counts manga and light novel completions apart", async () => {
        await completeSeries("MANGA", 3);
        await completeSeries("LIGHT_NOVEL", 2);

        expect(await repo.totalCompletedByUser(userId, "MANGA")).toBe(3);
        expect(await repo.totalCompletedByUser(userId, "LIGHT_NOVEL")).toBe(2);
        expect(await repo.countCompletedMangasByUser(userId, "MANGA")).toBe(1);
        expect(await repo.countCompletedMangasByUser(userId, "LIGHT_NOVEL")).toBe(1);
    });
});

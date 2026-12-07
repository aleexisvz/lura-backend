import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { VolumePlanService } from "./volume-plan.service.js";

const VolumePlanBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    mangadex: z.string().trim().min(1).max(300).optional(),
    chapters: z.array(z.string().trim().min(1).max(20)).min(1).max(5000),
    chapterPages: z.record(z.string().max(20), z.number().int().min(1).max(5000)).optional(),
  })
  .refine((value) => value.title !== undefined || value.mangadex !== undefined, {
    message: "Either title or mangadex is required",
  });

export class VolumePlanController {
  constructor(private service: VolumePlanService) {}

  buildPlan = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = VolumePlanBodySchema.parse(req.body);
    const plan = await this.service.buildPlan(body);
    return reply.send(plan);
  };
}

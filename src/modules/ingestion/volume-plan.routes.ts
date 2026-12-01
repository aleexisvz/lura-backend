import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../../shared/http/requiereAdmin.js";
import { VolumePlanController } from "./volume-plan.controller.js";
import { VolumePlanService } from "./volume-plan.service.js";

export async function volumePlanRoutes(app: FastifyInstance) {
  const controller = new VolumePlanController(new VolumePlanService());

  app.post("/volume-plan", { preHandler: requireAdmin }, controller.buildPlan);
}

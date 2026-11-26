import type { FastifyInstance } from "fastify";
import { eventRoutes } from "./modules/events/routes.js";
import { motionRoutes } from "./modules/motion/routes.js";
import { notificationRoutes } from "./modules/notifications/routes.js";
import { ptzRoutes } from "./modules/ptz/routes.js";
import { recordingRoutes } from "./modules/recordings/routes.js";
import { systemRoutes } from "./modules/system/routes.js";

/** Recording, events, motion, notification, PTZ and administration routes. */
export async function registerPhaseRoutes(app: FastifyInstance) {
  await app.register(eventRoutes, { prefix: "/api/events" });
  await app.register(recordingRoutes, { prefix: "/api" });
  await app.register(motionRoutes, { prefix: "/api" });
  await app.register(notificationRoutes, { prefix: "/api/notifications" });
  await app.register(ptzRoutes, { prefix: "/api" });
  await app.register(systemRoutes, { prefix: "/api/system" });
}

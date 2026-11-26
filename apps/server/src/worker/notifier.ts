import type { Redis } from "ioredis";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";
import { NOTIFY_QUEUE } from "../modules/events/service.js";
import { dispatchEvent } from "../modules/notifications/service.js";

let running = false;
let blocking: Redis | null = null;

/** Consumes the notification queue with a dedicated blocking connection; each event is isolated from the others. */
export function startNotifier() {
  if (running) return;
  running = true;
  blocking = redis.duplicate({ connectionName: "cv-notifier" });
  const loop = async () => {
    while (running) {
      try {
        const item = await blocking!.brpop(NOTIFY_QUEUE, 5);
        if (!item) continue;
        const eventId = Number(item[1]);
        if (Number.isFinite(eventId)) await dispatchEvent(eventId);
      } catch (err) {
        if (!running) break;
        logger.error({ err }, "Falha no processamento da fila de notificações");
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };
  void loop();
}

export function stopNotifier() {
  running = false;
  blocking?.disconnect();
}

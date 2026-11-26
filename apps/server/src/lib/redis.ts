import { Redis } from "ioredis";
import { env } from "../config/env.js";
import { logger } from "./logger.js";

function create(name: string) {
  const client = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    enableOfflineQueue: true,
    retryStrategy: (times) => Math.min(times * 500, 5000),
    connectionName: `cv-${name}`,
  });
  client.on("error", (err) => logger.warn({ err: err.message, client: name }, "Erro de conexão com o Redis"));
  return client;
}

export const redis = create("main");

let subscriber: Redis | undefined;
export function getSubscriber() {
  subscriber ??= create("sub");
  return subscriber;
}

export const BUS_CHANNEL = "cv:bus";

export type BusMessage =
  | { type: "camera.status"; cameraId: string; status: string; detail: string | null; lastSeenAt: string | null }
  | { type: "camera.changed"; cameraId: string | null }
  | { type: "event.created"; event: { id: number; cameraId: string | null; type: string; severity: string; message: string; startedAt: string } }
  | { type: "recording.state"; cameraId: string; recording: boolean }
  | { type: "motion.state"; cameraId: string; active: boolean }
  | { type: "reconcile" };

export async function publish(message: BusMessage) {
  await redis.publish(BUS_CHANNEL, JSON.stringify(message));
}

export async function subscribe(handler: (message: BusMessage) => void) {
  const sub = getSubscriber();
  await sub.subscribe(BUS_CHANNEL);
  sub.on("message", (_channel, raw) => {
    try {
      handler(JSON.parse(raw) as BusMessage);
    } catch (err) {
      logger.warn({ err }, "Mensagem inválida no barramento");
    }
  });
}

/** Best-effort distributed lock; returns false when another process holds it. */
export async function withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T | undefined> {
  const token = `${process.pid}-${Date.now()}-${Math.random()}`;
  const ok = await redis.set(`cv:lock:${key}`, token, "PX", ttlMs, "NX");
  if (!ok) return undefined;
  try {
    return await fn();
  } finally {
    await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      `cv:lock:${key}`,
      token,
    );
  }
}

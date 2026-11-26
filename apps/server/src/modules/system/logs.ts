import { drainLogBuffer, type LogEntry } from "../../lib/logger.js";
import { redis } from "../../lib/redis.js";

export const LOGS_KEY = "cv:logs";
const MAX_STORED = 2000;

/** Periodically ships captured warnings/errors from this process to a capped Redis list shared by api and worker. */
export function startLogShipping(intervalMs = 2000) {
  const timer = setInterval(async () => {
    const entries = drainLogBuffer();
    if (!entries.length) return;
    try {
      await redis
        .multi()
        .lpush(LOGS_KEY, ...entries.map((e) => JSON.stringify(e)))
        .ltrim(LOGS_KEY, 0, MAX_STORED - 1)
        .exec();
    } catch {
      /* Redis unavailable: entries are still on stdout */
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export async function readLogs(limit: number, minLevel: number, service?: string): Promise<LogEntry[]> {
  const raw = await redis.lrange(LOGS_KEY, 0, MAX_STORED - 1);
  const out: LogEntry[] = [];
  for (const line of raw) {
    try {
      const entry = JSON.parse(line) as LogEntry;
      if (entry.level < minLevel || (service && entry.service !== service)) continue;
      out.push(entry);
      if (out.length >= limit) break;
    } catch {
      /* skip */
    }
  }
  return out;
}

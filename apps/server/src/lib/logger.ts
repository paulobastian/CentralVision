import { Writable } from "node:stream";
import pino from "pino";

export type LogEntry = { level: number; time: string; service: string; msg: string; err?: string; context?: string };

const MAX_BUFFER = 500;
const buffer: LogEntry[] = [];

/** Keeps warnings and errors in memory so the process can ship them to Redis for the admin log viewer. */
const captureStream = new Writable({
  write(chunk: Buffer, _enc, done) {
    try {
      const { level, time, service, msg, err, pid: _pid, hostname: _host, ...context } = JSON.parse(chunk.toString()) as Record<string, unknown>;
      const e = err as { message?: string; stack?: string } | string | undefined;
      buffer.push({
        level: Number(level),
        time: String(time),
        service: String(service ?? ""),
        msg: String(msg ?? ""),
        err: e ? (typeof e === "string" ? e : (e.stack ?? e.message ?? JSON.stringify(e))).slice(0, 1500) : undefined,
        context: Object.keys(context).length ? JSON.stringify(context).slice(0, 1500) : undefined,
      });
      if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
    } catch {
      /* never break logging */
    }
    done();
  },
});

export const logger = pino(
  {
    level: process.env.LOG_LEVEL ?? "info",
    base: { service: process.env.SERVICE_NAME ?? "central-vision" },
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: {
      err: pino.stdSerializers.err,
      // Query strings may carry short-lived stream/playback tokens; never log them.
      req: (req: { method?: string; url?: string; ip?: string; id?: string }) => ({ id: req.id, method: req.method, url: req.url?.split("?")[0], ip: req.ip }),
    },
    redact: {
      paths: ["password", "*.password", "*.currentPassword", "*.newPassword", "headers.authorization", "headers.cookie", "token", "*.token"],
      censor: "[redacted]",
    },
  },
  pino.multistream([
    { level: "trace", stream: process.stdout },
    { level: "warn", stream: captureStream },
  ]),
);

export function drainLogBuffer(): LogEntry[] {
  return buffer.splice(0, buffer.length);
}

export type Logger = typeof logger;

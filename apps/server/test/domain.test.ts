import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parsePartial } from "../src/lib/errors.js";
import { classifyFfmpegError } from "../src/lib/ffmpeg.js";
import { buildRtspUrl, isValidHost, redactUrl, stripCredentials, withCredentials } from "../src/lib/net.js";
import { getDriver, hasDriver, listDrivers } from "../src/modules/drivers/registry.js";
import { isWithinSchedule, shouldRecord } from "../src/modules/recordings/policy.js";
import { pathNames } from "../src/modules/streaming/mediamtx.js";
import { mediamtxTransport } from "../src/modules/streaming/reconcile.js";
import { mergePermissions } from "../src/modules/users/permissions.js";
import { evaluate, OFFLINE_GRACE_MS, SIGNAL_LOST_MS } from "../src/worker/supervisor.js";

const grant = (p: Partial<{ canView: boolean; canPlayback: boolean; canPtz: boolean; canRecord: boolean }>) => ({
  canView: false,
  canPlayback: false,
  canPtz: false,
  canRecord: false,
  ...p,
});

describe("permissions", () => {
  it("admins get everything without grants", () => {
    expect(mergePermissions("admin", [])).toEqual({ view: true, playback: true, ptz: true, record: true });
  });

  it("merges camera and group grants", () => {
    const perms = mergePermissions("operator", [grant({ canView: true }), grant({ canPtz: true })]);
    expect(perms).toEqual({ view: true, playback: false, ptz: true, record: false });
  });

  it("viewers can never control PTZ or recording", () => {
    expect(mergePermissions("viewer", [grant({ canView: true, canPtz: true, canRecord: true, canPlayback: true })])).toEqual({
      view: true,
      playback: true,
      ptz: false,
      record: false,
    });
  });

  it("no grants means no access", () => {
    expect(mergePermissions("operator", []).view).toBe(false);
  });
});

describe("recording policy", () => {
  const weekday = (day: number, h: number, m = 0) => {
    const d = new Date(2026, 8, 13 + day, h, m); // 2026-09-13 is a Sunday
    expect(d.getDay()).toBe(day);
    return d;
  };

  it("handles simple and overnight ranges", () => {
    const schedule = { "1": [{ start: "08:00", end: "18:00" }], "5": [{ start: "22:00", end: "06:00" }] } as never;
    expect(isWithinSchedule(schedule, weekday(1, 9))).toBe(true);
    expect(isWithinSchedule(schedule, weekday(1, 18))).toBe(false);
    expect(isWithinSchedule(schedule, weekday(5, 23))).toBe(true);
    expect(isWithinSchedule(schedule, weekday(6, 5, 59))).toBe(true); // Saturday early morning continues Friday's range
    expect(isWithinSchedule(schedule, weekday(6, 6))).toBe(false);
  });

  it("decides when MediaMTX should record", () => {
    const now = new Date();
    expect(shouldRecord({ mode: "off", schedule: null, manualUntil: null }, now)).toBe(false);
    expect(shouldRecord({ mode: "continuous", schedule: null, manualUntil: null }, now)).toBe(true);
    expect(shouldRecord({ mode: "motion", schedule: null, manualUntil: null }, now)).toBe(true);
    expect(shouldRecord({ mode: "off", schedule: null, manualUntil: new Date(now.getTime() + 60_000) }, now)).toBe(true);
    expect(shouldRecord({ mode: "off", schedule: null, manualUntil: new Date(now.getTime() - 1) }, now)).toBe(false);
    expect(shouldRecord(null, now)).toBe(false);
  });
});

describe("status supervisor", () => {
  const path = (ready: boolean, bytes = 100) => ({ name: "p", ready, readyTime: null, source: null, tracks: ["H264"], bytesReceived: bytes, readers: [] });

  it("goes online when the path is ready and data flows", () => {
    const state = {};
    expect(evaluate(path(true), state, "unknown", 0).status).toBe("online");
  });

  it("keeps a briefly interrupted camera online (hysteresis)", () => {
    const state = {};
    evaluate(path(true), state, "unknown", 0);
    expect(evaluate(path(false), state, "online", 1000).status).toBe("online");
    expect(evaluate(path(false), state, "online", 1000 + OFFLINE_GRACE_MS).status).toBe("offline");
  });

  it("reports signal loss when bytes stop increasing", () => {
    const state = {};
    evaluate(path(true, 500), state, "unknown", 0);
    const result = evaluate(path(true, 500), state, "online", SIGNAL_LOST_MS + 1);
    expect(result.status).toBe("error");
    expect(result.detail).toContain("perda de sinal");
  });

  it("waits for the grace period before declaring a new camera offline", () => {
    const state = {};
    expect(evaluate(undefined, state, "unknown", 0).status).toBe("unknown");
    expect(evaluate(undefined, state, "unknown", OFFLINE_GRACE_MS).status).toBe("offline");
  });
});

describe("network helpers", () => {
  it("validates hosts", () => {
    expect(isValidHost("192.168.1.10")).toBe(true);
    expect(isValidHost("camera-01.local")).toBe(true);
    expect(isValidHost("fe80::1")).toBe(true);
    expect(isValidHost("bad host")).toBe(false);
    expect(isValidHost("-x.com")).toBe(false);
    expect(isValidHost("a;rm -rf")).toBe(false);
  });

  it("builds URLs with encoded credentials", () => {
    expect(buildRtspUrl({ host: "10.0.0.2", port: 554, path: "onvif1", username: "admin", password: "p@ss:w/rd" })).toBe("rtsp://admin:p%40ss%3Aw%2Frd@10.0.0.2:554/onvif1");
    expect(buildRtspUrl({ host: "fe80::1", port: 554, path: "/a" })).toBe("rtsp://[fe80::1]:554/a");
  });

  it("injects and strips credentials", () => {
    const withCreds = withCredentials("rtsp://10.0.0.2:554/live", "admin", "s3cr#t");
    expect(stripCredentials(withCreds)).toEqual({ url: "rtsp://10.0.0.2:554/live", username: "admin", password: "s3cr#t" });
  });

  it("redacts credentials from messages", () => {
    expect(redactUrl("falha em rtsp://admin:segredo@10.0.0.2/x")).toBe("falha em rtsp://***:***@10.0.0.2/x");
  });
});

describe("ffmpeg error classification", () => {
  it.each([
    ["method DESCRIBE failed: 401 Unauthorized", "auth"],
    ["method DESCRIBE failed: 404 Not Found", "not_found"],
    ["Connection refused", "network"],
    ["Connection timed out", "timeout"],
    ["Invalid data found when processing input", "unsupported"],
    ["[rtsp @ 0x1] Nonmatching transport in server reply\nrtsp://x: Invalid data found when processing input", "transport"],
  ])("%s → %s", (stderr, kind) => {
    expect(classifyFfmpegError(stderr).kind).toBe(kind);
  });
});

describe("partial updates", () => {
  const schema = z.object({ name: z.string(), transport: z.enum(["tcp", "udp"]).default("tcp"), enabled: z.boolean().default(true) });

  it("never fills omitted fields with defaults", () => {
    expect(parsePartial(schema, { name: "Garagem" })).toEqual({ name: "Garagem" });
  });

  it("keeps explicitly sent values and still validates them", () => {
    expect(parsePartial(schema, { transport: "udp", enabled: false })).toEqual({ transport: "udp", enabled: false });
    expect(() => parsePartial(schema, { transport: "http" })).toThrow();
  });
});

describe("RTSP transport", () => {
  it("maps camera transport to MediaMTX values", () => {
    expect(mediamtxTransport("tcp")).toBe("tcp");
    expect(mediamtxTransport("udp")).toBe("udp");
    expect(mediamtxTransport("auto")).toBe("automatic");
  });
});

describe("drivers", () => {
  it("registers the required vendors", () => {
    for (const id of ["generic-rtsp", "onvif", "yoosee", "5gsee", "icam365", "v360pro"]) expect(hasDriver(id)).toBe(true);
  });

  it("falls back to generic RTSP for unknown vendors", () => {
    expect(getDriver("desconhecido").id).toBe("generic-rtsp");
  });

  it("every driver has notes and valid candidate paths", () => {
    for (const d of listDrivers()) {
      expect(d.notes.length).toBeGreaterThan(20);
      for (const c of d.streamCandidates) expect(c.main.startsWith("/")).toBe(true);
    }
  });
});

describe("MediaMTX path names", () => {
  const id = "5f26b179-ec21-4eb3-b13b-53c32c71f372";
  it("round-trips", () => {
    expect(pathNames.parse(pathNames.main(id))).toEqual({ cameraId: id, variant: "main" });
    expect(pathNames.parse(pathNames.sub(id))).toEqual({ cameraId: id, variant: "sub" });
    expect(pathNames.parse(pathNames.transcoded(id))).toEqual({ cameraId: id, variant: "h264" });
    expect(pathNames.parse("cam-../../etc")).toBeNull();
  });
});

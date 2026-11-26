import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { webhookProvider, webhookUrlError } from "../src/modules/notifications/providers.js";
import { MASK, maskConfig, mergeSecrets, shouldDeliver } from "../src/modules/notifications/service.js";
import { isMotionMessage } from "../src/worker/motion.js";

describe("channel filters", () => {
  const channel = { enabled: true, eventTypes: [] as string[], minSeverity: "warning" as const };

  it("respects minimum severity", () => {
    expect(shouldDeliver(channel, { type: "camera_online", severity: "info" })).toBe(false);
    expect(shouldDeliver(channel, { type: "camera_offline", severity: "critical" })).toBe(true);
  });

  it("respects event type selection and disabled channels", () => {
    expect(shouldDeliver({ ...channel, eventTypes: ["motion"] }, { type: "disk_low", severity: "warning" })).toBe(false);
    expect(shouldDeliver({ ...channel, eventTypes: ["motion"] }, { type: "motion", severity: "warning" })).toBe(true);
    expect(shouldDeliver({ ...channel, enabled: false }, { type: "motion", severity: "critical" })).toBe(false);
  });
});

describe("secret handling", () => {
  it("masks secrets in API responses", () => {
    const masked = maskConfig("telegram", { botToken: "123:abc", chatId: "42" });
    expect(masked.botToken).toBe(MASK);
    expect(masked.has_botToken).toBe(true);
    expect(masked.chatId).toBe("42");
  });

  it("keeps stored secrets when the client sends the mask or nothing", () => {
    const previous = { host: "smtp", password: "segredo" };
    expect(mergeSecrets("email", { host: "smtp2", password: MASK }, previous).password).toBe("segredo");
    expect(mergeSecrets("email", { host: "smtp2", password: "" }, previous).password).toBe("segredo");
    expect(mergeSecrets("email", { host: "smtp2", password: "nova" }, previous).password).toBe("nova");
  });
});

describe("webhook SSRF protection", () => {
  it.each([
    ["http://api:3000/internal/mediamtx/auth", true],
    ["https://postgres/", true],
    ["https://127.0.0.1/hook", true],
    ["https://169.254.169.254/latest/meta-data", true],
    ["https://user:pass@example.com/hook", true],
    ["ftp://example.com", true],
    ["https://hooks.example.com/cv", false],
    ["https://192.168.1.50:8123/api/webhook/cv", false],
  ])("%s → blocked=%s", (url, blocked) => {
    expect(Boolean(webhookUrlError(url))).toBe(blocked);
  });
});

describe("webhook delivery", () => {
  it("posts JSON with a verifiable HMAC signature", async () => {
    let received: { headers: http.IncomingHttpHeaders; body: string } | null = null;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received = { headers: req.headers, body };
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      // Direct send bypasses schema validation (which blocks loopback) to exercise the transport.
      await webhookProvider.send(
        { url: `http://127.0.0.1:${port}/hook`, secret: "s3cr3t", includeSnapshot: false },
        { eventId: 7, type: "motion", typeLabel: "Movimento", severity: "warning", message: "Movimento", cameraId: "c1", cameraName: "Portão", startedAt: new Date("2026-01-01T00:00:00Z"), data: null, link: "https://cv/eventos" },
      );
      expect(received).not.toBeNull();
      const { headers, body } = received!;
      const expected = createHmac("sha256", "s3cr3t").update(`${headers["x-cv-timestamp"]}.${body}`).digest("hex");
      expect(headers["x-cv-signature"]).toBe(`sha256=${expected}`);
      expect(JSON.parse(body)).toMatchObject({ id: 7, type: "motion", camera: { id: "c1", name: "Portão" } });
    } finally {
      server.close();
    }
  });
});

describe("ONVIF motion messages", () => {
  const msg = (topic: string, name: string, value: unknown) => ({
    topic: { _: topic },
    message: { message: { data: { simpleItem: { $: { Name: name, Value: value } } } } },
  });

  it("recognizes common motion topics", () => {
    expect(isMotionMessage(msg("tns1:RuleEngine/CellMotionDetector/Motion", "IsMotion", true))).toBe(true);
    expect(isMotionMessage(msg("tns1:RuleEngine/CellMotionDetector/Motion", "IsMotion", false))).toBe(false);
    expect(isMotionMessage(msg("tns1:VideoSource/MotionAlarm", "State", "true"))).toBe(true);
  });

  it("ignores unrelated events", () => {
    expect(isMotionMessage(msg("tns1:Device/Trigger/DigitalInput", "LogicalState", true))).toBeNull();
  });
});

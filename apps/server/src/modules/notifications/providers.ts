import net from "node:net";
import nodemailer from "nodemailer";
import { z } from "zod";
import { env } from "../../config/env.js";
import { hmacSha256 } from "../../lib/crypto.js";

export type NotificationPayload = {
  eventId: number;
  type: string;
  typeLabel: string;
  severity: "info" | "warning" | "critical";
  message: string;
  cameraId: string | null;
  cameraName: string | null;
  startedAt: Date;
  data: Record<string, unknown> | null;
  snapshot?: Buffer;
  link: string;
};

/**
 * Extension point for new channels (e.g. WhatsApp Business API, Microsoft Teams, SMS).
 * Implement `schema`, `secretFields` and `send`, then register it in `providers` below.
 */
export interface NotificationProvider<C> {
  type: string;
  label: string;
  schema: z.ZodType<C>;
  /** Fields that are encrypted at rest and never returned by the API. */
  secretFields: (keyof C & string)[];
  send(config: C, payload: NotificationPayload): Promise<void>;
}

const SEVERITY_LABEL = { info: "Informação", warning: "Atenção", critical: "Crítico" } as const;
const SEVERITY_ICON = { info: "ℹ️", warning: "⚠️", critical: "🚨" } as const;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function formatText(p: NotificationPayload) {
  const when = p.startedAt.toLocaleString("pt-BR", { timeZone: process.env.TZ || "America/Sao_Paulo" });
  return { when, title: `${SEVERITY_ICON[p.severity]} ${p.typeLabel}${p.cameraName ? ` — ${p.cameraName}` : ""}` };
}

const emailSchema = z.object({
  host: z.string().trim().min(1, "Informe o servidor SMTP").max(253),
  port: z.number().int().min(1).max(65535).default(587),
  secure: z.boolean().default(false),
  username: z.string().max(254).optional().default(""),
  password: z.string().max(256).optional().default(""),
  from: z.string().trim().min(3, "Informe o remetente").max(254),
  to: z.array(z.email("E-mail de destino inválido")).min(1, "Informe ao menos um destinatário").max(20),
});

export const emailProvider: NotificationProvider<z.infer<typeof emailSchema>> = {
  type: "email",
  label: "E-mail (SMTP)",
  schema: emailSchema,
  secretFields: ["password"],
  async send(config, p) {
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.username ? { user: config.username, pass: config.password } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    const { when, title } = formatText(p);
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a">
<h2 style="margin:0 0 8px">${escapeHtml(title)}</h2>
<p style="margin:0 0 12px">${escapeHtml(p.message)}</p>
<table style="border-collapse:collapse">
<tr><td style="padding:2px 12px 2px 0;color:#64748b">Data e hora</td><td>${escapeHtml(when)}</td></tr>
<tr><td style="padding:2px 12px 2px 0;color:#64748b">Gravidade</td><td>${SEVERITY_LABEL[p.severity]}</td></tr>
${p.cameraName ? `<tr><td style="padding:2px 12px 2px 0;color:#64748b">Câmera</td><td>${escapeHtml(p.cameraName)}</td></tr>` : ""}
</table>
${p.snapshot ? '<p><img src="cid:snapshot" alt="Imagem do evento" style="max-width:640px;border-radius:6px"/></p>' : ""}
<p><a href="${escapeHtml(p.link)}">Abrir no Central Vision</a></p></div>`;
    await transport.sendMail({
      from: config.from,
      to: config.to,
      subject: `[Central Vision] ${title}`,
      text: `${title}\n${p.message}\n${when}\n${p.link}`,
      html,
      attachments: p.snapshot ? [{ filename: "evento.jpg", content: p.snapshot, cid: "snapshot" }] : [],
    });
  },
};

const telegramSchema = z.object({
  botToken: z
    .string()
    .trim()
    .regex(/^\d{5,}:[\w-]{30,}$/, "Token do bot inválido (formato 123456:ABC…)"),
  chatId: z
    .string()
    .trim()
    .regex(/^-?\d+$|^@[\w]{5,}$/, "Chat ID inválido (número ou @canal)"),
});

async function telegramCall(token: string, method: string, body: FormData | object) {
  const isForm = body instanceof FormData;
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  if (!res.ok || !json.ok) throw new Error(`Telegram: ${json.description ?? res.status}`);
}

export const telegramProvider: NotificationProvider<z.infer<typeof telegramSchema>> = {
  type: "telegram",
  label: "Telegram",
  schema: telegramSchema,
  secretFields: ["botToken"],
  async send(config, p) {
    const { when, title } = formatText(p);
    const text = `<b>${escapeHtml(title)}</b>\n${escapeHtml(p.message)}\n🕒 ${escapeHtml(when)}\n<a href="${escapeHtml(p.link)}">Abrir no Central Vision</a>`;
    if (p.snapshot) {
      const form = new FormData();
      form.set("chat_id", config.chatId);
      form.set("caption", text.slice(0, 1000));
      form.set("parse_mode", "HTML");
      form.set("photo", new Blob([new Uint8Array(p.snapshot)], { type: "image/jpeg" }), "evento.jpg");
      await telegramCall(config.botToken, "sendPhoto", form);
    } else {
      await telegramCall(config.botToken, "sendMessage", { chat_id: config.chatId, text, parse_mode: "HTML", disable_web_page_preview: true });
    }
  },
};

const INTERNAL_HOSTS = new Set(["localhost", "postgres", "redis", "api", "worker", "mediamtx", "gateway", "camsim"]);

/** Blocks webhooks aimed at the Central Vision containers themselves or at loopback/link-local/metadata addresses (SSRF). */
export function webhookUrlError(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "URL inválida";
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && env.ALLOW_HTTP_WEBHOOKS)) return "Use https:// (http só é permitido com ALLOW_HTTP_WEBHOOKS=true)";
  if (url.username || url.password) return "Não inclua credenciais na URL; use o segredo de assinatura";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (INTERNAL_HOSTS.has(host) || host.endsWith(".internal") || host.endsWith(".localhost")) return "Destino não permitido";
  if (net.isIP(host)) {
    if (/^(127\.|0\.|169\.254\.)/.test(host) || host === "::1" || host.startsWith("fe80:")) return "Destino não permitido (loopback/link-local)";
  }
  return null;
}

const webhookSchema = z.object({
  url: z
    .string()
    .trim()
    .max(2048)
    .superRefine((v, ctx) => {
      const err = webhookUrlError(v);
      if (err) ctx.addIssue({ code: "custom", message: err });
    }),
  secret: z.string().max(256).optional().default(""),
  includeSnapshot: z.boolean().default(false),
});

export const webhookProvider: NotificationProvider<z.infer<typeof webhookSchema>> = {
  type: "webhook",
  label: "Webhook (JSON)",
  schema: webhookSchema,
  secretFields: ["secret"],
  async send(config, p) {
    const body = JSON.stringify({
      id: p.eventId,
      type: p.type,
      typeLabel: p.typeLabel,
      severity: p.severity,
      message: p.message,
      camera: p.cameraId ? { id: p.cameraId, name: p.cameraName } : null,
      startedAt: p.startedAt.toISOString(),
      data: p.data,
      link: p.link,
      snapshot: config.includeSnapshot && p.snapshot ? `data:image/jpeg;base64,${p.snapshot.toString("base64")}` : undefined,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "CentralVision-Webhook/1.0", "X-CV-Event": p.type, "X-CV-Timestamp": timestamp };
    // Receivers verify: HMAC-SHA256(secret, `${timestamp}.${body}`) === X-CV-Signature (sha256=<hex>).
    if (config.secret) headers["X-CV-Signature"] = `sha256=${hmacSha256(config.secret, `${timestamp}.${body}`)}`;
    const res = await fetch(config.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Webhook respondeu ${res.status}`);
  },
};

export const providers = { email: emailProvider, telegram: telegramProvider, webhook: webhookProvider } as const;
export type ProviderType = keyof typeof providers;
export const isProviderType = (t: string): t is ProviderType => t in providers;

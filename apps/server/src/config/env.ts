import { z } from "zod";

const placeholder = /change[-_]?me|changeme|example|placeholder|^secret$|^password$/i;

const secret = (name: string, min: number) =>
  z
    .string({ error: `${name} é obrigatório` })
    .min(min, `${name} deve ter pelo menos ${min} caracteres`)
    .refine((v) => !placeholder.test(v), `${name} contém um valor de exemplo; gere um segredo real (scripts/generate-secrets)`);

const bool = z
  .enum(["true", "false", "1", "0", "yes", "no"])
  .transform((v) => v === "true" || v === "1" || v === "yes");

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  API_HOST: z.string().default("0.0.0.0"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_URL: z.url().default("https://localhost"),
  TRUST_PROXY: bool.default(true),
  COOKIE_SECURE: bool.default(true),

  DATABASE_URL: z.string().startsWith("postgres"),
  REDIS_URL: z.string().startsWith("redis"),

  JWT_SECRET: secret("JWT_SECRET", 32),
  ENCRYPTION_KEY: secret("ENCRYPTION_KEY", 44).refine(
    (v) => Buffer.from(v, "base64").length === 32,
    "ENCRYPTION_KEY deve ser 32 bytes em base64",
  ),

  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  SESSION_IDLE_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(2160).default(168),
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),

  MEDIAMTX_API_URL: z.url().default("http://mediamtx:9997"),
  MEDIAMTX_PLAYBACK_URL: z.url().default("http://mediamtx:9996"),
  MEDIAMTX_RTSP_URL: z.string().startsWith("rtsp://").default("rtsp://mediamtx:8554"),
  MEDIAMTX_INTERNAL_USER: z.string().min(3).default("cv-internal"),
  // Embedded in MediaMTX transcoding commands, so it must not contain shell/URL special characters.
  MEDIAMTX_INTERNAL_PASSWORD: secret("MEDIAMTX_INTERNAL_PASSWORD", 24).regex(/^[A-Za-z0-9_-]+$/, "MEDIAMTX_INTERNAL_PASSWORD deve conter apenas letras, números, _ e -"),

  RECORDINGS_PATH: z.string().default("/recordings"),
  RECORDINGS_PATH_IN_MEDIAMTX: z.string().default("/recordings"),
  ALLOW_HTTP_WEBHOOKS: bool.default(false),
  UPDATE_CHECK_URL: z.url().optional(),
  APP_VERSION: z.string().default("1.0.0"),
});

export type Env = z.infer<typeof schema>;

function load(): Env {
  // docker compose passes unset optional variables as empty strings.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    // Logger may not exist yet; configuration errors must be visible on stderr.
    console.error(`Configuração inválida:\n${lines.join("\n")}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = load();

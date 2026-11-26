import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { sessions, users } from "../../db/schema.js";
import { AppError, badRequest, parse, unauthorized } from "../../lib/errors.js";
import { redis } from "../../lib/redis.js";
import { decryptOptional, secretBox } from "../../lib/secrets.js";
import { createEvent } from "../events/service.js";
import { audit } from "../system/audit.js";
import { assertSameOrigin, currentUser, requireAuth } from "./guard.js";
import { hashPassword, passwordPolicyError, verifyPassword } from "./password.js";
import { invalidateUserCache, login, refresh, revokeAllForUser, revokeByRefreshToken, toPublicUser, type LoginResult } from "./service.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./totp.js";

const COOKIE = "cv_refresh";
const COOKIE_PATH = "/api/auth";

function setRefreshCookie(reply: FastifyReply, result: LoginResult) {
  reply.setCookie(COOKIE, result.refreshToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "strict",
    path: COOKIE_PATH,
    expires: result.refreshExpiresAt,
  });
}

const client = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers["user-agent"] });

const loginBody = z.object({
  username: z.string().trim().min(1, "Informe o usuário").max(64),
  password: z.string().min(1, "Informe a senha").max(256),
  totpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "O código deve ter 6 dígitos")
    .optional(),
});

export async function authRoutes(app: FastifyInstance) {
  app.post(
    "/login",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: { tags: ["Autenticação"], summary: "Entrar (usuário, senha e código 2FA opcional)" },
    },
    async (req, reply) => {
      const body = parse(loginBody, req.body);
      const result = await login(body, client(req));
      setRefreshCookie(reply, result);
      return { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user };
    },
  );

  app.post(
    "/refresh",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { tags: ["Autenticação"], summary: "Renovar token de acesso (cookie HttpOnly)" } },
    async (req, reply) => {
      assertSameOrigin(req);
      const token = req.cookies[COOKIE];
      if (!token) throw unauthorized("Sessão expirada. Entre novamente.");
      try {
        const result = await refresh(token, client(req));
        setRefreshCookie(reply, result);
        return { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user };
      } catch (err) {
        if (!(err instanceof AppError) || err.code !== "REFRESH_RACE") reply.clearCookie(COOKIE, { path: COOKIE_PATH });
        throw err;
      }
    },
  );

  app.post("/logout", { schema: { tags: ["Autenticação"], summary: "Encerrar sessão" } }, async (req, reply) => {
    assertSameOrigin(req);
    const token = req.cookies[COOKIE];
    if (token) await revokeByRefreshToken(token);
    reply.clearCookie(COOKIE, { path: COOKIE_PATH });
    return { ok: true };
  });

  app.get(
    "/me",
    { preHandler: requireAuth, config: { allowPendingPasswordChange: true }, schema: { tags: ["Autenticação"], summary: "Usuário autenticado" } },
    async (req) => {
      const [user] = await db.select().from(users).where(eq(users.id, currentUser(req).id));
      if (!user) throw unauthorized();
      return toPublicUser(user);
    },
  );

  app.post(
    "/change-password",
    {
      preHandler: requireAuth,
      config: { allowPendingPasswordChange: true, rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: { tags: ["Autenticação"], summary: "Alterar a própria senha" },
    },
    async (req) => {
      const me = currentUser(req);
      const body = parse(z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().max(256) }), req.body);
      const [user] = await db.select().from(users).where(eq(users.id, me.id));
      if (!user) throw unauthorized();
      if (!(await verifyPassword(user.passwordHash, body.currentPassword))) {
        await audit(req, { action: "auth.change_password_failed" });
        throw new AppError(400, "INVALID_CURRENT_PASSWORD", "Senha atual incorreta");
      }
      const policy = passwordPolicyError(body.newPassword, user.username);
      if (policy) throw badRequest(policy);
      if (await verifyPassword(user.passwordHash, body.newPassword)) throw badRequest("A nova senha deve ser diferente da atual");
      await db
        .update(users)
        .set({ passwordHash: await hashPassword(body.newPassword), mustChangePassword: false, passwordChangedAt: new Date() })
        .where(eq(users.id, me.id));
      await revokeAllForUser(me.id, me.familyId);
      invalidateUserCache(me.id);
      await audit(req, { action: "auth.change_password", targetType: "user", targetId: me.id });
      return { ok: true };
    },
  );

  app.get("/sessions", { preHandler: requireAuth, schema: { tags: ["Autenticação"], summary: "Sessões ativas do usuário" } }, async (req) => {
    const me = currentUser(req);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, me.id));
    const active = rows.filter((s) => !s.revokedAt && s.expiresAt > new Date());
    return active.map((s) => ({ id: s.id, ip: s.ip, userAgent: s.userAgent, createdAt: s.familyCreatedAt, lastUsedAt: s.lastUsedAt, current: s.familyId === me.familyId }));
  });

  app.post("/totp/setup", { preHandler: requireAuth, schema: { tags: ["Autenticação"], summary: "Iniciar configuração de 2FA" } }, async (req) => {
    const me = currentUser(req);
    const secret = generateTotpSecret();
    await redis.set(`cv:totp:pending:${me.id}`, secretBox.encrypt(secret), "EX", 600);
    const uri = otpauthUri(secret, me.username);
    return { secret, otpauthUri: uri, qrCodeDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  });

  app.post("/totp/enable", { preHandler: requireAuth, schema: { tags: ["Autenticação"], summary: "Confirmar e ativar 2FA" } }, async (req) => {
    const me = currentUser(req);
    const { code } = parse(z.object({ code: z.string().trim() }), req.body);
    const pending = await redis.get(`cv:totp:pending:${me.id}`);
    if (!pending) throw badRequest("A configuração expirou. Inicie novamente.");
    if (!verifyTotp(secretBox.decrypt(pending), code)) throw badRequest("Código inválido. Verifique o horário do celular.");
    await db.update(users).set({ totpSecretEnc: pending, totpEnabled: true }).where(eq(users.id, me.id));
    await redis.del(`cv:totp:pending:${me.id}`);
    invalidateUserCache(me.id);
    await audit(req, { action: "auth.totp_enabled", targetType: "user", targetId: me.id });
    return { ok: true };
  });

  app.post("/totp/disable", { preHandler: requireAuth, schema: { tags: ["Autenticação"], summary: "Desativar 2FA" } }, async (req) => {
    const me = currentUser(req);
    const body = parse(z.object({ password: z.string().min(1).max(256), code: z.string().trim() }), req.body);
    const [user] = await db.select().from(users).where(eq(users.id, me.id));
    if (!user?.totpEnabled) throw badRequest("A verificação em duas etapas não está ativa");
    const secret = decryptOptional(user.totpSecretEnc);
    if (!(await verifyPassword(user.passwordHash, body.password)) || !secret || !verifyTotp(secret, body.code)) {
      throw badRequest("Senha ou código inválidos");
    }
    await db.update(users).set({ totpSecretEnc: null, totpEnabled: false }).where(eq(users.id, me.id));
    invalidateUserCache(me.id);
    await audit(req, { action: "auth.totp_disabled", targetType: "user", targetId: me.id });
    await createEvent({ type: "config_changed", message: `Verificação em duas etapas desativada para "${me.username}"`, data: { userId: me.id } });
    return { ok: true };
  });
}

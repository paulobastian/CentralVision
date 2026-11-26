import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { sessions, users, type User } from "../../db/schema.js";
import { randomToken, sha256 } from "../../lib/crypto.js";
import { AppError, unauthorized } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { redis } from "../../lib/redis.js";
import { decryptOptional } from "../../lib/secrets.js";
import { createEvent } from "../events/service.js";
import { audit } from "../system/audit.js";
import type { AuthUser } from "../users/permissions.js";
import { burnPasswordCheck, verifyPassword } from "./password.js";
import { signAccessToken } from "./tokens.js";
import { verifyTotp } from "./totp.js";

export type ClientInfo = { ip: string; userAgent?: string };

export type LoginResult = {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: PublicUser;
};

export type PublicUser = Pick<User, "id" | "username" | "name" | "email" | "role" | "mustChangePassword" | "totpEnabled" | "lastLoginAt">;

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  role: u.role,
  mustChangePassword: u.mustChangePassword,
  totpEnabled: u.totpEnabled,
  lastLoginAt: u.lastLoginAt,
});

const IP_FAIL_WINDOW_SECONDS = 15 * 60;
const IP_FAIL_ALERT_THRESHOLD = 10;
// Two tabs refreshing concurrently present the same token; tolerate that instead of flagging theft.
const REFRESH_REUSE_GRACE_MS = 20_000;

const invalidCredentials = () => new AppError(401, "INVALID_CREDENTIALS", "Usuário ou senha inválidos");

async function registerIpFailure(client: ClientInfo, username: string) {
  const key = `cv:loginfail:ip:${client.ip}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, IP_FAIL_WINDOW_SECONDS);
  if (count >= IP_FAIL_ALERT_THRESHOLD) {
    const alertKey = `cv:loginfail:alerted:${client.ip}`;
    if (await redis.set(alertKey, "1", "EX", 3600, "NX")) {
      await createEvent({
        type: "suspicious_access",
        message: `${count} tentativas de login inválidas do IP ${client.ip} em 15 minutos`,
        data: { ip: client.ip, lastUsername: username, userAgent: client.userAgent },
      });
    }
  }
}

async function issueSession(user: User, client: ClientInfo, familyId: string, familyCreatedAt: Date) {
  const refreshToken = randomToken(32);
  const now = Date.now();
  const idleExpiry = now + env.SESSION_IDLE_HOURS * 3600_000;
  const maxExpiry = familyCreatedAt.getTime() + env.SESSION_MAX_HOURS * 3600_000;
  const expiresAt = new Date(Math.min(idleExpiry, maxExpiry));
  await db.insert(sessions).values({
    userId: user.id,
    tokenHash: sha256(refreshToken),
    familyId,
    familyCreatedAt,
    ip: client.ip,
    userAgent: client.userAgent?.slice(0, 512),
    expiresAt,
  });
  const accessToken = await signAccessToken({ sub: user.id, role: user.role, fam: familyId, mcp: user.mustChangePassword });
  return { accessToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS, refreshToken, refreshExpiresAt: expiresAt, user: toPublicUser(user) };
}

export async function login(input: { username: string; password: string; totpCode?: string }, client: ClientInfo): Promise<LoginResult> {
  const username = input.username.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.username, username));

  if (!user) {
    await burnPasswordCheck(input.password);
    await registerIpFailure(client, username);
    await audit(null, { action: "auth.login_failed", details: { username, reason: "unknown_user", ip: client.ip } });
    throw invalidCredentials();
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await registerIpFailure(client, username);
    const until = user.lockedUntil.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    throw new AppError(423, "ACCOUNT_LOCKED", `Conta bloqueada por excesso de tentativas. Tente novamente após ${until}.`);
  }

  const passwordOk = await verifyPassword(user.passwordHash, input.password);
  if (!passwordOk || !user.isActive) {
    const failures = user.failedLoginCount + 1;
    const lock = failures >= env.LOGIN_MAX_ATTEMPTS;
    await db
      .update(users)
      .set({
        failedLoginCount: lock ? 0 : failures,
        lockedUntil: lock ? new Date(Date.now() + env.LOGIN_LOCK_MINUTES * 60_000) : user.lockedUntil,
      })
      .where(eq(users.id, user.id));
    await registerIpFailure(client, username);
    await audit(null, { action: "auth.login_failed", userId: user.id, username: user.username, details: { reason: passwordOk ? "inactive" : "bad_password", ip: client.ip } });
    await createEvent({
      type: lock ? "suspicious_access" : "login_failed",
      message: lock
        ? `Conta "${user.username}" bloqueada após ${env.LOGIN_MAX_ATTEMPTS} tentativas inválidas (IP ${client.ip})`
        : `Tentativa de login inválida para "${user.username}" (IP ${client.ip})`,
      data: { username: user.username, ip: client.ip },
    });
    if (!passwordOk) throw invalidCredentials();
    throw new AppError(403, "ACCOUNT_DISABLED", "Usuário desativado. Procure o administrador.");
  }

  if (user.totpEnabled) {
    if (!input.totpCode) throw new AppError(401, "TOTP_REQUIRED", "Informe o código de verificação em duas etapas");
    const secret = decryptOptional(user.totpSecretEnc);
    const replayKey = `cv:totp:used:${user.id}:${input.totpCode}`;
    if (!secret || !verifyTotp(secret, input.totpCode) || !(await redis.set(replayKey, "1", "EX", 90, "NX"))) {
      await audit(null, { action: "auth.totp_failed", userId: user.id, username: user.username, details: { ip: client.ip } });
      await registerIpFailure(client, username);
      throw new AppError(401, "TOTP_INVALID", "Código de verificação inválido");
    }
  }

  await db.update(users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, user.id));
  const result = await issueSession(user, client, randomUUID(), new Date());
  await audit(null, { action: "auth.login", userId: user.id, username: user.username, details: { ip: client.ip, userAgent: client.userAgent } });
  return result;
}

export async function refresh(refreshToken: string, client: ClientInfo): Promise<LoginResult> {
  const hash = sha256(refreshToken);
  const [session] = await db.select().from(sessions).where(eq(sessions.tokenHash, hash));
  if (!session) throw unauthorized("Sessão expirada. Entre novamente.");

  if (session.revokedAt) {
    if (Date.now() - session.revokedAt.getTime() < REFRESH_REUSE_GRACE_MS) {
      throw new AppError(401, "REFRESH_RACE", "Sessão já renovada em outra aba");
    }
    await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, session.familyId), isNull(sessions.revokedAt)));
    logger.warn({ userId: session.userId, ip: client.ip }, "Reuso de refresh token detectado; família de sessões revogada");
    await audit(null, { action: "auth.refresh_reuse", userId: session.userId, details: { ip: client.ip } });
    await createEvent({ type: "suspicious_access", message: `Reuso de token de sessão detectado (IP ${client.ip}). Sessões do usuário foram encerradas.`, data: { userId: session.userId, ip: client.ip } });
    throw unauthorized("Sessão inválida. Entre novamente.");
  }

  if (session.expiresAt < new Date()) throw unauthorized("Sessão expirada. Entre novamente.");

  const [user] = await db.select().from(users).where(eq(users.id, session.userId));
  if (!user || !user.isActive) throw unauthorized("Usuário inválido ou desativado");

  const revoked = await db
    .update(sessions)
    .set({ revokedAt: new Date(), lastUsedAt: new Date() })
    .where(and(eq(sessions.id, session.id), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  if (revoked.length === 0) throw new AppError(401, "REFRESH_RACE", "Sessão já renovada em outra aba");

  return issueSession(user, client, session.familyId, session.familyCreatedAt);
}

export async function revokeByRefreshToken(refreshToken: string) {
  const [session] = await db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
  if (session) await revokeFamily(session.familyId);
}

export async function revokeFamily(familyId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  familyCache.delete(familyId);
}

export async function revokeAllForUser(userId: string, exceptFamilyId?: string) {
  const cond = exceptFamilyId
    ? and(eq(sessions.userId, userId), isNull(sessions.revokedAt), sql`${sessions.familyId} <> ${exceptFamilyId}`)
    : and(eq(sessions.userId, userId), isNull(sessions.revokedAt));
  await db.update(sessions).set({ revokedAt: new Date() }).where(cond);
  familyCache.clear();
}

const familyCache = new Map<string, { active: boolean; at: number }>();

async function isFamilyActive(familyId: string): Promise<boolean> {
  const cached = familyCache.get(familyId);
  if (cached && Date.now() - cached.at < 10_000) return cached.active;
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .limit(1);
  // Right after rotation the previous row is revoked and the new one active, so the family stays active.
  const active = Boolean(row);
  familyCache.set(familyId, { active, at: Date.now() });
  return active;
}

const userCache = new Map<string, { user: User; at: number }>();

export function invalidateUserCache(userId?: string) {
  if (userId) userCache.delete(userId);
  else userCache.clear();
}

/** Drops every cached session/user decision (e.g. after a configuration restore revoked all sessions). */
export function invalidateAuthCaches() {
  userCache.clear();
  familyCache.clear();
}

export async function resolveAuthUser(claims: { sub: string; fam: string }): Promise<AuthUser> {
  if (!(await isFamilyActive(claims.fam))) throw unauthorized("Sessão encerrada. Entre novamente.");
  let entry = userCache.get(claims.sub);
  if (!entry || Date.now() - entry.at > 10_000) {
    const [user] = await db.select().from(users).where(eq(users.id, claims.sub));
    if (!user) throw unauthorized("Usuário não encontrado");
    entry = { user, at: Date.now() };
    userCache.set(claims.sub, entry);
  }
  const u = entry.user;
  if (!u.isActive) throw unauthorized("Usuário desativado");
  return { id: u.id, username: u.username, name: u.name, role: u.role, mustChangePassword: u.mustChangePassword, familyId: claims.fam };
}

export async function cleanupExpiredSessions() {
  await db.delete(sessions).where(sql`${sessions.expiresAt} < now() - interval '7 days'`);
}

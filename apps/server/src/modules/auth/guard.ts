import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, forbidden, unauthorized } from "../../lib/errors.js";
import type { AuthUser, Role } from "../users/permissions.js";
import { resolveAuthUser } from "./service.js";
import { verifyAccessToken } from "./tokens.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
  }
  interface FastifyContextConfig {
    allowPendingPasswordChange?: boolean;
  }
}

export async function requireAuth(req: FastifyRequest, _reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  let claims;
  try {
    claims = await verifyAccessToken(header.slice(7));
  } catch {
    throw new AppError(401, "TOKEN_EXPIRED", "Sessão expirada");
  }
  const user = await resolveAuthUser(claims);
  if (user.mustChangePassword && !req.routeOptions.config?.allowPendingPasswordChange) {
    throw new AppError(403, "PASSWORD_CHANGE_REQUIRED", "Altere sua senha para continuar");
  }
  req.user = user;
}

export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden();
  };
}

export function currentUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

/** Cookie-authenticated endpoints must come from our own origin (CSRF defense in depth on top of SameSite=Strict). */
export function assertSameOrigin(req: FastifyRequest) {
  if (req.headers["x-cv-client"] !== "web") throw forbidden("Requisição de origem não permitida");
  const origin = req.headers.origin;
  if (!origin) return;
  const host = (req.headers["x-forwarded-host"] as string | undefined) ?? req.headers.host;
  try {
    if (new URL(origin).host !== host) throw new Error();
  } catch {
    throw forbidden("Requisição de origem não permitida");
  }
}

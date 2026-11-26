import type { FastifyInstance } from "fastify";
import { and, desc, eq, like, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { auditLogs, userCameraPermissions, userGroupPermissions, users } from "../../db/schema.js";
import { randomToken } from "../../lib/crypto.js";
import { badRequest, conflict, isUniqueViolation, notFound, parse } from "../../lib/errors.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { hashPassword, passwordPolicyError } from "../auth/password.js";
import { invalidateUserCache, revokeAllForUser, toPublicUser } from "../auth/service.js";
import { createEvent } from "../events/service.js";
import { audit } from "../system/audit.js";

const role = z.enum(["admin", "operator", "viewer"]);
const idParam = z.object({ id: z.uuid("ID inválido") });

const createBody = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,64}$/, "Use de 3 a 64 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado"),
  name: z.string().trim().min(1, "Informe o nome").max(120),
  email: z.email("E-mail inválido").max(254).optional().or(z.literal("").transform(() => undefined)),
  role,
  password: z.string().max(128).optional(),
  isActive: z.boolean().default(true),
});

const updateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.email("E-mail inválido").max(254).nullable().optional().or(z.literal("").transform(() => null)),
  role: role.optional(),
  isActive: z.boolean().optional(),
});

const grant = z.object({
  canView: z.boolean().default(true),
  canPlayback: z.boolean().default(false),
  canPtz: z.boolean().default(false),
  canRecord: z.boolean().default(false),
});

const permissionsBody = z.object({
  cameras: z.array(grant.extend({ cameraId: z.uuid() })).max(1000),
  groups: z.array(grant.extend({ groupId: z.uuid() })).max(200),
});

async function assertNotLastAdmin(userId: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.isActive, true), ne(users.id, userId)));
  if ((row?.count ?? 0) === 0) throw badRequest("Não é possível remover ou rebaixar o último administrador ativo");
}

export async function userRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireRole("admin"));

  app.get("/", { schema: { tags: ["Usuários"], summary: "Listar usuários" } }, async () => {
    const rows = await db.select().from(users).orderBy(users.username);
    return rows.map((u) => ({ ...toPublicUser(u), isActive: u.isActive, lockedUntil: u.lockedUntil, createdAt: u.createdAt }));
  });

  app.post("/", { schema: { tags: ["Usuários"], summary: "Criar usuário" } }, async (req, reply) => {
    const body = parse(createBody, req.body);
    const generated = !body.password;
    const password = body.password ?? `Cv${randomToken(9)}9`;
    const policy = passwordPolicyError(password, body.username);
    if (policy) throw badRequest(policy);
    try {
      const [user] = await db
        .insert(users)
        .values({
          username: body.username,
          name: body.name,
          email: body.email,
          role: body.role,
          isActive: body.isActive,
          passwordHash: await hashPassword(password),
          mustChangePassword: true,
        })
        .returning();
      await audit(req, { action: "user.create", targetType: "user", targetId: user!.id, details: { username: body.username, role: body.role } });
      reply.code(201);
      return { user: toPublicUser(user!), temporaryPassword: generated ? password : undefined };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Já existe um usuário com este nome");
      throw err;
    }
  });

  app.patch("/:id", { schema: { tags: ["Usuários"], summary: "Editar usuário" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(updateBody, req.body);
    const me = currentUser(req);
    if (id === me.id && (body.role && body.role !== "admin" || body.isActive === false)) {
      throw badRequest("Você não pode rebaixar ou desativar a própria conta");
    }
    if (body.role && body.role !== "admin" || body.isActive === false) await assertNotLastAdmin(id);
    const [user] = await db.update(users).set(body).where(eq(users.id, id)).returning();
    if (!user) throw notFound("Usuário não encontrado");
    if (body.isActive === false) await revokeAllForUser(id);
    invalidateUserCache(id);
    await audit(req, { action: "user.update", targetType: "user", targetId: id, details: body });
    if (body.role) await createEvent({ type: "config_changed", message: `Papel de "${user.username}" alterado para ${body.role} por ${me.username}`, notify: false });
    return toPublicUser(user);
  });

  app.post("/:id/reset-password", { schema: { tags: ["Usuários"], summary: "Redefinir senha (gera senha temporária)" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const password = `Cv${randomToken(9)}9`;
    const [user] = await db
      .update(users)
      .set({ passwordHash: await hashPassword(password), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null })
      .where(eq(users.id, id))
      .returning();
    if (!user) throw notFound("Usuário não encontrado");
    await revokeAllForUser(id);
    invalidateUserCache(id);
    await audit(req, { action: "user.reset_password", targetType: "user", targetId: id });
    return { temporaryPassword: password };
  });

  app.post("/:id/unlock", { schema: { tags: ["Usuários"], summary: "Desbloquear conta" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [user] = await db.update(users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, id)).returning();
    if (!user) throw notFound("Usuário não encontrado");
    await audit(req, { action: "user.unlock", targetType: "user", targetId: id });
    return { ok: true };
  });

  app.post("/:id/disable-totp", { schema: { tags: ["Usuários"], summary: "Desativar 2FA de um usuário (perda do celular)" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [user] = await db.update(users).set({ totpEnabled: false, totpSecretEnc: null }).where(eq(users.id, id)).returning();
    if (!user) throw notFound("Usuário não encontrado");
    invalidateUserCache(id);
    await audit(req, { action: "user.disable_totp", targetType: "user", targetId: id });
    return { ok: true };
  });

  app.delete("/:id", { schema: { tags: ["Usuários"], summary: "Excluir usuário" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    if (id === currentUser(req).id) throw badRequest("Você não pode excluir a própria conta");
    await assertNotLastAdmin(id);
    const [user] = await db.delete(users).where(eq(users.id, id)).returning();
    if (!user) throw notFound("Usuário não encontrado");
    invalidateUserCache(id);
    await audit(req, { action: "user.delete", targetType: "user", targetId: id, details: { username: user.username } });
    return { ok: true };
  });

  app.get("/:id/permissions", { schema: { tags: ["Usuários"], summary: "Permissões por câmera e grupo" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [cams, groups] = await Promise.all([
      db.select().from(userCameraPermissions).where(eq(userCameraPermissions.userId, id)),
      db.select().from(userGroupPermissions).where(eq(userGroupPermissions.userId, id)),
    ]);
    return { cameras: cams, groups };
  });

  app.put("/:id/permissions", { schema: { tags: ["Usuários"], summary: "Substituir permissões por câmera e grupo" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(permissionsBody, req.body);
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id));
    if (!user) throw notFound("Usuário não encontrado");
    await db.transaction(async (tx) => {
      await tx.delete(userCameraPermissions).where(eq(userCameraPermissions.userId, id));
      await tx.delete(userGroupPermissions).where(eq(userGroupPermissions.userId, id));
      if (body.cameras.length) await tx.insert(userCameraPermissions).values(body.cameras.map((c) => ({ ...c, userId: id })));
      if (body.groups.length) await tx.insert(userGroupPermissions).values(body.groups.map((g) => ({ ...g, userId: id })));
    });
    await audit(req, { action: "user.permissions", targetType: "user", targetId: id, details: { cameras: body.cameras.length, groups: body.groups.length } });
    return { ok: true };
  });

  app.get("/:id/access-log", { schema: { tags: ["Usuários"], summary: "Histórico de acessos do usuário" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    return db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.userId, id), like(auditLogs.action, "auth.%")))
      .orderBy(desc(auditLogs.createdAt))
      .limit(200);
  });
}

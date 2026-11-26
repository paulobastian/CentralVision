// Emergency access recovery: `docker compose exec api node dist/db/reset-admin.js [username]`
// Sets a random temporary password (change required at next login), unlocks the account,
// disables 2FA and revokes its sessions. Requires shell access to the server.
process.env.SERVICE_NAME ??= "reset-admin";

const { eq } = await import("drizzle-orm");
const { randomToken } = await import("../lib/crypto.js");
const { hashPassword } = await import("../modules/auth/password.js");
const { db, pool } = await import("./client.js");
const { auditLogs, sessions, users } = await import("./schema.js");

const username = (process.argv[2] ?? "admin").trim().toLowerCase();

try {
  const [user] = await db.select().from(users).where(eq(users.username, username));
  if (!user) {
    console.error(`Usuário "${username}" não encontrado.`);
    process.exitCode = 1;
  } else {
    const password = `Cv${randomToken(12)}7`;
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(password), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, totpEnabled: false, totpSecretEnc: null, isActive: true, role: user.role })
      .where(eq(users.id, user.id));
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await db.insert(auditLogs).values({ action: "user.reset_password_cli", targetType: "user", targetId: user.id, username: "cli", details: { username } });
    console.log(`Senha temporária de "${username}": ${password}`);
    console.log("Troca obrigatória no próximo login. 2FA desativado e sessões encerradas.");
  }
} finally {
  await pool.end();
}

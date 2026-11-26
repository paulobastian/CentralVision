import { readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { notInArray } from "drizzle-orm";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import * as s from "../../db/schema.js";
import { decryptWithPassphrase, encryptWithPassphrase } from "../../lib/crypto.js";
import { AppError, badRequest } from "../../lib/errors.js";
import { secretBox } from "../../lib/secrets.js";

export const BACKUP_FORMAT = 1;
export const BACKUPS_PATH = process.env.BACKUPS_PATH ?? "/backups";

type Row = Record<string, unknown>;

/** Collects the whole configuration. Secrets are decrypted here because the file is encrypted with a passphrase. */
export async function collectConfiguration(options: { includeSecrets: boolean }) {
  const [settings, groups, cameras, policies, motion, users, camPerms, groupPerms, channels, presets, patrols] = await Promise.all([
    db.select().from(s.settings),
    db.select().from(s.cameraGroups),
    db.select().from(s.cameras),
    db.select().from(s.recordingPolicies),
    db.select().from(s.motionSettings),
    db.select().from(s.users),
    db.select().from(s.userCameraPermissions),
    db.select().from(s.userGroupPermissions),
    db.select().from(s.notificationChannels),
    db.select().from(s.ptzPresets),
    db.select().from(s.ptzPatrols),
  ]);

  const secret = <T>(value: T) => (options.includeSecrets ? value : undefined);
  return {
    format: BACKUP_FORMAT,
    app: "central-vision",
    version: env.APP_VERSION,
    createdAt: new Date().toISOString(),
    includesSecrets: options.includeSecrets,
    data: {
      settings: settings.map(({ updatedBy: _u, ...r }) => r),
      cameraGroups: groups,
      cameras: cameras.map(({ passwordEnc, status: _st, statusDetail: _sd, lastSeenAt: _ls, ...c }) => ({ ...c, password: secret(passwordEnc ? secretBox.decrypt(passwordEnc) : null) })),
      recordingPolicies: policies,
      motionSettings: motion,
      users: users.map(({ passwordHash, totpSecretEnc, failedLoginCount: _f, lockedUntil: _l, ...u }) => ({
        ...u,
        passwordHash: secret(passwordHash),
        totpSecret: secret(totpSecretEnc ? secretBox.decrypt(totpSecretEnc) : null),
      })),
      userCameraPermissions: camPerms,
      userGroupPermissions: groupPerms,
      notificationChannels: channels.map(({ configEnc, ...c }) => ({ ...c, config: secret(JSON.parse(secretBox.decrypt(configEnc)) as Row) })),
      ptzPresets: presets,
      ptzPatrols: patrols,
    },
  };
}

export type ConfigurationSnapshot = Awaited<ReturnType<typeof collectConfiguration>>;

export async function createEncryptedBackup(passphrase: string) {
  if (passphrase.length < 10) throw badRequest("A senha do backup deve ter pelo menos 10 caracteres");
  const snapshot = await collectConfiguration({ includeSecrets: true });
  return encryptWithPassphrase(Buffer.from(JSON.stringify(snapshot)), passphrase);
}

const revive = <T extends Row>(row: T): T => {
  const out: Row = { ...row };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === "string" && /(At|Until)$/.test(k) && /^\d{4}-\d{2}-\d{2}T/.test(v)) out[k] = new Date(v);
  }
  return out as T;
};

const snapshotSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  app: z.literal("central-vision"),
  includesSecrets: z.literal(true, { error: "Este arquivo não contém senhas; use um backup completo para restaurar" }),
  data: z.object({
    settings: z.array(z.record(z.string(), z.unknown())),
    cameraGroups: z.array(z.record(z.string(), z.unknown())),
    cameras: z.array(z.record(z.string(), z.unknown())),
    recordingPolicies: z.array(z.record(z.string(), z.unknown())),
    motionSettings: z.array(z.record(z.string(), z.unknown())),
    users: z.array(z.record(z.string(), z.unknown())).min(1),
    userCameraPermissions: z.array(z.record(z.string(), z.unknown())),
    userGroupPermissions: z.array(z.record(z.string(), z.unknown())),
    notificationChannels: z.array(z.record(z.string(), z.unknown())),
    ptzPresets: z.array(z.record(z.string(), z.unknown())),
    ptzPatrols: z.array(z.record(z.string(), z.unknown())),
  }),
});

/**
 * Restores configuration in one transaction. Rows are upserted by id so camera ids (and therefore the
 * recording index and files) survive; rows absent from the backup are removed.
 */
export async function restoreEncryptedBackup(blob: Buffer, passphrase: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decryptWithPassphrase(blob, passphrase).toString("utf8"));
  } catch (err) {
    throw new AppError(400, "BACKUP_INVALID", (err as Error).message.includes("Senha") || (err as Error).message.includes("inválido") ? (err as Error).message : "Arquivo de backup corrompido");
  }
  const result = snapshotSchema.safeParse(parsed);
  if (!result.success) throw badRequest(`Backup incompatível: ${result.error.issues[0]?.message ?? "formato inválido"}`);
  const d = result.data.data;
  if (!d.users.some((u) => u.role === "admin" && u.isActive !== false)) throw badRequest("O backup não contém nenhum administrador ativo");

  const counts: Record<string, number> = {};
  await db.transaction(async (tx) => {
    const ids = (rows: Row[]) => rows.map((r) => String(r.id));

    // Children first, parents last for deletions of rows not present in the backup.
    await tx.delete(s.userCameraPermissions);
    await tx.delete(s.userGroupPermissions);
    await tx.delete(s.ptzPatrols);
    await tx.delete(s.notificationChannels);

    // Remove rows absent from the backup before upserting, so unique names (users, groups) never collide.
    if (d.cameras.length) await tx.delete(s.cameras).where(notInArray(s.cameras.id, ids(d.cameras)));
    else await tx.delete(s.cameras);
    if (d.cameraGroups.length) await tx.delete(s.cameraGroups).where(notInArray(s.cameraGroups.id, ids(d.cameraGroups)));
    else await tx.delete(s.cameraGroups);
    await tx.delete(s.users).where(notInArray(s.users.id, ids(d.users)));
    await tx.delete(s.sessions);

    for (const g of d.cameraGroups) {
      const row = revive(g) as typeof s.cameraGroups.$inferInsert;
      await tx.insert(s.cameraGroups).values(row).onConflictDoUpdate({ target: s.cameraGroups.id, set: row });
    }
    for (const c of d.cameras) {
      const { password, ...rest } = revive(c) as Row & { password?: string | null };
      const row = { ...rest, passwordEnc: password ? secretBox.encrypt(password) : null, status: "unknown" } as typeof s.cameras.$inferInsert;
      await tx.insert(s.cameras).values(row).onConflictDoUpdate({ target: s.cameras.id, set: row });
    }

    for (const p of d.recordingPolicies) {
      const row = revive(p) as typeof s.recordingPolicies.$inferInsert;
      await tx.insert(s.recordingPolicies).values(row).onConflictDoUpdate({ target: s.recordingPolicies.cameraId, set: row });
    }
    for (const m of d.motionSettings) {
      const row = revive(m) as typeof s.motionSettings.$inferInsert;
      await tx.insert(s.motionSettings).values(row).onConflictDoUpdate({ target: s.motionSettings.cameraId, set: row });
    }
    for (const u of d.users) {
      const { totpSecret, ...rest } = revive(u) as Row & { totpSecret?: string | null };
      const row = { ...rest, totpSecretEnc: totpSecret ? secretBox.encrypt(totpSecret) : null, failedLoginCount: 0, lockedUntil: null } as typeof s.users.$inferInsert;
      if (!row.passwordHash) throw badRequest(`Usuário ${String(u.username)} sem senha no backup`);
      await tx.insert(s.users).values(row).onConflictDoUpdate({ target: s.users.id, set: row });
    }
    if (d.userCameraPermissions.length) await tx.insert(s.userCameraPermissions).values(d.userCameraPermissions as (typeof s.userCameraPermissions.$inferInsert)[]);
    if (d.userGroupPermissions.length) await tx.insert(s.userGroupPermissions).values(d.userGroupPermissions as (typeof s.userGroupPermissions.$inferInsert)[]);
    for (const ch of d.notificationChannels) {
      const { config, ...rest } = revive(ch) as Row & { config: Row };
      await tx.insert(s.notificationChannels).values({ ...rest, configEnc: secretBox.encrypt(JSON.stringify(config)) } as typeof s.notificationChannels.$inferInsert);
    }
    await tx.delete(s.ptzPresets);
    if (d.ptzPresets.length) await tx.insert(s.ptzPresets).values(d.ptzPresets.map(revive) as (typeof s.ptzPresets.$inferInsert)[]);
    if (d.ptzPatrols.length) await tx.insert(s.ptzPatrols).values(d.ptzPatrols.map(revive) as (typeof s.ptzPatrols.$inferInsert)[]);

    for (const st of d.settings) {
      const row = revive(st) as typeof s.settings.$inferInsert;
      await tx.insert(s.settings).values(row).onConflictDoUpdate({ target: s.settings.key, set: row });
    }
    Object.entries(d).forEach(([k, v]) => (counts[k] = v.length));
  });
  return { restored: counts, createdAt: (parsed as { createdAt?: string }).createdAt ?? null };
}

export async function listServerBackups() {
  const files = await readdir(BACKUPS_PATH).catch(() => [] as string[]);
  const out = [];
  for (const name of files.filter((f) => f.endsWith(".cvbackup")).sort().reverse()) {
    const st = await stat(path.join(BACKUPS_PATH, name)).catch(() => null);
    if (st) out.push({ name, sizeBytes: st.size, createdAt: st.mtime });
  }
  return out;
}

export function backupFileName(prefix = "central-vision") {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.cvbackup`;
}

export function safeBackupPath(name: string) {
  if (!/^[\w.-]+\.cvbackup$/.test(name)) throw badRequest("Nome de arquivo de backup inválido");
  return path.join(BACKUPS_PATH, name);
}

/** Automatic backups use BACKUP_PASSPHRASE, or ENCRYPTION_KEY when unset (keep the .env safe to restore them). */
export const automaticBackupPassphrase = () => process.env.BACKUP_PASSPHRASE || env.ENCRYPTION_KEY;

export async function writeAutomaticBackup(keep = 14) {
  const blob = await createEncryptedBackup(automaticBackupPassphrase());
  const name = backupFileName("auto");
  await writeFile(path.join(BACKUPS_PATH, name), blob, { mode: 0o600 });
  const autos = (await listServerBackups()).filter((b) => b.name.startsWith("auto-"));
  for (const old of autos.slice(keep)) await rm(path.join(BACKUPS_PATH, old.name), { force: true });
  return name;
}


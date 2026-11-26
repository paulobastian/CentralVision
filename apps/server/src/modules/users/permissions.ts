import { eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import { cameras, userCameraPermissions, userGroupPermissions } from "../../db/schema.js";
import { forbidden } from "../../lib/errors.js";

export type Role = "admin" | "operator" | "viewer";
export type AuthUser = { id: string; username: string; name: string; role: Role; mustChangePassword: boolean; familyId: string };
export type Perms = { view: boolean; playback: boolean; ptz: boolean; record: boolean };
export type PermKey = keyof Perms;

const ALL: Perms = { view: true, playback: true, ptz: true, record: true };

type Grant = { canView: boolean; canPlayback: boolean; canPtz: boolean; canRecord: boolean };

/** Merges camera- and group-level grants, then caps them by role (viewers never control PTZ or recording). */
export function mergePermissions(role: Role, grants: Grant[]): Perms {
  if (role === "admin") return { ...ALL };
  const merged = grants.reduce<Perms>(
    (acc, g) => ({
      view: acc.view || g.canView || g.canPlayback || g.canPtz || g.canRecord,
      playback: acc.playback || g.canPlayback,
      ptz: acc.ptz || g.canPtz,
      record: acc.record || g.canRecord,
    }),
    { view: false, playback: false, ptz: false, record: false },
  );
  if (role === "viewer") {
    merged.ptz = false;
    merged.record = false;
  }
  return merged;
}

/** Returns permissions per accessible camera; admins get every camera. */
export async function getCameraAccess(user: Pick<AuthUser, "id" | "role">): Promise<Map<string, Perms>> {
  if (user.role === "admin") {
    const rows = await db.select({ id: cameras.id }).from(cameras);
    return new Map(rows.map((r) => [r.id, { ...ALL }]));
  }
  const [camGrants, groupGrants] = await Promise.all([
    db.select().from(userCameraPermissions).where(eq(userCameraPermissions.userId, user.id)),
    db.select().from(userGroupPermissions).where(eq(userGroupPermissions.userId, user.id)),
  ]);
  const grantsByCamera = new Map<string, Grant[]>();
  for (const g of camGrants) grantsByCamera.set(g.cameraId, [...(grantsByCamera.get(g.cameraId) ?? []), g]);
  if (groupGrants.length > 0) {
    const groupIds = groupGrants.map((g) => g.groupId);
    const inGroups = await db.select({ id: cameras.id, groupId: cameras.groupId }).from(cameras).where(inArray(cameras.groupId, groupIds));
    for (const cam of inGroups) {
      const grants = groupGrants.filter((g) => g.groupId === cam.groupId);
      grantsByCamera.set(cam.id, [...(grantsByCamera.get(cam.id) ?? []), ...grants]);
    }
  }
  const result = new Map<string, Perms>();
  for (const [cameraId, grants] of grantsByCamera) {
    const perms = mergePermissions(user.role, grants);
    if (perms.view) result.set(cameraId, perms);
  }
  return result;
}

export async function getCameraPermissions(user: Pick<AuthUser, "id" | "role">, cameraId: string): Promise<Perms | undefined> {
  if (user.role === "admin") return { ...ALL };
  return (await getCameraAccess(user)).get(cameraId);
}

export async function assertCameraPermission(user: Pick<AuthUser, "id" | "role">, cameraId: string, perm: PermKey): Promise<Perms> {
  const perms = await getCameraPermissions(user, cameraId);
  if (!perms?.[perm]) {
    const labels: Record<PermKey, string> = {
      view: "visualizar esta câmera",
      playback: "acessar gravações desta câmera",
      ptz: "controlar PTZ desta câmera",
      record: "controlar a gravação desta câmera",
    };
    throw forbidden(`Você não tem permissão para ${labels[perm]}`);
  }
  return perms;
}

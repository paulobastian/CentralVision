export type Role = "admin" | "operator" | "viewer";

export type User = {
  id: string;
  username: string;
  name: string;
  email: string | null;
  role: Role;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  isActive?: boolean;
  lockedUntil?: string | null;
  createdAt?: string;
};

export type CameraStatus = "unknown" | "online" | "offline" | "error" | "disabled";

export type Perms = { view: boolean; playback: boolean; ptz: boolean; record: boolean };

export type Camera = {
  id: string;
  name: string;
  location: string | null;
  groupId: string | null;
  vendor: string;
  model: string | null;
  resolution: string | null;
  codec: string | null;
  transcode: boolean;
  hasAudio: boolean;
  hasPtz: boolean;
  enabled: boolean;
  status: CameraStatus;
  statusDetail: string | null;
  lastSeenAt: string | null;
  sortOrder: number;
  hasSubStream: boolean;
  permissions: Perms;
  recording?: { mode: string; manualUntil: string | null; active: boolean };
  motionActive?: boolean;
  // Admin-only fields
  protocol?: "rtsp" | "onvif";
  host?: string;
  macAddress?: string | null;
  httpPort?: number;
  rtspPort?: number;
  rtspTransport?: "tcp" | "udp" | "auto";
  customRecorder?: boolean;
  onvifPort?: number | null;
  username?: string | null;
  hasPassword?: boolean;
  streamUrlMain?: string | null;
  streamUrlSub?: string | null;
  audioUrl?: string | null;
};

export type CameraGroup = { id: string; name: string; description: string | null; color: string; sortOrder: number };

export type Driver = {
  id: string;
  label: string;
  defaults: { httpPort: number; rtspPort: number; onvifPort?: number; username?: string };
  capabilities: { onvif: boolean; ptz: boolean; audio: boolean; motionEvents: boolean; multiProfile: boolean };
  notes: string;
};

export type EventItem = {
  id: number;
  cameraId: string | null;
  cameraName: string | null;
  type: string;
  severity: "info" | "warning" | "critical";
  message: string;
  data: Record<string, unknown> | null;
  startedAt: string;
  endedAt: string | null;
  acknowledgedAt: string | null;
  protected: boolean;
};

export type StreamToken = {
  token: string;
  expiresIn: number;
  paths: { main: string; sub: string };
  whep: { main: string; sub: string };
  hls: { main: string; sub: string };
};

export type Health = {
  status: "ok" | "degraded" | "down";
  version: string;
  checks: Record<string, { ok: boolean; latencyMs?: number; error?: string }>;
};

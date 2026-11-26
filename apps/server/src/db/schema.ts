import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () =>
  ts("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const userRole = pgEnum("user_role", ["admin", "operator", "viewer"]);
export const cameraStatus = pgEnum("camera_status", ["unknown", "online", "offline", "error", "disabled"]);
export const cameraProtocol = pgEnum("camera_protocol", ["rtsp", "onvif"]);
export const rtspTransport = pgEnum("rtsp_transport", ["tcp", "udp", "auto"]);
export const recordingMode = pgEnum("recording_mode", ["off", "continuous", "motion", "scheduled"]);
export const motionSource = pgEnum("motion_source", ["server", "onvif"]);
export const eventSeverity = pgEnum("event_severity", ["info", "warning", "critical"]);
export const channelType = pgEnum("channel_type", ["email", "telegram", "webhook", "panel"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: varchar("username", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  email: varchar("email", { length: 254 }),
  passwordHash: text("password_hash").notNull(),
  role: userRole("role").notNull().default("viewer"),
  isActive: boolean("is_active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  failedLoginCount: integer("failed_login_count").notNull().default(0),
  lockedUntil: ts("locked_until"),
  totpSecretEnc: text("totp_secret_enc"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  lastLoginAt: ts("last_login_at"),
  passwordChangedAt: ts("password_changed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    familyId: uuid("family_id").notNull(),
    ip: varchar("ip", { length: 64 }),
    userAgent: varchar("user_agent", { length: 512 }),
    createdAt: createdAt(),
    familyCreatedAt: ts("family_created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [uniqueIndex("sessions_token_hash_idx").on(t.tokenHash), index("sessions_user_idx").on(t.userId)],
);

export const cameraGroups = pgTable("camera_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 80 }).notNull().unique(),
  description: varchar("description", { length: 255 }),
  color: varchar("color", { length: 16 }).notNull().default("#3b82f6"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const cameras = pgTable(
  "cameras",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 80 }).notNull(),
    location: varchar("location", { length: 120 }),
    groupId: uuid("group_id").references(() => cameraGroups.id, { onDelete: "set null" }),
    vendor: varchar("vendor", { length: 40 }).notNull().default("generic-rtsp"),
    model: varchar("model", { length: 80 }),
    protocol: cameraProtocol("protocol").notNull().default("rtsp"),
    host: varchar("host", { length: 253 }).notNull(),
    /** Informational only — not used for automatic IP rediscovery, since Android blocks ARP/neighbour access for unprivileged apps. */
    macAddress: varchar("mac_address", { length: 17 }),
    httpPort: integer("http_port").notNull().default(80),
    rtspPort: integer("rtsp_port").notNull().default(554),
    rtspTransport: rtspTransport("rtsp_transport").notNull().default("tcp"),
    /** Workaround for cameras whose recordings MediaMTX writes with undecodable video (seen with some UDP sources):
     *  records via a dedicated ffmpeg process reading the known-good live relay instead of MediaMTX's native recorder. */
    customRecorder: boolean("custom_recorder").notNull().default(false),
    onvifPort: integer("onvif_port"),
    username: varchar("username", { length: 64 }),
    passwordEnc: text("password_enc"),
    streamUrlMain: varchar("stream_url_main", { length: 1024 }),
    streamUrlSub: varchar("stream_url_sub", { length: 1024 }),
    audioUrl: varchar("audio_url", { length: 1024 }),
    resolution: varchar("resolution", { length: 20 }),
    codec: varchar("codec", { length: 20 }),
    transcode: boolean("transcode").notNull().default(false),
    hasAudio: boolean("has_audio").notNull().default(false),
    hasPtz: boolean("has_ptz").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    status: cameraStatus("status").notNull().default("unknown"),
    statusDetail: varchar("status_detail", { length: 255 }),
    lastSeenAt: ts("last_seen_at"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("cameras_group_idx").on(t.groupId)],
);

export const userCameraPermissions = pgTable(
  "user_camera_permissions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cameraId: uuid("camera_id")
      .notNull()
      .references(() => cameras.id, { onDelete: "cascade" }),
    canView: boolean("can_view").notNull().default(true),
    canPlayback: boolean("can_playback").notNull().default(false),
    canPtz: boolean("can_ptz").notNull().default(false),
    canRecord: boolean("can_record").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.cameraId] })],
);

export const userGroupPermissions = pgTable(
  "user_group_permissions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => cameraGroups.id, { onDelete: "cascade" }),
    canView: boolean("can_view").notNull().default(true),
    canPlayback: boolean("can_playback").notNull().default(false),
    canPtz: boolean("can_ptz").notNull().default(false),
    canRecord: boolean("can_record").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.groupId] })],
);

export type WeeklySchedule = Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", { start: string; end: string }[]>;

export const recordingPolicies = pgTable("recording_policies", {
  cameraId: uuid("camera_id")
    .primaryKey()
    .references(() => cameras.id, { onDelete: "cascade" }),
  mode: recordingMode("mode").notNull().default("off"),
  schedule: jsonb("schedule").$type<WeeklySchedule>(),
  retentionDays: integer("retention_days").notNull().default(7),
  preSeconds: integer("pre_seconds").notNull().default(10),
  postSeconds: integer("post_seconds").notNull().default(30),
  manualUntil: ts("manual_until"),
  updatedAt: updatedAt(),
});

export const recordingSegments = pgTable(
  "recording_segments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    cameraId: uuid("camera_id")
      .notNull()
      .references(() => cameras.id, { onDelete: "cascade" }),
    filePath: varchar("file_path", { length: 1024 }).notNull(),
    startAt: ts("start_at").notNull(),
    endAt: ts("end_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    hasMotion: boolean("has_motion").notNull().default(false),
    protected: boolean("protected").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("recording_segments_file_idx").on(t.filePath),
    index("recording_segments_camera_start_idx").on(t.cameraId, t.startAt),
    index("recording_segments_start_idx").on(t.startAt),
  ],
);

export type MotionZone = { id: string; kind: "include" | "exclude"; points: [number, number][] };

export const motionSettings = pgTable("motion_settings", {
  cameraId: uuid("camera_id")
    .primaryKey()
    .references(() => cameras.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  source: motionSource("source").notNull().default("server"),
  sensitivity: integer("sensitivity").notNull().default(50),
  minAreaPercent: real("min_area_percent").notNull().default(1.5),
  cooldownSeconds: integer("cooldown_seconds").notNull().default(10),
  zones: jsonb("zones").$type<MotionZone[]>().notNull().default(sql`'[]'::jsonb`),
  notify: boolean("notify").notNull().default(true),
  updatedAt: updatedAt(),
});

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    cameraId: uuid("camera_id").references(() => cameras.id, { onDelete: "set null" }),
    type: varchar("type", { length: 40 }).notNull(),
    severity: eventSeverity("severity").notNull().default("info"),
    message: varchar("message", { length: 500 }).notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    startedAt: ts("started_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
    acknowledgedAt: ts("acknowledged_at"),
    protected: boolean("protected").notNull().default(false),
  },
  (t) => [
    index("events_started_idx").on(t.startedAt),
    index("events_camera_started_idx").on(t.cameraId, t.startedAt),
    index("events_type_idx").on(t.type),
  ],
);

export const notificationChannels = pgTable("notification_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: channelType("type").notNull(),
  name: varchar("name", { length: 80 }).notNull(),
  configEnc: text("config_enc").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  eventTypes: text("event_types").array().notNull().default(sql`'{}'::text[]`),
  minSeverity: eventSeverity("min_severity").notNull().default("info"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => notificationChannels.id, { onDelete: "cascade" }),
    eventId: bigint("event_id", { mode: "number" }).references(() => events.id, { onDelete: "cascade" }),
    status: varchar("status", { length: 16 }).notNull(),
    error: varchar("error", { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [index("notification_deliveries_created_idx").on(t.createdAt)],
);

export const ptzPresets = pgTable(
  "ptz_presets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cameraId: uuid("camera_id")
      .notNull()
      .references(() => cameras.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    token: varchar("token", { length: 64 }),
    position: jsonb("position").$type<{ x: number; y: number; zoom: number }>(),
    createdAt: createdAt(),
  },
  (t) => [index("ptz_presets_camera_idx").on(t.cameraId)],
);

export const ptzPatrols = pgTable("ptz_patrols", {
  id: uuid("id").primaryKey().defaultRandom(),
  cameraId: uuid("camera_id")
    .notNull()
    .references(() => cameras.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 60 }).notNull(),
  presetIds: uuid("preset_ids").array().notNull(),
  dwellSeconds: integer("dwell_seconds").notNull().default(10),
  enabled: boolean("enabled").notNull().default(false),
  createdAt: createdAt(),
});

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    username: varchar("username", { length: 64 }),
    action: varchar("action", { length: 60 }).notNull(),
    targetType: varchar("target_type", { length: 40 }),
    targetId: varchar("target_id", { length: 64 }),
    ip: varchar("ip", { length: 64 }),
    userAgent: varchar("user_agent", { length: 512 }),
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("audit_logs_created_idx").on(t.createdAt), index("audit_logs_user_idx").on(t.userId)],
);

export const settings = pgTable("settings", {
  key: varchar("key", { length: 80 }).primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

export type User = typeof users.$inferSelect;
export type Camera = typeof cameras.$inferSelect;
export type CameraGroup = typeof cameraGroups.$inferSelect;
export type RecordingPolicy = typeof recordingPolicies.$inferSelect;
export type MotionSettings = typeof motionSettings.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type NotificationChannel = typeof notificationChannels.$inferSelect;

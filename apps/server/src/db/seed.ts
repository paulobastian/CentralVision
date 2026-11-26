process.env.SERVICE_NAME ??= "seed";

const { eq } = await import("drizzle-orm");
const { logger } = await import("../lib/logger.js");
const { randomToken } = await import("../lib/crypto.js");
const { secretBox } = await import("../lib/secrets.js");
const { hashPassword } = await import("../modules/auth/password.js");
const { runMigrations } = await import("./migrate.js");
const { ensureInitialAdmin } = await import("./bootstrap.js");
const { db, pool } = await import("./client.js");
const { redis } = await import("../lib/redis.js");
const schema = await import("./schema.js");

const host = process.env.DEMO_CAMERA_HOST ?? "camsim";
const demoCameraPassword = "Demo2024cam";

async function seed() {
  await runMigrations();
  await ensureInitialAdmin();

  const [already] = await db.select().from(schema.settings).where(eq(schema.settings.key, "demo.seeded"));
  if (already) {
    logger.info("Dados de demonstração já existem; nada a fazer");
    return;
  }

  const groups = await db
    .insert(schema.cameraGroups)
    .values([
      { name: "Entrada", description: "Portões e recepção", color: "#2563eb", sortOrder: 0 },
      { name: "Estacionamento", description: "Área externa", color: "#16a34a", sortOrder: 1 },
      { name: "Interno", description: "Corredores e depósito", color: "#d97706", sortOrder: 2 },
    ])
    .onConflictDoNothing()
    .returning();
  const groupId = (name: string) => groups.find((g) => g.name === name)?.id ?? null;
  const passwordEnc = secretBox.encrypt(demoCameraPassword);

  const cams = await db
    .insert(schema.cameras)
    .values([
      {
        name: "Portão Principal",
        location: "Entrada — fachada",
        groupId: groupId("Entrada"),
        vendor: "yoosee",
        model: "Simulador Yoosee",
        host,
        rtspPort: 554,
        onvifPort: 5000,
        username: "admin",
        passwordEnc,
        streamUrlMain: `rtsp://${host}:554/onvif1`,
        streamUrlSub: `rtsp://${host}:554/onvif2`,
        resolution: "1280x720",
        codec: "h264",
        hasAudio: true,
        sortOrder: 0,
      },
      {
        name: "Estacionamento",
        location: "Pátio — vagas de visitantes",
        groupId: groupId("Estacionamento"),
        vendor: "v360pro",
        model: "Simulador V360 Pro",
        host,
        rtspPort: 554,
        username: "admin",
        passwordEnc,
        streamUrlMain: `rtsp://${host}:554/live/ch00_0`,
        streamUrlSub: `rtsp://${host}:554/live/ch00_1`,
        resolution: "1280x720",
        codec: "h264",
        sortOrder: 1,
      },
      {
        name: "Corredor",
        location: "Bloco B — 1º andar",
        groupId: groupId("Interno"),
        vendor: "generic-rtsp",
        model: "Simulador RTSP",
        host,
        rtspPort: 554,
        username: "admin",
        passwordEnc,
        streamUrlMain: `rtsp://${host}:554/stream1`,
        streamUrlSub: `rtsp://${host}:554/stream2`,
        resolution: "1280x720",
        codec: "h264",
        sortOrder: 2,
      },
      {
        name: "Depósito (H.265)",
        location: "Bloco B — térreo",
        groupId: groupId("Interno"),
        vendor: "5gsee",
        model: "Simulador 5GSee H.265",
        host,
        rtspPort: 554,
        username: "admin",
        passwordEnc,
        streamUrlMain: `rtsp://${host}:554/stream0`,
        resolution: "1280x720",
        codec: "hevc",
        transcode: true,
        sortOrder: 3,
      },
      {
        name: "Câmera sem conexão",
        location: "Exemplo de câmera offline",
        groupId: groupId("Estacionamento"),
        vendor: "icam365",
        model: "Exemplo",
        host: "192.0.2.10",
        rtspPort: 554,
        username: "admin",
        passwordEnc,
        streamUrlMain: "rtsp://192.0.2.10:554/live/ch00_0",
        sortOrder: 4,
      },
    ])
    .returning();

  for (const cam of cams) {
    await db
      .insert(schema.recordingPolicies)
      .values({ cameraId: cam.id, mode: cam.name === "Estacionamento" ? "motion" : cam.name === "Portão Principal" ? "continuous" : "off", retentionDays: 3 })
      .onConflictDoNothing();
    await db
      .insert(schema.motionSettings)
      .values({ cameraId: cam.id, enabled: cam.name === "Estacionamento", sensitivity: 60, minAreaPercent: 1 })
      .onConflictDoNothing();
  }

  const demoPassword = process.env.DEMO_USER_PASSWORD || `Demo${randomToken(8)}1`;
  const [operator, viewer] = await db
    .insert(schema.users)
    .values([
      { username: "operador", name: "Operador de Demonstração", role: "operator", passwordHash: await hashPassword(demoPassword) },
      { username: "visitante", name: "Somente Leitura (Demonstração)", role: "viewer", passwordHash: await hashPassword(demoPassword) },
    ])
    .onConflictDoNothing()
    .returning();

  if (operator) {
    await db.insert(schema.userGroupPermissions).values(
      groups.map((g) => ({ userId: operator.id, groupId: g.id, canView: true, canPlayback: true, canPtz: true, canRecord: true })),
    );
  }
  const entrada = groupId("Entrada");
  if (viewer && entrada) {
    await db.insert(schema.userGroupPermissions).values({ userId: viewer.id, groupId: entrada, canView: true, canPlayback: false });
  }

  await db.insert(schema.settings).values({ key: "demo.seeded", value: { at: new Date().toISOString() } });
  logger.warn(`Dados de demonstração criados: ${cams.length} câmeras simuladas. Usuários "operador" e "visitante" com a senha: ${demoPassword}`);
}

seed()
  .catch((err) => {
    logger.fatal({ err }, "Falha ao criar dados de demonstração");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    redis.disconnect();
  });

// Teste de fumaça contra uma instalação em execução (não destrutivo).
// Uso: docker compose exec -T -e CV_ADMIN_USER=admin -e CV_ADMIN_PASSWORD='...' api node --input-type=module < scripts/smoke-test.mjs
const BASE = process.env.CV_BASE_URL ?? "http://127.0.0.1:3000";
const H = { "content-type": "application/json", "x-cv-client": "web" };
const results = [];
let token;

const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const call = async (method, path, body, auth = true) => {
  const res = await fetch(BASE + path, { method, headers: { ...H, ...(auth && token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const health = await call("GET", "/api/health", undefined, false);
check("saúde dos serviços", health.status === 200 && health.body.status === "ok", JSON.stringify(Object.fromEntries(Object.entries(health.body?.checks ?? {}).map(([k, v]) => [k, v.ok]))));

const bad = await call("POST", "/api/auth/login", { username: process.env.CV_ADMIN_USER ?? "admin", password: "senha-errada-teste" }, false);
check("login com senha errada é recusado", bad.status === 401);

const login = await call("POST", "/api/auth/login", { username: process.env.CV_ADMIN_USER ?? "admin", password: process.env.CV_ADMIN_PASSWORD }, false);
check("login do administrador", login.status === 200, login.body?.error?.message);
if (login.status !== 200) process.exit(1);
token = login.body.accessToken;

check("rota protegida sem token retorna 401", (await call("GET", "/api/cameras", undefined, false)).status === 401);

const cams = await call("GET", "/api/cameras");
check("lista de câmeras", cams.status === 200 && Array.isArray(cams.body), `${cams.body?.length ?? 0} câmeras, ${cams.body?.filter((c) => c.status === "online").length ?? 0} online`);

if (cams.body?.length) {
  const cam = cams.body[0];
  const st = await call("POST", `/api/cameras/${cam.id}/stream-token`, {});
  check("emissão de token de stream", st.status === 200 && Boolean(st.body?.token));
  const auth = (payload) => fetch(`${BASE}/internal/mediamtx/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }).then((r) => r.status);
  check("MediaMTX aceita token da câmera correta", (await auth({ action: "read", protocol: "webrtc", path: st.body.paths.main, query: `token=${st.body.token}` })) === 200);
  check("MediaMTX recusa leitura sem token", (await auth({ action: "read", protocol: "hls", path: st.body.paths.main, query: "" })) === 401);
  check("MediaMTX recusa publicação anônima", (await auth({ action: "publish", protocol: "rtsp", path: st.body.paths.main })) === 401);
  if (cams.body[1]) {
    check("token de uma câmera não abre outra", (await auth({ action: "read", protocol: "webrtc", path: `cam-${cams.body[1].id}`, query: `token=${st.body.token}` })) === 401);
  }
  const now = new Date();
  const rec = await call("GET", `/api/recordings?cameraId=${cam.id}&from=${new Date(now - 86400_000).toISOString()}&to=${now.toISOString()}&limit=1`);
  check("pesquisa de gravações", rec.status === 200, `${rec.body?.total ?? 0} segmentos em 24 h`);
}

check("eventos", (await call("GET", "/api/events?limit=5")).status === 200);
check("métricas do sistema", (await call("GET", "/api/system/metrics")).status === 200);
check("validação de entrada", (await call("POST", "/api/cameras", { name: "", host: "host inválido" })).status === 400);

// Lockout with a disposable account
const username = `smoke${Date.now().toString(36)}`;
const created = await call("POST", "/api/users", { username, name: "Teste de fumaça", role: "viewer" });
if (created.status === 201) {
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await call("POST", "/api/auth/login", { username, password: `errada-${i}` }, false)).status);
  // Either protection may trigger first: per-IP rate limit (429) or per-account lockout (423).
  const last = statuses.at(-1);
  check("força bruta bloqueada", last === 423 || last === 429, `respostas ${statuses.join(",")}`);
  const listed = (await call("GET", "/api/users")).body?.find((u) => u.username === username);
  if (statuses.filter((s) => s === 401).length >= 5) {
    check("conta bloqueada após 5 falhas", Boolean(listed?.lockedUntil && new Date(listed.lockedUntil) > new Date()));
  }
  await call("DELETE", `/api/users/${created.body.user.id}`);
} else {
  check("criação de usuário temporário", false, created.body?.error?.message);
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} verificações aprovadas`);
process.exit(failed ? 1 : 0);

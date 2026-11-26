import net from "node:net";

export type TcpProbeResult = { ok: true; latencyMs: number } | { ok: false; reason: "refused" | "timeout" | "unreachable" | "dns"; message: string };

export function tcpProbe(host: string, port: number, timeoutMs = 3000): Promise<TcpProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    const done = (result: TcpProbeResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done({ ok: true, latencyMs: Date.now() - started }));
    socket.once("timeout", () => done({ ok: false, reason: "timeout", message: `Sem resposta de ${host}:${port} em ${timeoutMs / 1000}s` }));
    socket.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED") return done({ ok: false, reason: "refused", message: `Porta ${port} fechada em ${host}` });
      if (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN") return done({ ok: false, reason: "dns", message: `Não foi possível resolver o nome ${host}` });
      done({ ok: false, reason: "unreachable", message: `Host ${host} inacessível (${err.code ?? err.message})` });
    });
  });
}

const hostnameRe = /^(?=.{1,253}$)(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.(?!-)[a-zA-Z0-9-]{1,63}(?<!-))*$/;

export function isValidHost(value: string): boolean {
  return net.isIP(value) !== 0 || hostnameRe.test(value);
}

/** Removes credentials from any URL-like string before it is logged or returned to clients. */
export function redactUrl(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1***:***@");
}

export function buildRtspUrl(opts: { host: string; port: number; path: string; username?: string | null; password?: string | null }): string {
  const path = opts.path.startsWith("/") ? opts.path : `/${opts.path}`;
  const host = net.isIPv6(opts.host) ? `[${opts.host}]` : opts.host;
  const auth = opts.username ? `${encodeURIComponent(opts.username)}:${encodeURIComponent(opts.password ?? "")}@` : "";
  return `rtsp://${auth}${host}:${opts.port}${path}`;
}

/** Injects credentials into a full rtsp:// URL (stored without credentials). */
export function withCredentials(url: string, username?: string | null, password?: string | null): string {
  const u = new URL(url);
  if (username) {
    u.username = encodeURIComponent(username);
    u.password = encodeURIComponent(password ?? "");
  }
  return u.toString();
}

export function stripCredentials(url: string): { url: string; username?: string; password?: string } {
  const u = new URL(url);
  const username = u.username ? decodeURIComponent(u.username) : undefined;
  const password = u.password ? decodeURIComponent(u.password) : undefined;
  u.username = "";
  u.password = "";
  return { url: u.toString(), username, password };
}

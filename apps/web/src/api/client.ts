export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

type Listener = () => void;

let accessToken: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let refreshInFlight: Promise<boolean> | null = null;
const sessionLostListeners = new Set<Listener>();

export const onSessionLost = (fn: Listener) => {
  sessionLostListeners.add(fn);
  return () => {
    sessionLostListeners.delete(fn);
  };
};

const SESSION_HINT = "cv.session";

/** Remembers that a refresh cookie probably exists, so a fresh visit to the login page does not trigger a pointless refresh call. */
export function hasSessionHint() {
  try {
    return localStorage.getItem(SESSION_HINT) === "1";
  } catch {
    return true;
  }
}

export function setAccessToken(token: string | null, expiresIn?: number) {
  accessToken = token;
  try {
    if (token) localStorage.setItem(SESSION_HINT, "1");
    else localStorage.removeItem(SESSION_HINT);
  } catch {
    /* storage unavailable */
  }
  if (refreshTimer) clearTimeout(refreshTimer);
  if (token && expiresIn) {
    // Renew a minute before expiry so long-running screens (video walls) never hit a 401.
    refreshTimer = setTimeout(() => void refreshSession(), Math.max(10, expiresIn - 60) * 1000);
  }
}

export const hasAccessToken = () => Boolean(accessToken);

async function parseError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  const fallback =
    res.status === 502 || res.status === 503 || res.status === 504
      ? "Servidor indisponível no momento. Tente novamente em instantes."
      : `Erro inesperado (${res.status})`;
  return new ApiError(res.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? fallback, body?.error?.details);
}

export type SessionPayload = { accessToken: string; expiresIn: number; user: unknown };

/** Exchanges the HttpOnly refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin", headers: { "x-cv-client": "web" } }).catch(() => null);
      if (!res) return Boolean(accessToken);
      if (res.ok) {
        const data = (await res.json()) as SessionPayload;
        setAccessToken(data.accessToken, data.expiresIn);
        return true;
      }
      const err = await parseError(res);
      if (err.code === "REFRESH_RACE") {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      break;
    }
    setAccessToken(null);
    return false;
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  signal?: AbortSignal;
  raw?: boolean;
  /** Binary body sent as-is (e.g. backup upload) instead of JSON. */
  binary?: ArrayBuffer;
  headers?: Record<string, string>;
};

export async function request<T = unknown>(path: string, options: RequestOptions = {}, retried = false): Promise<T> {
  const url = new URL(path, window.location.origin);
  for (const [k, v] of Object.entries(options.query ?? {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));

  const headers: Record<string, string> = { "x-cv-client": "web", ...options.headers };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.binary) headers["Content-Type"] = "application/octet-stream";
  else if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      body: options.binary ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
      credentials: "same-origin",
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK_ERROR", "Não foi possível conectar ao servidor. Verifique sua rede.");
  }

  if (res.status === 401 && !retried && !path.startsWith("/api/auth/login")) {
    if (await refreshSession()) return request<T>(path, options, true);
    sessionLostListeners.forEach((fn) => fn());
  }
  if (!res.ok) throw await parseError(res);
  if (options.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOptions["query"], signal?: AbortSignal) => request<T>(path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: "POST", body: body ?? {} }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body }),
  delete: <T>(path: string, body?: unknown) => request<T>(path, { method: "DELETE", body }),
};

/** Downloads a protected file (Authorization header) and saves it with the server-provided name. */
export async function downloadFile(path: string, fallbackName: string, query?: RequestOptions["query"]) {
  const res = await request<Response>(path, { raw: true, query });
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? fallbackName;
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Erro inesperado";
}

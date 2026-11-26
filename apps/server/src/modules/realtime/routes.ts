import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { randomToken } from "../../lib/crypto.js";
import { logger } from "../../lib/logger.js";
import { redis, subscribe, type BusMessage } from "../../lib/redis.js";
import { currentUser, requireAuth } from "../auth/guard.js";
import { resolveAuthUser } from "../auth/service.js";
import { getCameraAccess, type AuthUser } from "../users/permissions.js";

type Client = { socket: WebSocket; user: AuthUser; cameras: Set<string>; refreshedAt: number };

const clients = new Set<Client>();
const TICKET_TTL_SECONDS = 30;

async function refreshAccess(client: Client) {
  client.cameras = new Set((await getCameraAccess(client.user)).keys());
  client.refreshedAt = Date.now();
}

function send(client: Client, message: unknown) {
  if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
}

async function dispatch(message: BusMessage) {
  for (const client of clients) {
    try {
      if (message.type === "camera.changed") {
        await refreshAccess(client);
        send(client, message);
        continue;
      }
      if (Date.now() - client.refreshedAt > 60_000) await refreshAccess(client);
      const cameraId = "cameraId" in message ? message.cameraId : message.type === "event.created" ? message.event.cameraId : null;
      if (cameraId) {
        if (client.cameras.has(cameraId)) send(client, message);
      } else if (message.type === "event.created") {
        // System-wide events (logins, disk) are only for administrators.
        if (client.user.role === "admin") send(client, message);
      }
    } catch (err) {
      logger.warn({ err }, "Falha ao enviar mensagem em tempo real");
    }
  }
}

export async function realtimeRoutes(app: FastifyInstance) {
  await subscribe((message) => void dispatch(message));

  app.post("/ticket", { preHandler: requireAuth, schema: { tags: ["Tempo real"], summary: "Obter ticket de uso único para o WebSocket" } }, async (req) => {
    const user = currentUser(req);
    const ticket = randomToken(24);
    await redis.set(`cv:wsticket:${ticket}`, JSON.stringify({ sub: user.id, fam: user.familyId }), "EX", TICKET_TTL_SECONDS);
    return { ticket, expiresIn: TICKET_TTL_SECONDS };
  });

  app.get("/ws", { websocket: true, schema: { hide: true } }, async (socket, req) => {
    const ticket = (req.query as { ticket?: string }).ticket;
    const raw = ticket ? await redis.getdel(`cv:wsticket:${ticket}`) : null;
    if (!raw) {
      socket.close(4401, "ticket inválido");
      return;
    }
    let user: AuthUser;
    try {
      user = await resolveAuthUser(JSON.parse(raw) as { sub: string; fam: string });
    } catch {
      socket.close(4401, "sessão inválida");
      return;
    }
    const client: Client = { socket, user, cameras: new Set(), refreshedAt: 0 };
    await refreshAccess(client);
    clients.add(client);
    send(client, { type: "hello", serverTime: new Date().toISOString() });

    const ping = setInterval(() => socket.ping(), 25_000);
    // Re-validate the session periodically so revoked sessions are disconnected.
    const recheck = setInterval(async () => {
      try {
        client.user = await resolveAuthUser({ sub: user.id, fam: user.familyId });
      } catch {
        socket.close(4401, "sessão encerrada");
      }
    }, 60_000);
    socket.on("close", () => {
      clearInterval(ping);
      clearInterval(recheck);
      clients.delete(client);
    });
    socket.on("message", (data) => {
      if (data.toString() === "ping") socket.send(JSON.stringify({ type: "pong", serverTime: new Date().toISOString() }));
    });
  });
}

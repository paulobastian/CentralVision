import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys } from "../api/queries";
import type { Camera, CameraStatus } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "../components/toast";

type RealtimeState = { connected: boolean; serverOffsetMs: number };

const RealtimeContext = createContext<RealtimeState>({ connected: false, serverOffsetMs: 0 });

type Message =
  | { type: "hello"; serverTime: string }
  | { type: "camera.status"; cameraId: string; status: CameraStatus; detail: string | null; lastSeenAt: string | null }
  | { type: "camera.changed" }
  | { type: "event.created"; event: { id: number; type: string; severity: string; message: string } }
  | { type: "recording.state"; cameraId: string; recording: boolean }
  | { type: "motion.state"; cameraId: string; active: boolean };

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [state, setState] = useState<RealtimeState>({ connected: false, serverOffsetMs: 0 });

  useEffect(() => {
    if (!user || user.mustChangePassword) return;
    let socket: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const patchCamera = (id: string, patch: Partial<Camera>) =>
      queryClient.setQueryData<Camera[]>(keys.cameras, (list) => list?.map((c) => (c.id === id ? { ...c, ...patch } : c)));

    const handle = (msg: Message) => {
      switch (msg.type) {
        case "hello":
          setState({ connected: true, serverOffsetMs: new Date(msg.serverTime).getTime() - Date.now() });
          break;
        case "camera.status":
          patchCamera(msg.cameraId, { status: msg.status, statusDetail: msg.detail, lastSeenAt: msg.lastSeenAt });
          break;
        case "motion.state":
          patchCamera(msg.cameraId, { motionActive: msg.active });
          break;
        case "recording.state":
          queryClient.setQueryData<Camera[]>(keys.cameras, (list) =>
            list?.map((c) => (c.id === msg.cameraId ? { ...c, recording: { mode: c.recording?.mode ?? "off", manualUntil: c.recording?.manualUntil ?? null, active: msg.recording } } : c)),
          );
          break;
        case "camera.changed":
          void queryClient.invalidateQueries({ queryKey: keys.cameras });
          void queryClient.invalidateQueries({ queryKey: keys.groups });
          break;
        case "event.created":
          void queryClient.invalidateQueries({ queryKey: ["events"] });
          if (msg.event.severity === "critical") notify(msg.event.message, "error");
          else if (msg.event.type === "motion") notify(msg.event.message, "warning");
          break;
      }
      window.dispatchEvent(new CustomEvent("cv:realtime", { detail: msg }));
    };

    const connect = async () => {
      try {
        const { ticket } = await api.post<{ ticket: string }>("/api/realtime/ticket");
        if (closed) return;
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        socket = new WebSocket(`${proto}//${window.location.host}/api/realtime/ws?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => {
          attempt = 0;
          // Statuses may have changed while disconnected.
          void queryClient.invalidateQueries({ queryKey: keys.cameras });
        };
        socket.onmessage = (e) => {
          try {
            handle(JSON.parse(e.data as string) as Message);
          } catch {
            /* ignore malformed frames */
          }
        };
        socket.onclose = () => {
          setState((s) => ({ ...s, connected: false }));
          if (!closed) schedule();
        };
      } catch {
        schedule();
      }
    };
    const schedule = () => {
      attempt++;
      timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
    };
    void connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      socket?.close();
    };
  }, [user, queryClient, notify]);

  return <RealtimeContext.Provider value={state}>{children}</RealtimeContext.Provider>;
}

export const useRealtime = () => useContext(RealtimeContext);

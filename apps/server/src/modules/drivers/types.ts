export type DriverCapabilities = {
  onvif: boolean;
  ptz: boolean;
  audio: boolean;
  motionEvents: boolean;
  multiProfile: boolean;
};

/** A pair of RTSP paths (main + optional sub stream) that a vendor commonly uses. */
export type StreamCandidate = { main: string; sub?: string; label?: string };

export type DriverCameraInput = {
  host: string;
  rtspPort: number;
  onvifPort?: number | null;
  username?: string | null;
  password?: string | null;
  rtspTransport?: "tcp" | "udp" | "auto";
};

export type ResolvedStreams = { main: string; sub?: string; source: "onvif" | "candidate"; hasPtz?: boolean; model?: string; manufacturer?: string };

export interface CameraDriver {
  id: string;
  label: string;
  defaults: { httpPort: number; rtspPort: number; onvifPort?: number; username?: string };
  capabilities: DriverCapabilities;
  /** RTSP paths tried, in order, by automatic stream detection. */
  streamCandidates: StreamCandidate[];
  /** Extra ONVIF ports worth trying when the configured one does not answer. */
  onvifPorts?: number[];
  /** Guidance shown in the registration form (pt-BR). */
  notes: string;
}

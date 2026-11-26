import type { CameraDriver } from "./types.js";

export const genericRtspDriver: CameraDriver = {
  id: "generic-rtsp",
  label: "RTSP genérico",
  defaults: { httpPort: 80, rtspPort: 554 },
  capabilities: { onvif: false, ptz: false, audio: true, motionEvents: false, multiProfile: true },
  streamCandidates: [
    { main: "/stream1", sub: "/stream2", label: "stream1/stream2" },
    { main: "/live/ch00_0", sub: "/live/ch00_1", label: "live/ch00" },
    { main: "/onvif1", sub: "/onvif2", label: "onvif1/onvif2" },
    { main: "/11", sub: "/12", label: "11/12" },
    { main: "/stream0", sub: "/stream1", label: "stream0/stream1" },
    { main: "/h264/ch1/main/av_stream", sub: "/h264/ch1/sub/av_stream", label: "h264/ch1" },
    { main: "/cam/realmonitor?channel=1&subtype=0", sub: "/cam/realmonitor?channel=1&subtype=1", label: "realmonitor" },
    { main: "/Streaming/Channels/101", sub: "/Streaming/Channels/102", label: "Streaming/Channels" },
    { main: "/live", label: "live" },
    { main: "/", label: "raiz" },
  ],
  notes:
    "Informe a URL RTSP completa se souber (sem usuário e senha na URL — use os campos próprios). Caso contrário, use \"Detectar stream\" para testar os caminhos mais comuns.",
};

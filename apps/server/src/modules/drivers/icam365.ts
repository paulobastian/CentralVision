import type { CameraDriver } from "./types.js";

export const icam365Driver: CameraDriver = {
  id: "icam365",
  label: "ICam365",
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 8899, username: "admin" },
  capabilities: { onvif: true, ptz: true, audio: true, motionEvents: false, multiProfile: true },
  streamCandidates: [
    { main: "/live/ch00_0", sub: "/live/ch00_1", label: "live/ch00" },
    { main: "/stream1", sub: "/stream2", label: "stream1/stream2" },
    { main: "/onvif1", sub: "/onvif2", label: "onvif1/onvif2" },
    { main: "/11", sub: "/12", label: "11/12" },
    { main: "/h264/ch1/main/av_stream", sub: "/h264/ch1/sub/av_stream", label: "h264/ch1" },
  ],
  onvifPorts: [8899, 80, 5000, 6688],
  notes:
    "Câmeras ICam365 são P2P de nuvem: muitos modelos não expõem RTSP/ONVIF. Quando disponível, a opção aparece no app como ONVIF, RTSP ou \"NVR\". Use \"Detectar stream\" para testar os caminhos conhecidos.",
};

import type { CameraDriver } from "./types.js";

export const gsee5Driver: CameraDriver = {
  id: "5gsee",
  label: "5GSee",
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 8899, username: "admin" },
  capabilities: { onvif: true, ptz: true, audio: true, motionEvents: false, multiProfile: true },
  streamCandidates: [
    { main: "/stream0", sub: "/stream1", label: "stream0/stream1" },
    { main: "/live/ch00_0", sub: "/live/ch00_1", label: "live/ch00" },
    { main: "/11", sub: "/12", label: "11/12" },
    { main: "/onvif1", sub: "/onvif2", label: "onvif1/onvif2" },
    { main: "/ch0_0.h264", sub: "/ch0_1.h264", label: "ch0_x.h264" },
  ],
  onvifPorts: [8899, 5000, 80],
  notes:
    "Câmeras 5GSee são P2P de nuvem: o suporte local (RTSP/ONVIF) varia conforme modelo e firmware. Verifique no app se existe opção ONVIF/RTSP/NVR e defina uma senha. Use \"Detectar stream\"; se nenhum caminho responder, o modelo provavelmente só transmite pelo app do fabricante.",
};

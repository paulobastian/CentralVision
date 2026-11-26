import type { CameraDriver } from "./types.js";

export const v360proDriver: CameraDriver = {
  id: "v360pro",
  label: "V360 Pro",
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 8899, username: "admin" },
  capabilities: { onvif: true, ptz: true, audio: true, motionEvents: false, multiProfile: true },
  streamCandidates: [
    { main: "/live/ch00_0", sub: "/live/ch00_1", label: "live/ch00" },
    { main: "/stream0", sub: "/stream1", label: "stream0/stream1" },
    { main: "/onvif1", sub: "/onvif2", label: "onvif1/onvif2" },
    { main: "/11", sub: "/12", label: "11/12" },
    { main: "/ch0_0.h264", sub: "/ch0_1.h264", label: "ch0_x.h264" },
  ],
  onvifPorts: [8899, 5000, 80],
  notes:
    "Câmeras V360 Pro são P2P de nuvem e vários modelos não oferecem RTSP/ONVIF. Alguns firmwares liberam ONVIF na porta 8899 com usuário admin. Use \"Detectar stream\"; se nada responder, o modelo não permite acesso local.",
};

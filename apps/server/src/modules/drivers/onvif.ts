import type { CameraDriver } from "./types.js";

export const onvifDriver: CameraDriver = {
  id: "onvif",
  label: "ONVIF (qualquer fabricante)",
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 80 },
  capabilities: { onvif: true, ptz: true, audio: true, motionEvents: true, multiProfile: true },
  streamCandidates: [],
  onvifPorts: [80, 8000, 8080, 8899, 5000, 2020],
  notes:
    "As URLs de vídeo, perfis e suporte a PTZ são obtidos da própria câmera via ONVIF. Informe a porta ONVIF (comum: 80, 8000, 8899, 5000 ou 2020) e um usuário com permissão ONVIF.",
};

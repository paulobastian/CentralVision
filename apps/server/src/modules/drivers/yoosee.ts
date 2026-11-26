import type { CameraDriver } from "./types.js";

export const yooseeDriver: CameraDriver = {
  id: "yoosee",
  label: "Yoosee",
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 5000, username: "admin" },
  capabilities: { onvif: true, ptz: true, audio: true, motionEvents: true, multiProfile: true },
  streamCandidates: [
    // No sub stream: many Yoosee models accept a single RTSP session, and opening /onvif2 drops /onvif1.
    { main: "/onvif1", label: "Yoosee onvif1" },
    { main: "/live/ch00_0", sub: "/live/ch00_1", label: "live/ch00" },
  ],
  onvifPorts: [5000, 80, 8899],
  notes:
    "Usuário: admin. A senha é a \"senha do NVR/visitante\" definida no app Yoosee (Configurações › Segurança), não a senha da conta do app. ONVIF normalmente na porta 5000, stream principal em /onvif1 e secundário em /onvif2. Muitos modelos só transmitem RTSP via UDP (a detecção ajusta o transporte automaticamente; exige servidor Linux com docker-compose.hostnet.yml). Não cadastre o substream /onvif2: a maioria aceita uma única sessão RTSP e derruba o principal (o servidor redistribui o stream único para todos). Evite testes repetidos em sequência: a câmera recusa tentativas seguidas por alguns segundos. Modelos recentes podem usar H.265 — ative \"Transcodificar\" se o vídeo não aparecer no navegador.",
};

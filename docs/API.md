# API

A documentação interativa (OpenAPI/Swagger) fica em **`https://<servidor>/api/docs`**, gerada a partir das rotas. Este documento resume os conceitos.

## Autenticação

```http
POST /api/auth/login
Content-Type: application/json

{ "username": "admin", "password": "…", "totpCode": "123456" }
```

Resposta: `{ "accessToken": "…", "expiresIn": 900, "user": { … } }` e o cookie `cv_refresh` (HttpOnly, Secure, SameSite=Strict, path `/api/auth`).

- Envie `Authorization: Bearer <accessToken>` em todas as chamadas.
- Renove com `POST /api/auth/refresh` (usa o cookie; exige o cabeçalho `x-cv-client: web` e mesma origem). O refresh token é rotacionado a cada uso; reutilizar um token antigo encerra todas as sessões daquela família.
- Erros de 2FA: `401` com `code` `TOTP_REQUIRED` ou `TOTP_INVALID`. Conta bloqueada: `423 ACCOUNT_LOCKED`. Senha pendente de troca: `403 PASSWORD_CHANGE_REQUIRED`.

## Formato de erros

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Dados inválidos: host — IP ou hostname inválido", "details": [ { "field": "host", "message": "…" } ] } }
```

## Principais recursos

| Método e rota | Descrição | Perfil |
|---|---|---|
| `GET /api/cameras` | Câmeras acessíveis (campos de rede só para admin) | todos |
| `POST /api/cameras` · `PATCH /api/cameras/:id` · `DELETE /api/cameras/:id` | CRUD (`DELETE` exige `{ "confirmName" }`) | admin |
| `POST /api/cameras/detect` · `POST /api/cameras/test` | Detecção de stream e testes | admin |
| `GET /api/cameras/:id/snapshot` | JPEG atual | visualizar |
| `POST /api/cameras/:id/restart-stream` | Reinicia o stream | admin, operador |
| `POST /api/cameras/:id/stream-token` | Token e URLs WHEP/HLS (5 min) | visualizar |
| `GET/PUT /api/cameras/:id/recording-policy` | Política de gravação | admin (PUT) |
| `POST /api/cameras/:id/recording/manual` | `{ "minutes": 15 }` ou `{ "stop": true }` | gravar |
| `GET/PUT /api/cameras/:id/motion` · `GET …/motion/status` | Detecção de movimento | admin (PUT) |
| `POST /api/cameras/:id/ptz/move` · `…/stop` · `…/presets` · `…/presets/goto` · `…/patrols` | PTZ | PTZ |
| `GET /api/recordings` · `GET /api/recordings/timeline` | Pesquisa e linha do tempo | gravações |
| `POST /api/recordings/playback-url` | URL temporária de reprodução/download MP4 | gravações |
| `POST /api/recordings/protect` · `POST /api/recordings/delete` | Proteção e exclusão | operador / admin |
| `GET/PUT /api/recordings/storage` | Armazenamento | admin |
| `GET /api/events` · `GET /api/events/summary` · `POST /api/events/:id/ack` | Eventos | todos / operador |
| `GET /api/events/:id/snapshot` | Imagem do evento | visualizar |
| `GET/POST/PATCH/DELETE /api/users…` · `PUT /api/users/:id/permissions` | Usuários e permissões | admin |
| `GET/POST/PATCH/DELETE /api/groups…` | Grupos | admin |
| `…/api/notifications/channels` · `POST …/:id/test` · `GET …/deliveries` | Notificações | admin |
| `GET /api/system/metrics` · `/logs` · `/audit` · `/updates` | Administração | admin |
| `GET /api/system/reports?from&to&format=csv` | Relatórios | admin, operador |
| `POST /api/system/discovery` | Descoberta ONVIF/RTSP | admin |
| `POST /api/system/backup` · `POST /api/system/restore` · `GET /api/system/backups` | Backup | admin |
| `GET /api/health` | Saúde dos serviços (sem autenticação) | — |

## Vídeo ao vivo

1. `POST /api/cameras/:id/stream-token` → `{ token, whep: { main, sub }, hls: { main, sub } }`.
2. WebRTC (WHEP): `POST <whep>?token=<token>` com `Content-Type: application/sdp` (oferta recvonly) → resposta `201` com a SDP de resposta.
3. HLS: `GET <hls>?token=<token>` (adicione o token também às requisições de segmentos).

O token vale apenas para aquela câmera e para leitura.

## Tempo real (WebSocket)

1. `POST /api/realtime/ticket` → `{ ticket }` (uso único, 30 s).
2. Conecte em `wss://<servidor>/api/realtime/ws?ticket=<ticket>`.

Mensagens recebidas (somente das câmeras que o usuário pode ver):

```json
{ "type": "camera.status", "cameraId": "…", "status": "offline", "detail": "Rede: Porta 554 fechada", "lastSeenAt": "…" }
{ "type": "event.created", "event": { "id": 10, "type": "motion", "severity": "warning", "message": "…" } }
{ "type": "recording.state", "cameraId": "…", "recording": true }
{ "type": "motion.state", "cameraId": "…", "active": true }
{ "type": "camera.changed", "cameraId": null }
```

## Webhooks

Cada evento é enviado como `POST` JSON:

```json
{
  "id": 42, "type": "motion", "typeLabel": "Movimento detectado", "severity": "warning",
  "message": "Movimento detectado em \"Portão\"", "camera": { "id": "…", "name": "Portão" },
  "startedAt": "2026-09-16T21:03:34.376Z", "data": { "score": 3.5 },
  "link": "https://cftv/gravacoes?camera=…&t=…",
  "snapshot": "data:image/jpeg;base64,…"
}
```

Cabeçalhos: `X-CV-Event`, `X-CV-Timestamp` e, com segredo configurado, `X-CV-Signature: sha256=<hex>` onde `hex = HMAC-SHA256(segredo, "<timestamp>.<corpo>")`. Rejeite requisições com timestamp antigo (ex.: mais de 5 minutos).

Exemplo de verificação (Node.js):

```js
const expected = "sha256=" + crypto.createHmac("sha256", SECRET).update(`${req.headers["x-cv-timestamp"]}.${rawBody}`).digest("hex");
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers["x-cv-signature"]));
```

Use webhooks para integrar WhatsApp (via API oficial/Twilio/n8n), Home Assistant, Slack, Teams etc.

## Limites de requisição

Global: 600 req/min por IP. Login: 10 req/min por IP na API e 10 req/min no gateway. Descoberta: 6/min. Excesso retorna `429`.

# Central Vision — Arquitetura

Este documento descreve a arquitetura, o modelo de dados, o fluxo de vídeo, a estrutura de pastas, os riscos técnicos, as decisões de segurança e o plano de desenvolvimento do Central Vision.

## 1. Visão geral

```mermaid
flowchart LR
  subgraph LAN_Cameras[Rede das câmeras / VLAN isolada]
    C1[Yoosee]:::cam
    C2[5GSee]:::cam
    C3[ICam365]:::cam
    C4[V360 Pro]:::cam
    C5[ONVIF / RTSP genérica]:::cam
  end

  subgraph Docker[Servidor Central Vision - Docker Compose]
    GW[gateway<br/>Nginx + SPA React<br/>HTTPS :443]
    API[api<br/>Node.js + Fastify + TS]
    WK[worker<br/>supervisor, gravação,<br/>movimento, notificações]
    MTX[mediamtx<br/>RTSP → WebRTC / HLS<br/>gravação fMP4 + playback]
    PG[(PostgreSQL)]
    RD[(Redis<br/>pub/sub + cache + rate limit)]
    ST[(Volume de gravações<br/>local / NAS)]
  end

  Browser[Navegador / PWA] -- HTTPS REST + WebSocket --> GW
  Browser -- WebRTC mídia UDP/TCP 8189 --> MTX
  GW -- /api --> API
  GW -- /live (WHEP), /hls --> MTX
  API <--> PG
  WK <--> PG
  API <--> RD
  WK <--> RD
  API -- API de configuração :9997 --> MTX
  MTX -- autenticação HTTP de cada leitor --> API
  MTX -- RTSP (uma conexão por stream) --> LAN_Cameras
  WK -- ONVIF (eventos, PTZ) --> LAN_Cameras
  MTX --> ST
  WK --> ST
  classDef cam fill:#eef,stroke:#88a
```

### Componentes

| Serviço | Tecnologia | Responsabilidade |
|---|---|---|
| **gateway** | Nginx + build estático React | Único ponto exposto (443/80). TLS, CSP, HSTS, proxy para API e MediaMTX, entrega da SPA/PWA. |
| **api** | Node.js 24, TypeScript, Fastify 5, Drizzle ORM, Zod | REST + WebSocket, autenticação/2FA, RBAC, CRUD, emissão de tokens de stream, autorização de leitores do MediaMTX, reconciliação de paths, ONVIF/PTZ, backup, documentação OpenAPI. |
| **worker** | Mesmo código, outro entrypoint | Supervisor de status (online/offline + diagnóstico), agendamento de gravação, indexação de segmentos, retenção e limite de disco, detecção de movimento (um processo FFmpeg por câmera), eventos ONVIF, envio de notificações. |
| **mediamtx** | MediaMTX 1.21 (imagem com FFmpeg) | Mantém **uma** conexão RTSP por stream de câmera e redistribui para N leitores; converte para WebRTC (WHEP) e LL-HLS; grava em fMP4 segmentado; serve trechos em MP4 (playback); transcodifica H.265→H.264 quando configurado. |
| **postgres** | PostgreSQL 17 | Dados persistentes. |
| **redis** | Redis 7 | Pub/sub API↔worker, rate limiting distribuído, estado efêmero (status das câmeras, gravação manual). |

Por que dois processos Node (api e worker): falhas ou picos de CPU em câmeras (FFmpeg, ONVIF lento) não afetam o login e a navegação; cada um reinicia sozinho (`restart: unless-stopped` + healthcheck).

### Camada de abstração de fabricantes (drivers)

```ts
interface CameraDriver {
  id: string;                    // "yoosee", "onvif", "generic-rtsp"...
  label: string;
  defaults: { httpPort; rtspPort; onvifPort?; username? };
  capabilities: { onvif; ptz; audio; motionEvents; multiProfile };
  streamCandidates(cam): StreamCandidate[];   // URLs RTSP candidatas (principal/sub)
  resolveStreams?(cam): Promise<ResolvedStreams>; // ex.: ONVIF GetProfiles/GetStreamUri
  notes: string;                 // orientações exibidas na tela de cadastro
}
```

Adicionar um fabricante = criar um arquivo em `apps/server/src/modules/drivers/` e registrá-lo em `registry.ts`. Nada mais do sistema muda. O botão **Detectar stream** testa (via `ffprobe`) as URLs candidatas do driver e, se houver ONVIF, pergunta à câmera a URL real.

## 2. Modelo do banco de dados

```mermaid
erDiagram
  users ||--o{ sessions : possui
  users ||--o{ user_camera_permissions : recebe
  users ||--o{ user_group_permissions : recebe
  users ||--o{ audit_logs : gera
  camera_groups ||--o{ cameras : agrupa
  camera_groups ||--o{ user_group_permissions : ""
  cameras ||--o{ user_camera_permissions : ""
  cameras ||--|| recording_policies : tem
  cameras ||--|| motion_settings : tem
  cameras ||--o{ recording_segments : grava
  cameras ||--o{ events : dispara
  cameras ||--o{ ptz_presets : tem
  cameras ||--o{ ptz_patrols : tem
  notification_channels ||--o{ notification_deliveries : envia
  events ||--o{ notification_deliveries : ""
```

| Tabela | Campos principais |
|---|---|
| `users` | id (uuid), username (único), name, email, password_hash (argon2id), role (`admin`/`operator`/`viewer`), is_active, must_change_password, failed_login_count, locked_until, totp_secret_enc, totp_enabled, last_login_at, password_changed_at |
| `sessions` | id, user_id, token_hash (SHA-256 do refresh token), family_id, ip, user_agent, created_at, last_used_at, expires_at, revoked_at |
| `camera_groups` | id, name, description, color, sort_order |
| `cameras` | id, name, location, group_id, vendor (driver), model, protocol (`rtsp`/`onvif`), host, http_port, rtsp_port, onvif_port, username, password_enc (AES-256-GCM), stream_url_main, stream_url_sub, audio_url, resolution, codec, transcode, has_audio, has_ptz, enabled, status, status_detail, last_seen_at, sort_order |
| `user_camera_permissions` / `user_group_permissions` | user_id, camera_id/group_id, can_view, can_playback, can_ptz, can_record |
| `recording_policies` | camera_id, mode (`off`/`continuous`/`motion`/`scheduled`), schedule (jsonb por dia da semana), retention_days, pre_seconds, post_seconds, manual_until |
| `recording_segments` | id, camera_id, file_path, start_at, end_at, duration_ms, size_bytes, has_motion, protected |
| `motion_settings` | camera_id, enabled, source (`server`/`onvif`), sensitivity, min_area_percent, cooldown_seconds, zones (jsonb: polígonos de inclusão/exclusão normalizados 0–1) |
| `events` | id, camera_id, type, severity, message, data (jsonb), started_at, ended_at, acknowledged_by, acknowledged_at, protected |
| `notification_channels` | id, type (`email`/`telegram`/`webhook`/`panel`), name, config_enc, enabled, event_types[], min_severity |
| `notification_deliveries` | id, channel_id, event_id, status, error, created_at |
| `ptz_presets` / `ptz_patrols` | câmera, nome, token ONVIF / sequência de presets e tempo de parada |
| `audit_logs` | id, user_id, username, action, target_type, target_id, ip, user_agent, details, created_at |
| `settings` | key, value (jsonb), updated_by, updated_at |

Senhas de usuários: **argon2id** (hash irreversível). Senhas de câmeras, segredos TOTP e tokens de canais de notificação: **AES-256-GCM** com chave vinda de `ENCRYPTION_KEY` (nunca do banco), formato versionado `v1:iv:tag:ciphertext` para permitir rotação.

## 3. Fluxo de transmissão de vídeo

```mermaid
sequenceDiagram
  participant B as Navegador
  participant G as Nginx (HTTPS)
  participant A as API
  participant M as MediaMTX
  participant C as Câmera

  Note over A,M: Na inicialização e a cada 30 s a API/worker reconcilia os paths:<br/>cam-{id} (principal) e cam-{id}-sub (secundário) com a URL RTSP descriptografada
  M->>C: RTSP (TCP) — uma única sessão por stream
  C-->>M: H.264/H.265 + áudio
  B->>G: POST /api/cameras/{id}/stream-token (Bearer JWT)
  G->>A: verifica permissão can_view
  A-->>B: token de stream (JWT 60 s, escopo câmera+ação)
  B->>G: POST /live/cam-{id}/whep?token=… (SDP offer)
  G->>M: proxy WHEP
  M->>A: POST /internal/mediamtx/auth {action: read, path, query}
  A-->>M: 200 (token válido para o path) / 401
  M-->>B: SDP answer
  M-->>B: mídia WebRTC (UDP 8189, fallback TCP 8189)
  Note over B: Se WebRTC falhar em 6 s → LL-HLS via /hls/cam-{id}/index.m3u8?token=…
```

- O navegador **nunca** fala RTSP nem conhece usuário/senha da câmera; a porta RTSP do MediaMTX (8554) não é publicada.
- **Grade** usa o stream secundário (menor banda); **destaque/tela cheia** usa o principal.
- **H.265**: se o navegador não decodifica, a câmera pode ser marcada como *transcodificar*; o MediaMTX executa FFmpeg e publica `cam-{id}-h264`.
- **Gravação**: o MediaMTX grava segmentos fMP4 de 60 s em `/recordings/cam-{id}/`. O worker indexa os segmentos no banco, aplica retenção/limite de disco e liga/desliga a gravação conforme o modo (contínuo, agenda, manual, movimento). No modo movimento, grava-se continuamente em buffer e só são mantidos os segmentos que cobrem `[evento − pré, evento + pós]` — assim o **pré-evento** é real.
- **Reprodução/exportação**: a API pede ao servidor de playback do MediaMTX um intervalo e devolve MP4 ao navegador (visualizar ou baixar).
- **Movimento**: o worker lê `cam-{id}-sub` localmente em 2 fps, 160×90, tons de cinza, e compara quadros aplicando a máscara de zonas. Não abre nova conexão com a câmera.
- **Reconexão**: o MediaMTX reconecta sozinho; o worker detecta `ready=false`, classifica a causa (rede, autenticação, codec) e registra evento/alerta com histerese para evitar alertas intermitentes.

## 4. Estrutura de pastas

```
central-vision/
├── apps/
│   ├── server/                 # API + worker (TypeScript)
│   │   ├── src/
│   │   │   ├── api.ts          # entrypoint HTTP/WebSocket
│   │   │   ├── worker.ts       # entrypoint do worker
│   │   │   ├── app.ts          # montagem do Fastify
│   │   │   ├── config/         # variáveis de ambiente validadas
│   │   │   ├── db/             # schema Drizzle, migrações, seed
│   │   │   ├── lib/            # crypto, logger, erros, redis, ffmpeg, rede
│   │   │   ├── modules/
│   │   │   │   ├── auth/  users/  groups/  cameras/  drivers/
│   │   │   │   ├── streaming/  recordings/  events/  motion/
│   │   │   │   ├── notifications/  ptz/  onvif/  system/  realtime/
│   │   │   └── worker/         # supervisor, gravação, retenção, movimento
│   │   ├── drizzle/            # migrações SQL geradas
│   │   └── test/
│   └── web/                    # React + Vite + Tailwind (SPA/PWA)
│       └── src/  api/ components/ pages/ hooks/ lib/
├── deploy/
│   ├── nginx/                  # configuração do gateway (embutida na imagem)
│   ├── mediamtx/               # mediamtx.yml + Dockerfile
│   └── camera-simulator/       # câmeras RTSP simuladas para demonstração/testes
├── scripts/                    # instalação, geração de segredos, backup/restauração
├── docs/                       # documentação
├── docker-compose.yml
├── docker-compose.demo.yml
└── .env.example
```

## 5. Riscos técnicos

| # | Risco | Impacto | Mitigação |
|---|---|---|---|
| 1 | **Câmeras P2P de nuvem (5GSee, Yoosee, ICam365, V360 Pro)**: muitos modelos/firmwares só transmitem pelo app do fabricante, com protocolo proprietário, sem RTSP/ONVIF. | Alto — alguns modelos podem ser impossíveis de integrar localmente. | Drivers com URLs candidatas + detecção automática via `ffprobe`; ONVIF quando existir (Yoosee costuma expor ONVIF na porta 5000); mensagem clara "modelo sem RTSP/ONVIF"; documentação de como habilitar RTSP/ONVIF no app. Não é feito engenharia reversa de protocolos de nuvem. |
| 2 | H.265 no navegador | Vídeo não aparece em alguns navegadores. | Detecção de codec; opção de transcodificação por câmera (custo de CPU); HLS como alternativa. |
| 3 | WebRTC atrás de Docker/NAT | Conexão não estabelece remotamente. | `webrtcAdditionalHosts` com IP/hostname público, porta TCP 8189 de fallback, fallback automático para HLS, suporte a TURN documentado. |
| 4 | CPU com muitas câmeras (movimento/transcodificação) | Lentidão. | Movimento no substream a 2 fps e 160×90; um processo por câmera com limites; aceleração de hardware opcional; métricas visíveis na administração. |
| 5 | NAS indisponível ou lento | Perda de gravação. | Verificação periódica de escrita e espaço, alerta `storage_failure`, documentação de montagem com `nofail`/`hard`. |
| 6 | Câmeras baratas aceitam poucas sessões RTSP simultâneas | Quedas. | MediaMTX abre uma única sessão por stream; testes de vídeo usam o restream quando a câmera já está ativa. |
| 7 | ONVIF incompleto/não conforme | PTZ/eventos falham. | Capacidades detectadas por câmera; erros tratados e exibidos; fallback para detecção de movimento no servidor. |
| 8 | Descoberta WS-Discovery (multicast) não atravessa a rede bridge do Docker | Descoberta vazia. | Varredura unicast de faixa de IP (sonda WS-Discovery + portas 554/5000/8899/80) que funciona em bridge; modo `network_mode: host` opcional no Linux. |
| 9 | Relógio incorreto nas câmeras | Busca por horário imprecisa. | Tempo do servidor é a referência das gravações. |
| 10 | Docker Desktop no Windows (WSL2) tem limitações de UDP/rede | Desempenho WebRTC. | Recomendado host Linux para produção; HLS como fallback. |

## 6. Decisões de segurança

- **Sem credenciais padrão**: o instalador gera `JWT_SECRET`, `ENCRYPTION_KEY`, senhas de banco/Redis/MediaMTX e uma senha aleatória para o admin inicial, que é obrigado a trocá-la no primeiro login. A API recusa iniciar com segredos ausentes, curtos ou com valores de exemplo.
- **Autenticação**: argon2id; JWT de acesso (15 min) mantido só em memória no navegador; refresh token opaco (256 bits) em cookie `HttpOnly; Secure; SameSite=Strict; Path=/api/auth`, armazenado como hash, com rotação e **detecção de reuso** (revoga toda a família). Sessões expiram por inatividade (padrão 12 h) e por idade máxima.
- **2FA TOTP** opcional (RFC 6238), segredo criptografado.
- **Bloqueio**: 5 falhas → conta bloqueada por 15 min; rate limit de login por IP; alerta de acesso suspeito ao exceder limites.
- **RBAC + permissões por câmera/grupo**, verificadas na API **e** na autorização de streams do MediaMTX (um token de stream só vale para uma câmera, uma ação e 60 s).
- **CSRF**: requisições autenticadas usam cabeçalho `Authorization` (imune a CSRF); o endpoint de refresh exige cookie `SameSite=Strict`, verificação de `Origin` e cabeçalho customizado.
- **XSS**: React escapa conteúdo; CSP restritiva no Nginx; nenhum HTML dinâmico.
- **SQL Injection**: consultas parametrizadas via Drizzle; toda entrada validada com Zod (tipos, tamanhos, formatos, hosts).
- **SSRF**: host/URL das câmeras validados (esquema `rtsp://` apenas, sem credenciais embutidas na URL gravada); webhooks só `https://` (ou `http://` explicitamente permitido por configuração).
- **Rede**: apenas 443/80 (e 8189 para mídia WebRTC) publicados. PostgreSQL, Redis, API do MediaMTX e RTSP ficam na rede interna do Docker. Acesso remoto recomendado via VPN (WireGuard/Tailscale) ou HTTPS com 2FA; **câmeras nunca com portas abertas para a internet**, idealmente em VLAN sem acesso à internet.
- **Backup** exportado criptografado (AES-256-GCM, chave derivada de senha via scrypt).
- **Auditoria** de logins, falhas, alterações de configuração, acessos a gravações e exportações.
- **Cabeçalhos**: HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors 'none'`.

## 7. Plano de desenvolvimento

| Fase | Entregas | Critério de aceite |
|---|---|---|
| **1 — MVP** | Infra Docker, migrações, login/refresh/logout, troca de senha, bloqueio, usuários e papéis, grupos, cadastro de câmeras com criptografia, drivers (genérico, ONVIF, Yoosee, 5GSee, ICam365, V360 Pro), teste de conexão/detecção, reconciliação com MediaMTX, status online/offline em tempo real (WebSocket), dashboard em grade 1/4/9/16/25 com arrastar e soltar, tela cheia, destaque, zoom digital, volume, captura, relógio, grupos, tema claro/escuro. | Câmeras simuladas aparecem ao vivo no navegador; derrubar o simulador muda o status para offline em segundos e volta sozinho. |
| **2 — Gravação** | Modos contínuo/manual/agendado, indexação, busca por câmera/data, player, download e exportação MP4 de intervalos, retenção, limite de armazenamento, proteção contra exclusão, diretório local/NAS. | Gravação contínua gera segmentos consultáveis; intervalo exportado toca como MP4; retenção remove apenas não protegidos. |
| **3 — Eventos** | Detecção de movimento com sensibilidade e zonas, eventos, gravação por movimento com pré/pós, alertas (desconexão, reconexão, disco, falha de armazenamento, login inválido, configuração), canais e-mail/Telegram/webhook/painel. | Movimento no simulador gera evento, clipe e notificação. |
| **4 — Avançado** | ONVIF (informações, perfis, eventos), descoberta automática, PTZ com joystick/presets/patrulha, NAS, WebRTC já presente, PWA, relatórios, backup/restauração, métricas do sistema, verificação de atualizações, integrações (webhook genérico como base para WhatsApp etc.). | PTZ e descoberta funcionam com câmera ONVIF; backup restaurado em instalação limpa. |

Cada fase inclui testes automatizados (unitários e de integração da API) e atualização da documentação em `docs/`.

## 8. Notas de implementação

Decisões tomadas durante a implementação, a partir de testes reais:

- **Versões**: Node.js 24, Fastify 5, Drizzle ORM 0.45, Zod 4, React 19, Vite 7, Tailwind 4, MediaMTX 1.21, PostgreSQL 17, Redis 7.
- **Configurações embutidas nas imagens**: `mediamtx.yml`, simulador e Nginx são copiados para as imagens em vez de montados do host. Evita falhas de compartilhamento de pastas do Docker Desktop e torna as imagens autocontidas.
- **Redes Docker**: `internal` sem saída externa (PostgreSQL e Redis), `cameras` com rota para a LAN (MediaMTX, API, worker) e `edge` para o gateway publicado.
- **Horário das gravações**: o MediaMTX roda em UTC e nomeia os segmentos em UTC; o worker interpreta os nomes como UTC. A imagem do MediaMTX não traz base de fusos, o que causaria deslocamento de horas se o fuso local fosse usado.
- **Indexação por varredura** dos arquivos a cada 30 s, em vez de hooks do MediaMTX: continua correta após quedas da API e reconstrói o índice a partir do disco.
- **Playback**: o servidor de playback entrega o trecho contínuo até a próxima lacuna; o player continua automaticamente a partir do fim de cada trecho. O início pedido é ajustado para dentro do próximo segmento (as linhas do banco guardam milissegundos e os arquivos, microssegundos).
- **Tokens fora dos logs**: tokens de vídeo e de reprodução vão na query string; o Nginx registra só o caminho e o logger da API remove a query.
- **Gateway**: repassa `Host` com a porta (`$http_host`) para que a verificação de origem do refresh funcione em portas não padrão.
- **Descoberta**: sondas WS-Discovery unicast para cada IP da sub-rede (o multicast não atravessa a rede bridge) e varredura opcional da porta 554.
- **Detecção de movimento**: um processo FFmpeg por câmera lê o substream já recebido pelo MediaMTX (4 fps, 160×90, cinza), sem abrir nova conexão com a câmera; diferença contra fundo adaptativo, confirmação em 2 quadros e supressão de mudanças globais (> 85% da imagem).
- **Simulador de câmeras**: geradores dentro do filtro do FFmpeg com `realtime`, evitando a deriva de tempo entre entradas separadas.

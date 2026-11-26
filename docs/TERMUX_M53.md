# Central Vision no Samsung Galaxy M53 (Termux)

O M53 (aarch64, 8 GB RAM, Android 15) roda o Central Vision **nativamente no Termux**, sem Docker. O Docker
continua sendo o método principal (PC/servidor Linux); nada dos arquivos `docker-compose*.yml` ou `Dockerfile` mudou.

## Por que não Docker no M53
Android não tem daemon Docker. O `udocker` (usado para o WAHA) roda em proot, sem rede isolada, sem healthcheck,
sem `depends_on` e com custo alto de CPU para vídeo. Como todos os componentes têm pacote nativo no Termux, é mais
leve e estável rodá-los direto:

| Docker | Termux |
|---|---|
| `postgres:17` | `postgresql` do Termux (instância já existente; cria-se só o role/banco `central_vision`) |
| `redis:7` | `redis` (porta 6390, loopback, com senha) |
| `bluenviron/mediamtx` | `mediamtx` (`deploy/termux/mediamtx.yml`, tudo em loopback exceto WebRTC 8189) |
| imagem `server` (api + worker + ffmpeg) | `nodejs` + `ffmpeg` do Termux, `apps/server/dist` |
| `gateway` (nginx) | `nginx` do Termux (`deploy/termux/nginx.conf.tpl`), portas 8443/8088 |
| restart/healthcheck do Compose | serviços `runit` do `termux-services` (`$PREFIX/var/service/cv-*`) |

## O que foi ajustado para o M53
- **Código**: só o arquivo de heartbeat do worker (`HEARTBEAT_FILE`, padrão `/tmp/cv-heartbeat`, que não existe no Termux).
  Todo o resto já era configurável por variável de ambiente.
- **argon2 nativo**: não há binário pré-compilado para Android; o instalador compila com `GYP_DEFINES=android_ndk_path=`
  (sem isso o `node-gyp` falha com `Undefined variable android_ndk_path`).
- **Portas**: API em 3100 (3000 é do WAHA), Redis 6390, HTTPS 8443, HTTP 8088 (sem root não há portas < 1024).
  Postgres usa o 5432 existente.
- **WebRTC**: o Android 11+ bloqueia a leitura das interfaces de rede, então `webrtcIPsFromInterfaces: false` e o IP
  vem de `PUBLIC_HOST` (`MTX_WEBRTCADDITIONALHOSTS`).
- **MediaMTX 1.19** (versão do Termux) em vez da 1.21 do Docker; o `moq` é desligado explicitamente.
- **Vantagem**: sem NAT de Docker, câmeras que só enviam RTSP por UDP (várias Yoosee) funcionam sem `docker-compose.hostnet.yml`.

## Instalação
Pré-requisitos no celular: Termux, `termux-services` com `runsvdir` ativo e PostgreSQL rodando (já é o caso).

Do PC (Git Bash), na raiz do projeto — compila, envia e instala:

```bash
bash deploy/termux/push-from-pc.sh                # padrão: u0_a340@192.168.0.147, porta SSH 8022
```

Ou direto no celular, com o projeto (já compilado, com `apps/*/dist`) em `~/central-vision`:

```bash
cd ~/central-vision
bash deploy/termux/install.sh --host=192.168.0.147
```

O instalador é idempotente. Ele instala os pacotes, compila o argon2, gera `.env.termux` (segredos aleatórios),
cria o role/banco no PostgreSQL, gera o certificado autoassinado e registra os cinco serviços.
A senha inicial do admin é mostrada na primeira execução (e fica em `INITIAL_ADMIN_PASSWORD` no `.env.termux`);
a troca é obrigatória no primeiro login.

Acesso: `https://192.168.0.147:8443` (aceite o aviso do certificado autoassinado).

## Operação
```bash
bash deploy/termux/cv.sh status | start | stop | restart | health
bash deploy/termux/cv.sh logs cv-api          # cv-redis | cv-mediamtx | cv-api | cv-worker | cv-gateway
```
Logs ficam em `$PREFIX/var/log/sv/<serviço>/current`. Gravações, backups e certificados em `~/central-vision-data`
(altere com `CV_DATA=... install.sh` antes da primeira instalação, ou `RECORDINGS_PATH` no `.env.termux`).

Para atualizar, rode `push-from-pc.sh` de novo (mantém `.env.termux` e os dados).

## Cuidados específicos do Android
- Mantenha `termux-wake-lock` ativo e a otimização de bateria desligada para o Termux (o `start.sh` atual já faz o wake lock).
- Android 12+ mata processos filhos de apps (phantom process killer). O MediaMTX, o ffmpeg de transcodificação e o de
  movimento contam como filhos: desative a restrição em *Opções do desenvolvedor → Desativar restrições de processos
  filhos* ou via `adb shell settings put global settings_enable_monitor_phantom_procs false`.
- **Transcodificação H.265→H.264 e detecção de movimento no servidor** usam CPU do celular. Prefira câmeras H.264,
  sub-stream para movimento e poucas câmeras (veja `docker-compose.lowmem.yml` para a mesma ideia no Docker).
- Armazenamento interno: 79 GB livres. Defina limites em Configurações › Armazenamento para o disco não encher.
- A porta 8189 (UDP/TCP) precisa estar acessível na LAN para o WebRTC; o RTSP (8554) fica só em loopback.

## Validado no M53 (24/11/2026)
Smoke test 10/10 (saúde de banco/cache/streaming/worker, login, bloqueio por tentativas), câmera RTSP simulada online
(H.264 + AAC), captura de imagem via ffmpeg, HLS pelo nginx com token, gravação manual com indexação dos segmentos.
**Não validado**: reprodução WebRTC em navegador, câmeras físicas, transcodificação H.265, PTZ/ONVIF, e-mail/Telegram.

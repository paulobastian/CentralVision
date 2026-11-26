#!/data/data/com.termux/files/usr/bin/bash
# Central Vision — instalação nativa no Termux (Android, sem Docker).
# Uso (dentro de ~/central-vision no celular):  bash deploy/termux/install.sh [--host=IP] [--https-port=8443] [--http-port=8088]
# Idempotente: pode ser executado de novo para atualizar dependências, configuração do nginx e serviços.
set -euo pipefail

APP="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${CV_DATA:-$HOME/central-vision-data}"
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
SVDIR="${SVDIR:-$PREFIX/var/service}"
ENV_FILE="$APP/.env.termux"

HOST=""; HTTPS_PORT=8443; HTTP_PORT=8088; API_PORT=3100; REDIS_PORT=6390
for arg in "$@"; do
  case "$arg" in
    --host=*) HOST="${arg#*=}" ;;
    --https-port=*) HTTPS_PORT="${arg#*=}" ;;
    --http-port=*) HTTP_PORT="${arg#*=}" ;;
    --api-port=*) API_PORT="${arg#*=}" ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $arg" >&2; exit 1 ;;
  esac
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mErro:\033[0m %s\n' "$*" >&2; exit 1; }

[ -d "$PREFIX/bin" ] && command -v pkg >/dev/null || fail "Este instalador é para o Termux."
[ -f "$APP/apps/server/dist/api.js" ] || fail "apps/server/dist não encontrado. No PC rode 'npm run build' e envie o projeto (deploy/termux/push-from-pc.sh)."
[ -f "$APP/apps/web/dist/index.html" ] || fail "apps/web/dist não encontrado. No PC rode 'npm run build' e envie o projeto."

info "Instalando pacotes do Termux"
pkg install -y nodejs ffmpeg redis mediamtx nginx openssl openssl-tool curl postgresql python make clang cloudflared >/dev/null
[ -d "$SVDIR" ] || fail "Serviços do Termux não encontrados ($SVDIR). Instale: pkg install termux-services  e reabra o Termux."
ps -eo args 2>/dev/null | grep -q "[r]unsvdir" || fail "runsvdir não está em execução (termux-services). Reinicie o Termux."

info "Instalando dependências do servidor (compila o argon2 nativo; pode levar 1-2 min)"
mkdir -p "$HOME/.gyp"
# O node-gyp no Android exige esta variável (usada no binding.gyp do argon2).
printf '{\n  "variables": { "android_ndk_path": "" }\n}\n' > "$HOME/.gyp/include.gypi"
(cd "$APP" && GYP_DEFINES="android_ndk_path=" npm ci --omit=dev --no-audit --no-fund -w apps/server)

mkdir -p "$DATA"/{recordings,backups,certs,logs,redis,run/tmp}
chmod 700 "$DATA"

if [ ! -f "$ENV_FILE" ]; then
  info "Gerando $ENV_FILE com segredos aleatórios"
  [ -n "$HOST" ] || HOST="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1 || true)"
  [ -n "$HOST" ] || fail "Não consegui descobrir o IP do celular; informe com --host=IP."
  node "$APP/scripts/setup.mjs" --output="$ENV_FILE" --host="$HOST" --httpsPort="$HTTPS_PORT" --httpPort="$HTTP_PORT" >/dev/null
  # shellcheck disable=SC1090
  get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
  PGPW="$(get POSTGRES_PASSWORD)"; RDPW="$(get REDIS_PASSWORD)"
  cat >> "$ENV_FILE" <<ENV

# ---- Termux (sobrescreve os valores de Docker acima; vale o último) ----
API_HOST=127.0.0.1
API_PORT=$API_PORT
REDIS_PORT=$REDIS_PORT
DATABASE_URL=postgres://$(get POSTGRES_USER):$PGPW@127.0.0.1:5432/$(get POSTGRES_DB)
REDIS_URL=redis://:$RDPW@127.0.0.1:$REDIS_PORT/0
MEDIAMTX_API_URL=http://127.0.0.1:9997
MEDIAMTX_PLAYBACK_URL=http://127.0.0.1:9996
MEDIAMTX_RTSP_URL=rtsp://127.0.0.1:8554
RECORDINGS_PATH=$DATA/recordings
RECORDINGS_PATH_IN_MEDIAMTX=$DATA/recordings
BACKUPS_PATH=$DATA/backups
HEARTBEAT_FILE=$PREFIX/tmp/cv-heartbeat
DB_POOL_MAX=8
NODE_OPTIONS=--max-old-space-size=384
ENV
  chmod 600 "$ENV_FILE"
  CREATED_ENV=1
else
  info "$ENV_FILE já existe — mantido"
  CREATED_ENV=0
fi

set -a; . "$ENV_FILE"; set +a

info "Preparando o banco no PostgreSQL do Termux"
pg_isready -q || fail "PostgreSQL não está em execução (pg_ctl -D \$PREFIX/var/lib/postgresql start)."
if [ "$(psql -d postgres -Atc "select 1 from pg_roles where rolname='$POSTGRES_USER'")" != 1 ]; then
  psql -d postgres -qc "create role $POSTGRES_USER login password '$POSTGRES_PASSWORD'"
else
  psql -d postgres -qc "alter role $POSTGRES_USER password '$POSTGRES_PASSWORD'"
fi
[ "$(psql -d postgres -Atc "select 1 from pg_database where datname='$POSTGRES_DB'")" = 1 ] \
  || psql -d postgres -qc "create database $POSTGRES_DB owner $POSTGRES_USER"

if [ ! -s "$DATA/certs/server.crt" ]; then
  info "Gerando certificado TLS autoassinado para $PUBLIC_HOST"
  case "$PUBLIC_HOST" in *[!0-9.]*) SAN="DNS:$PUBLIC_HOST,DNS:localhost,IP:127.0.0.1" ;; *) SAN="IP:$PUBLIC_HOST,DNS:localhost,IP:127.0.0.1" ;; esac
  openssl req -x509 -nodes -newkey rsa:2048 -days 825 -keyout "$DATA/certs/server.key" -out "$DATA/certs/server.crt" \
    -subj "/CN=$PUBLIC_HOST/O=Central Vision" -addext "subjectAltName=$SAN" >/dev/null 2>&1
  chmod 600 "$DATA/certs/server.key"
fi

info "Configurando nginx e serviços"
sed -e "s#@APP@#$APP#g" -e "s#@DATA@#$DATA#g" -e "s#@PREFIX@#$PREFIX#g" \
    -e "s#@API_PORT@#$API_PORT#g" -e "s#@HTTPS_PORT@#$HTTPS_PORT#g" -e "s#@HTTP_PORT@#$HTTP_PORT#g" \
    "$APP/deploy/termux/nginx.conf.tpl" > "$DATA/run/nginx.conf"
sed -i 's/\r$//' "$APP"/deploy/nginx/*.conf "$APP"/deploy/termux/*.conf "$APP"/deploy/termux/services/*/run "$APP"/deploy/termux/cv.sh
nginx -t -c "$DATA/run/nginx.conf" >/dev/null 2>"$DATA/logs/nginx-test.log" || { cat "$DATA/logs/nginx-test.log"; fail "Configuração do nginx inválida."; }

for svc in cv-redis cv-mediamtx cv-api cv-worker cv-gateway cv-cloudflare; do
  d="$SVDIR/$svc"
  mkdir -p "$d/log"
  sed -e "s#@APP@#$APP#g" -e "s#@DATA@#$DATA#g" "$APP/deploy/termux/services/$svc/run" > "$d/run"
  chmod +x "$d/run"
  ln -sfn "$PREFIX/share/termux-services/svlogger" "$d/log/run"
done
chmod +x "$APP/deploy/termux/cv.sh"

info "Aguardando os serviços subirem (o runit detecta novos serviços em até 5 s)"
for _ in $(seq 1 40); do
  curl -fs "http://127.0.0.1:$API_PORT/api/health/live" >/dev/null 2>&1 && break
  sleep 3
done
curl -fs "http://127.0.0.1:$API_PORT/api/health/live" >/dev/null 2>&1 || fail "A API não respondeu. Veja: bash deploy/termux/cv.sh logs cv-api"

echo
info "Central Vision instalado: $PUBLIC_URL"
if [ "$CREATED_ENV" = 1 ]; then
  echo "    Usuário inicial: $INITIAL_ADMIN_USERNAME"
  echo "    Senha inicial:   $INITIAL_ADMIN_PASSWORD  (troca obrigatória no primeiro acesso)"
  echo "    Guarde uma cópia do arquivo $ENV_FILE (contém a chave de criptografia)."
fi
echo "    Controle: bash deploy/termux/cv.sh status|start|stop|restart|logs"

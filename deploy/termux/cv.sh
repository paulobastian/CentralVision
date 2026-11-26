#!/data/data/com.termux/files/usr/bin/bash
# Controle dos serviços do Central Vision no Termux.
# Uso: cv.sh status | start | stop | restart | logs [serviço] | url | health
SERVICES=(cv-redis cv-mediamtx cv-api cv-worker cv-gateway cv-cloudflare)
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
APP="$(cd "$(dirname "$0")/../.." && pwd)"
export SVDIR="${SVDIR:-$PREFIX/var/service}"
cmd="${1:-status}"; shift || true
case "$cmd" in
  status) for s in "${SERVICES[@]}"; do sv status "$s"; done ;;
  start|stop|restart) for s in "${SERVICES[@]}"; do sv "$cmd" "$s"; done ;;
  logs)
    s="${1:-cv-api}"
    tail -n "${2:-80}" -F "$PREFIX/var/log/sv/$s/current" ;;
  url)
    grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$PREFIX/var/log/sv/cv-cloudflare/current" | tail -1 ;;
  health)
    set -a; . "$APP/.env.termux"; set +a
    curl -fs "http://127.0.0.1:$API_PORT/api/health/live"; echo ;;
  *) sed -n '2,3p' "$0"; exit 1 ;;
esac

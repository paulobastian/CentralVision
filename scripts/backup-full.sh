#!/usr/bin/env bash
# Backup completo: dump do PostgreSQL, cópia do .env e (opcional) gravações.
# Uso: ./scripts/backup-full.sh [--with-recordings] [--output=DIRETORIO]
set -euo pipefail
cd "$(dirname "$0")/.."

WITH_RECORDINGS=0
OUT_ROOT="./backups-full"
for arg in "$@"; do
  case "$arg" in
    --with-recordings) WITH_RECORDINGS=1 ;;
    --output=*) OUT_ROOT="${arg#*=}" ;;
    *) echo "Opção desconhecida: $arg" >&2; exit 1 ;;
  esac
done

set -a; . ./.env; set +a
DEST="${OUT_ROOT}/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DEST"
chmod 700 "$OUT_ROOT" "$DEST"

echo "==> Banco de dados"
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-central_vision}" -d "${POSTGRES_DB:-central_vision}" --clean --if-exists --no-owner | gzip > "$DEST/database.sql.gz"

echo "==> Configuração (.env) — contém segredos, proteja este arquivo"
cp .env "$DEST/env.backup"
chmod 600 "$DEST/env.backup"

if [ "$WITH_RECORDINGS" = 1 ]; then
  echo "==> Gravações (pode ser grande)"
  docker compose exec -T worker tar -C /recordings -cf - . > "$DEST/recordings.tar"
fi

echo "Backup salvo em $DEST"
ls -lh "$DEST"

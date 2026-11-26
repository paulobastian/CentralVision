#!/usr/bin/env bash
# Restaura um backup feito por backup-full.sh.
# Uso: ./scripts/restore-full.sh ./backups-full/AAAAMMDD-HHMMSS [--restore-env]
set -euo pipefail
cd "$(dirname "$0")/.."

SRC="${1:-}"
[ -n "$SRC" ] && [ -f "$SRC/database.sql.gz" ] || { echo "Informe o diretório do backup (contendo database.sql.gz)" >&2; exit 1; }

read -r -p "Isto substitui o banco atual por $SRC. Digite RESTAURAR para continuar: " answer
[ "$answer" = "RESTAURAR" ] || { echo "Cancelado."; exit 1; }

if [ "${2:-}" = "--restore-env" ]; then
  cp .env ".env.before-restore.$(date +%s)"
  cp "$SRC/env.backup" .env
  echo "==> .env restaurado (o anterior foi preservado)"
fi

set -a; . ./.env; set +a

echo "==> Parando serviços da aplicação"
docker compose stop gateway worker api

echo "==> Restaurando banco"
docker compose up -d postgres
until docker compose exec -T postgres pg_isready -U "${POSTGRES_USER:-central_vision}" >/dev/null 2>&1; do sleep 2; done
gunzip -c "$SRC/database.sql.gz" | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U "${POSTGRES_USER:-central_vision}" -d "${POSTGRES_DB:-central_vision}"

if [ -f "$SRC/recordings.tar" ]; then
  echo "==> Restaurando gravações"
  docker compose run --rm -T --no-deps --entrypoint "" -v "$(realpath "$SRC")":/backup worker tar -C /recordings -xf /backup/recordings.tar
fi

echo "==> Iniciando serviços"
docker compose up -d
echo "Restauração concluída."

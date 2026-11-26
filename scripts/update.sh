#!/usr/bin/env bash
# Central Vision — atualização: backup do banco, novo código, rebuild e reinício.
set -euo pipefail
cd "$(dirname "$0")/.."

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

info "Backup completo do banco antes de atualizar"
bash scripts/backup-full.sh

if [ -d .git ]; then
  info "Baixando a nova versão"
  git pull --ff-only
fi

COMPOSE=(docker compose -f docker-compose.yml)
if docker compose -f docker-compose.yml -f docker-compose.demo.yml ps --services 2>/dev/null | grep -q camsim; then
  COMPOSE+=(-f docker-compose.demo.yml)
fi

info "Reconstruindo imagens"
"${COMPOSE[@]}" build --pull

info "Reiniciando serviços (migrações do banco rodam automaticamente)"
"${COMPOSE[@]}" up -d --remove-orphans

info "Atualização concluída. Verifique: ${COMPOSE[*]} ps"

#!/usr/bin/env bash
# Central Vision — instalação (Linux/macOS)
# Uso: ./scripts/install.sh [--demo] [--host=IP_OU_HOSTNAME] [--https-port=443] [--http-port=80]
set -euo pipefail

cd "$(dirname "$0")/.."

DEMO=0
SETUP_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --demo) DEMO=1 ;;
    --host=*) SETUP_ARGS+=("--host=${arg#*=}") ;;
    --https-port=*) SETUP_ARGS+=("--httpsPort=${arg#*=}") ;;
    --http-port=*) SETUP_ARGS+=("--httpPort=${arg#*=}") ;;
    -h|--help)
      sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $arg" >&2; exit 1 ;;
  esac
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mErro:\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || fail "Docker não encontrado. Instale: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 não encontrado (comando 'docker compose')."
docker info >/dev/null 2>&1 || fail "O Docker não está em execução ou o usuário não tem permissão (adicione-o ao grupo docker)."

if [ ! -f .env ]; then
  info "Gerando .env com segredos aleatórios"
  if command -v node >/dev/null; then
    node scripts/setup.mjs "${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"}"
  else
    docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/w -w /w --network host node:24-alpine node scripts/setup.mjs "${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"}"
  fi
  chmod 600 .env
else
  info ".env já existe — mantido"
fi

COMPOSE=(docker compose -f docker-compose.yml)
[ "$DEMO" = 1 ] && COMPOSE+=(-f docker-compose.demo.yml)

info "Construindo imagens (a primeira vez pode levar alguns minutos)"
"${COMPOSE[@]}" build

info "Iniciando serviços"
"${COMPOSE[@]}" up -d

info "Aguardando a API ficar saudável"
for _ in $(seq 1 60); do
  status=$("${COMPOSE[@]}" ps api --format '{{.Health}}' 2>/dev/null || true)
  [ "$status" = "healthy" ] && break
  sleep 3
done
[ "${status:-}" = "healthy" ] || fail "A API não ficou saudável. Veja: docker compose logs api"

PUBLIC_URL=$(grep -E '^PUBLIC_URL=' .env | cut -d= -f2-)
echo
info "Central Vision instalado: ${PUBLIC_URL}"
echo "    Usuário inicial: $(grep -E '^INITIAL_ADMIN_USERNAME=' .env | cut -d= -f2- || echo admin)"
echo "    Senha inicial:   $(grep -E '^INITIAL_ADMIN_PASSWORD=' .env | cut -d= -f2-)  (troca obrigatória no primeiro acesso)"
if [ "$DEMO" = 1 ]; then
  sleep 5
  echo "    Demonstração:    $("${COMPOSE[@]}" logs seed 2>/dev/null | grep -o 'Usuários.*' | tail -1)"
fi
echo
echo "    Guarde uma cópia segura do arquivo .env (contém a chave de criptografia)."
echo "    O certificado HTTPS inicial é autoassinado — veja docs/INSTALACAO.md para usar um certificado confiável."

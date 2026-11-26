#!/usr/bin/env bash
# Compila no PC e envia o projeto para o celular (Termux), reinstalando/reiniciando os serviços.
# Uso (na raiz do projeto, Git Bash/WSL/Linux): bash deploy/termux/push-from-pc.sh [usuario@ip] [porta-ssh]
# Padrão: u0_a340@192.168.0.147 porta 8022 (M53).
set -euo pipefail
cd "$(dirname "$0")/../.."
TARGET="${1:-u0_a340@192.168.0.147}"; PORT="${2:-8022}"
npm run build
tar --exclude=node_modules --exclude=.git --exclude=.env --exclude=.env.termux --exclude=apps/server/test -czf /tmp/cv.tgz .
scp -q -P "$PORT" /tmp/cv.tgz "$TARGET:cv.tgz"
ssh -p "$PORT" "$TARGET" 'mkdir -p ~/central-vision && tar -xzf ~/cv.tgz -C ~/central-vision && rm ~/cv.tgz && cd ~/central-vision && bash deploy/termux/install.sh && bash deploy/termux/cv.sh restart'

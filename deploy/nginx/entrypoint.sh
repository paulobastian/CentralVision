#!/bin/sh
set -eu

CERT_DIR=/etc/nginx/certs
if [ ! -s "$CERT_DIR/server.crt" ] || [ ! -s "$CERT_DIR/server.key" ]; then
  echo "[gateway] Certificado TLS não encontrado — gerando certificado autoassinado para ${TLS_HOSTNAME:-localhost}"
  mkdir -p "$CERT_DIR"
  case "${TLS_HOSTNAME:-localhost}" in
    *[!0-9.]*) SAN="DNS:${TLS_HOSTNAME:-localhost},DNS:localhost,IP:127.0.0.1" ;;
    *) SAN="IP:${TLS_HOSTNAME},DNS:localhost,IP:127.0.0.1" ;;
  esac
  openssl req -x509 -nodes -newkey rsa:2048 -days 825 \
    -keyout "$CERT_DIR/server.key" -out "$CERT_DIR/server.crt" \
    -subj "/CN=${TLS_HOSTNAME:-localhost}/O=Central Vision" \
    -addext "subjectAltName=$SAN" >/dev/null 2>&1
  chmod 600 "$CERT_DIR/server.key"
fi

if [ "${HTTPS_PORT:-443}" = "443" ]; then SUFFIX=""; else SUFFIX=":${HTTPS_PORT}"; fi
sed -i "s#__HTTPS_PORT_SUFFIX__#${SUFFIX}#g" /etc/nginx/nginx.conf

exec nginx -g 'daemon off;'

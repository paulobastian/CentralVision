# syntax=docker/dockerfile:1.7
# Static assets are architecture independent: always build them natively.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM nginx:1.27-alpine
RUN apk add --no-cache openssl
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/security-headers.conf deploy/nginx/security-headers-docs.conf deploy/nginx/proxy-api.conf /etc/nginx/
COPY deploy/nginx/entrypoint.sh /entrypoint.sh
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
# Normalizes line endings in case the repository was checked out on Windows with CRLF.
RUN sed -i 's/\r$//' /entrypoint.sh /etc/nginx/nginx.conf && chmod +x /entrypoint.sh
EXPOSE 80 443
ENTRYPOINT ["/entrypoint.sh"]

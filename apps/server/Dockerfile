# syntax=docker/dockerfile:1.7
# The build stage runs on the build machine's architecture: the output is plain JavaScript and the only
# native dependency (argon2) ships prebuilt binaries for every platform, so cross-builds stay fast.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/server apps/server
RUN npm run build -w apps/server \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
 && mkdir -p apps/server/node_modules

# Node 22 LTS: the newest line with official images for amd64, arm64 and 32-bit ARM (armv7).
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/drizzle ./apps/server/drizzle
WORKDIR /app/apps/server
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/api.js"]

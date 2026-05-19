# syntax=docker/dockerfile:1.7
# ---- builder ----
FROM node:20-alpine AS builder
WORKDIR /workspace

# Build the shared contracts package first so its dist/ exists when
# the backend resolves `file:../../packages/contracts`.
COPY packages/contracts/package.json packages/contracts/tsconfig.json packages/contracts/
COPY packages/contracts/src packages/contracts/src
RUN npm --prefix /workspace/packages/contracts install --no-audit --no-fund \
 && npm --prefix /workspace/packages/contracts run build

# Install backend deps once contracts is built.
# better-sqlite3 ships musl prebuilds for node 20; on the off-chance the
# prebuild is missing we install a virtual build chain and tear it down
# in the same layer so the builder image stays small.
COPY apps/backend/package.json apps/backend/tsconfig.json apps/backend/
WORKDIR /workspace/apps/backend
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
 && npm install --no-audit --no-fund \
 && apk del .build-deps

COPY apps/backend/src ./src
RUN npm run build

# ---- runtime ----
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup -S labz && adduser -S labz -G labz \
 && apk add --no-cache wget \
 # ADR-0018: Puppeteer drives a real Chromium for the apply flow.
 # Use the system-installed Chromium (the npm dep skips download).
 && apk add --no-cache \
      chromium \
      nss \
      freetype \
      harfbuzz \
      ca-certificates \
      ttf-freefont

# Point Puppeteer at the system Chromium and skip its own download.
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser

COPY --from=builder /workspace/apps/backend/package.json /app/apps/backend/package.json
COPY --from=builder /workspace/apps/backend/dist /app/apps/backend/dist
COPY --from=builder /workspace/apps/backend/node_modules /app/apps/backend/node_modules

# Pre-create the token-store dir with labz ownership + 0700. A named
# volume mounted here will inherit these perms on first mount; without
# this the volume initializes root-owned and the non-root runtime user
# cannot write google-tokens.json.
RUN mkdir -p /app/apps/backend/data \
 && chown labz:labz /app/apps/backend/data \
 && chmod 0700 /app/apps/backend/data

WORKDIR /app/apps/backend
USER labz

EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health >/dev/null 2>&1 || exit 1

CMD ["node", "dist/server.js"]

# syntax=docker/dockerfile:1.7
# Dev-mode container — Vite serves the app with HMR. A production
# build path (static assets + nginx) is intentionally out of scope
# for the foundation slice; that lands when a deploy ADR fixes the
# hosting target.
FROM node:20-alpine
WORKDIR /workspace

# Install the shared contracts package next to the frontend so the
# local-path dependency resolves at install time.
COPY packages/contracts/package.json packages/contracts/tsconfig.json packages/contracts/
COPY packages/contracts/src packages/contracts/src
RUN npm --prefix /workspace/packages/contracts install --no-audit --no-fund \
 && npm --prefix /workspace/packages/contracts run build

COPY apps/frontend/package.json apps/frontend/tsconfig.json apps/frontend/vite.config.ts apps/frontend/index.html apps/frontend/
WORKDIR /workspace/apps/frontend
RUN npm install --no-audit --no-fund

COPY apps/frontend/src ./src

EXPOSE 5173
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5173/ >/dev/null 2>&1 || exit 1

CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

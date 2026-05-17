/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backendProxyTarget =
  process.env.VITE_PROXY_BACKEND_URL ??
  process.env.VITE_BACKEND_URL ??
  "http://backend:4000";

export default defineConfig({
  plugins: [react()],
  // Vitest config — happy path: pure-function tests don't need a DOM,
  // a handful of context/component tests opt into jsdom via a doc
  // comment at the top of the file (`@vitest-environment jsdom`).
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    proxy: {
      // Forward API calls to the backend container. The browser hits
      // the dev server on :5173 and never talks to a third-party
      // directly — see apps/frontend/CLAUDE.md §2.
      "/api": {
        target: backendProxyTarget,
        changeOrigin: true,
      },
      "/health": {
        target: backendProxyTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
  },
});

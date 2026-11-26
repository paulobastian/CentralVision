import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the SPA runs on Vite and proxies API/streaming calls to the HTTPS gateway.
const gateway = process.env.CV_GATEWAY_URL ?? "https://localhost:8443";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api/realtime/ws": { target: gateway, ws: true, secure: false, changeOrigin: false },
      "/api": { target: gateway, secure: false, changeOrigin: false },
      "/live": { target: gateway, secure: false },
      "/hls": { target: gateway, secure: false },
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  test: {
    environment: "node",
  },
} as Parameters<typeof defineConfig>[0]);

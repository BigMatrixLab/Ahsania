/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Local `npm run dev` (when VITE_API_BASE_URL is unset) proxies /api to the capture server.
  server: { proxy: { "/api": "http://127.0.0.1:8099" } },
  // `npm run build && npx vite preview --host` serves the built app (proxying /api too) behind a tunnel.
  preview: {
    proxy: { "/api": "http://127.0.0.1:8099" },
    allowedHosts: [".ngrok-free.app", ".ngrok-free.dev", ".ngrok.app", "ahsania.big-matrix.com", ".big-matrix.com"],
  },
  test: { include: ["src/**/*.test.{ts,tsx}"], environment: "node" },
});

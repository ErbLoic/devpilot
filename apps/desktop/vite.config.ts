/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Configuration recommandée par Tauri 2 : port fixe, pas d'écran effacé.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
  build: { target: "es2021", sourcemap: false, chunkSizeWarningLimit: 1500 },
});

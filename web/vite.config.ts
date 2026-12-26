import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The desktop panel's modules come with Herdr.
  test: { alias: { herdr: fileURLToPath(new URL("./src/lib/herdr.mock.ts", import.meta.url)) } },
  server: {
    // Same host as the bridge, so that its login cookie works here too.
    host: "127.0.0.1",
    // The bridge only takes WebSockets from its own page, which it knows by the unchanged host.
    proxy: { "/api": { target: process.env.BRIDGE_URL ?? "http://127.0.0.1:8787", ws: true, changeOrigin: false } },
  },
});

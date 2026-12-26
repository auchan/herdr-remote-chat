import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Same host as the bridge, so that its login cookie works here too.
    host: "127.0.0.1",
    proxy: { "/api": process.env.BRIDGE_URL ?? "http://127.0.0.1:8787" },
  },
});

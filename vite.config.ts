import { defineConfig } from "vite";

export default defineConfig({
  // Three.js alone is ~600 kB minified; a single chunk is fine for this app.
  build: { chunkSizeWarningLimit: 1000 },
  test: { include: ["test/**/*.test.ts"] },
});

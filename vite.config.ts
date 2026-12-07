import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths, so the built site runs from any folder: GitHub Pages serves it at /<repo>/.
  base: "./",
  // Three.js alone is ~600 kB minified; a single chunk is fine for this app.
  build: { chunkSizeWarningLimit: 1000 },
  test: { include: ["test/**/*.test.ts"] },
});

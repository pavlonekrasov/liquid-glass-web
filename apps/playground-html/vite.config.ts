import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 3175,
  },
  preview: {
    host: "127.0.0.1",
    port: 3175,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    // Keep CSS Color 4 float alphas intact (esbuild cssMinify quantizes `rgb(... / 0.94)` to
    // `#fffffff0` = 240/255 = 0.94118, which shifts glyph edges by up to Δ 3 on Display-P3).
    cssMinify: false,
  },
});

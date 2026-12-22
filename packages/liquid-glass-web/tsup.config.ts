import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Options } from "tsup";

type Plugin = NonNullable<Options["esbuildPlugins"]>[number];

/**
 * `import source from "./entry.ts?worker-source"` gives `entry.ts` bundled into one classic-worker
 * script, as a string: the Tier 2 render worker starts from a Blob URL made of it, so apps need no
 * bundler support for workers and no extra file to serve.
 */
const workerSource: Plugin = {
  name: "worker-source",
  setup(build) {
    build.onResolve({ filter: /\?worker-source$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.replace(/\?worker-source$/, "")),
      namespace: "worker-source",
    }));
    build.onLoad({ filter: /.*/, namespace: "worker-source" }, async (args) => {
      const result = await build.esbuild.build({
        entryPoints: [args.path],
        bundle: true,
        write: false,
        format: "iife",
        platform: "browser",
        target: "es2020",
        minify: true,
        legalComments: "none",
      });
      const code = result.outputFiles[0].text;
      return {
        contents: `export default ${JSON.stringify(code)};`,
        loader: "js",
        watchFiles: Object.keys(result.metafile?.inputs ?? {}),
      };
    });
  },
};

// No config sets `clean`: the three build at once into the same `dist`, and a cleaning config's dts
// worker deletes every `**/*.d.{ts,cts}` under it at its rollup buildStart, including a sibling's
// .d.ts already written (core's, under load). The `build` script empties `dist` before tsup instead.
// Guarded by tests/build-clean-contract.test.mjs.
export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
    },
    format: ["esm"],
    splitting: true,
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["react", "react-dom", "motion", "motion/react"],
    esbuildPlugins: [workerSource],
    banner: {
      js: '"use client";',
    },
    esbuildOptions(options) {
      options.jsx = "automatic";
    },
  },
  {
    entry: {
      index: "src/index.ts",
    },
    format: ["cjs"],
    splitting: false,
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["react", "react-dom", "motion", "motion/react"],
    esbuildPlugins: [workerSource],
    banner: {
      js: '"use client";',
    },
    esbuildOptions(options) {
      options.jsx = "automatic";
    },
  },
  {
    entry: {
      "controllers/index": "src/controllers/index.ts",
    },
    format: ["esm"],
    splitting: true,
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["react", "react-dom", "motion", "motion/react"],
    esbuildPlugins: [workerSource],
  },
  {
    entry: {
      "controllers/index": "src/controllers/index.ts",
    },
    format: ["cjs"],
    splitting: false,
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["react", "react-dom", "motion", "motion/react"],
    esbuildPlugins: [workerSource],
  },
  {
    entry: {
      "core/index": "src/core/index.ts",
    },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: false,
    onSuccess: async () => {
      mkdirSync(path.resolve("dist"), { recursive: true });
      copyFileSync(
        path.resolve("src/styles/styles.css"),
        path.resolve("dist/styles.css"),
      );
    },
  },
]);

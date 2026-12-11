// Child process for the controllers purity gate: imports every module path given on the command line
// in plain Node, with no `window`, `document` or `navigator`, and prints one JSON line of results.
// A module that touches the DOM at import time (SSR: Nuxt, SvelteKit, Angular Universal, Next) throws.
import { createRequire, register } from "node:module";
import { pathToFileURL } from "node:url";

register(new URL("./worker-source-stub-loader.mjs", import.meta.url));

// Node 21+ defines a `navigator` global; drop it so a module that reads it at import time fails here.
delete globalThis.navigator;

const require = createRequire(import.meta.url);
const results = [];
for (const file of process.argv.slice(2)) {
  const env = {
    window: typeof globalThis.window,
    document: typeof globalThis.document,
    navigator: typeof globalThis.navigator,
  };
  try {
    const mod = file.endsWith(".cjs") ? require(file) : await import(pathToFileURL(file).href);
    results.push({ file, env, ok: true, exports: Object.keys(mod).sort() });
  } catch (error) {
    results.push({ file, env, ok: false, error: String(error?.stack ?? error) });
  }
}
process.stdout.write(`${JSON.stringify(results)}\n`);

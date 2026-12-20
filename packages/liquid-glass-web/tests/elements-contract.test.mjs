// Phase F-2.1 (Layer F, L3 Web Components): `./elements` packaging, G-F5 purity, R1 SSR safety,
// R2 `:not(:defined)` frost CSS contract, and G-F2 normaliser self-tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { normalizeParityHtml, unwrapTransparentHosts } from "./helpers/dom-parity.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(pkgRoot, rel), "utf8");
const pkg = JSON.parse(read("package.json"));
const require = createRequire(import.meta.url);

const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));
const ELEMENTS_DIST = ["dist/elements/index.js", "dist/elements/index.cjs"];
const ELEMENTS_SRC_DIR = path.join(pkgRoot, "src/elements");

function loadEsbuild() {
  const tsupEntry = require.resolve("tsup");
  return createRequire(tsupEntry)("esbuild");
}

const REACT_SPECIFIER = /^(react|react-dom|scheduler)(\/|$)|^framer-motion(?!\/dom$)(\/|$)|^motion\/react(\/|$)/;
const REACT_PATH = /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]|[\\/]motion[\\/]dist[\\/].*react/;

async function reactReach(entry, plugins = []) {
  const esbuild = loadEsbuild();
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: "browser",
    format: "esm",
    logLevel: "silent",
    plugins,
  });
  const inputs = Object.keys(result.metafile.inputs);
  const specifiers = Object.values(result.metafile.inputs).flatMap((input) =>
    input.imports.map((imp) => imp.original ?? imp.path),
  );
  return {
    inputs,
    reactInputs: inputs.filter((p) => REACT_PATH.test(p)),
    reactSpecifiers: specifiers.filter((s) => REACT_SPECIFIER.test(s)),
  };
}

const stubWorkerSource = {
  name: "stub-worker-source",
  setup(build) {
    build.onResolve({ filter: /\?worker-source$/ }, (args) => ({ path: args.path, namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export default "";', loader: "js" }));
  },
};

function importWithoutDom(files, callDefine = false) {
  const script = `
    import { createRequire, register } from "node:module";
    import { pathToFileURL } from "node:url";
    register(${JSON.stringify(new URL("./helpers/worker-source-stub-loader.mjs", import.meta.url).href)});
    delete globalThis.navigator;
    const require = createRequire(import.meta.url);
    const out = [];
    for (const file of process.argv.slice(1)) {
      const env = {
        window: typeof globalThis.window,
        document: typeof globalThis.document,
        navigator: typeof globalThis.navigator,
        HTMLElement: typeof globalThis.HTMLElement,
        customElements: typeof globalThis.customElements,
      };
      try {
        const mod = file.endsWith(".cjs") ? require(file) : await import(pathToFileURL(file).href);
        let defineOk = true;
        if (${callDefine ? "true" : "false"} && typeof mod.defineLiquidGlassElements === "function") {
          mod.defineLiquidGlassElements();
        }
        out.push({ file, env, ok: true, defineOk, exports: Object.keys(mod).sort() });
      } catch (err) {
        out.push({ file, env, ok: false, error: String(err?.stack ?? err) });
      }
    }
    process.stdout.write(JSON.stringify(out) + "\\n");
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, ...files], {
    encoding: "utf8",
    cwd: pkgRoot,
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout.trim().split("\n").at(-1));
}

test("package.json exposes ./elements for import, require and types", () => {
  assert.deepEqual(pkg.exports["./elements"], {
    import: {
      types: "./dist/elements/index.d.ts",
      default: "./dist/elements/index.js",
    },
    require: {
      types: "./dist/elements/index.d.cts",
      default: "./dist/elements/index.cjs",
    },
  });
});

test("G-F5: the elements source graph reaches no React module", async () => {
  const entry = path.join(ELEMENTS_SRC_DIR, "index.ts");
  assert.ok(existsSync(entry), "src/elements/index.ts is the ./elements entry");
  const reach = await reactReach(entry, [stubWorkerSource]);
  assert.deepEqual(reach.reactSpecifiers, [], "no import of react, react-dom, scheduler or motion/react");
  assert.deepEqual(reach.reactInputs, [], "no React module in the elements bundle");
  assert.deepEqual(
    reach.inputs.filter((p) => p.endsWith(".tsx")),
    [],
    "no .tsx module (React components) in the elements graph",
  );
});

test("G-F5: built dist/elements resolves 0 modules from react, react-dom, scheduler or motion/react", async (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  for (const rel of ELEMENTS_DIST) {
    const file = path.join(pkgRoot, rel);
    assert.ok(existsSync(file), `${rel} is built`);
    const reach = await reactReach(file);
    assert.deepEqual(reach.reactSpecifiers, [], `${rel} imports no React package`);
    assert.deepEqual(reach.reactInputs, [], `${rel} bundles no React module`);
    assert.equal(read(rel).includes('"use client"'), false, `${rel} is framework-free, so no "use client"`);
  }
  for (const rel of ["dist/elements/index.d.ts", "dist/elements/index.d.cts"]) {
    assert.ok(existsSync(path.join(pkgRoot, rel)), `${rel} is built`);
    assert.doesNotMatch(
      read(rel),
      /from ['"](react|react-dom|scheduler|motion\/react)['"]/,
      `${rel} names no React types`,
    );
  }
});

test("R1: no DOM, HTMLElement or customElements at import time in src/elements/*", () => {
  assert.ok(existsSync(ELEMENTS_SRC_DIR), "src/elements directory exists");
  const files = readdirSync(ELEMENTS_SRC_DIR)
    .filter((name) => /\.ts$/.test(name) && !name.endsWith(".d.ts"))
    .map((name) => path.join(ELEMENTS_SRC_DIR, name));
  assert.ok(files.length >= 4, `found the L3 element modules: ${files.map((f) => path.basename(f)).join(", ")}`);
  for (const result of importWithoutDom(files, true)) {
    assert.deepEqual(result.env, {
      window: "undefined",
      document: "undefined",
      navigator: "undefined",
      HTMLElement: "undefined",
      customElements: "undefined",
    });
    assert.ok(result.ok, `${path.basename(result.file)} threw without DOM:\n${result.error}`);
  }
});

test("R1: built ./elements imports and defineLiquidGlassElements() is safe in bare Node (ESM and CJS)", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm, cjs] = importWithoutDom(
    ELEMENTS_DIST.map((rel) => path.join(pkgRoot, rel)),
    true,
  );
  assert.ok(esm.ok, esm.error);
  assert.ok(cjs.ok, cjs.error);
  assert.deepEqual(esm.exports, cjs.exports, "ESM and CJS export the same names");
  assert.ok(esm.exports.includes("defineLiquidGlassElements"), "./elements exports defineLiquidGlassElements");
  assert.ok(esm.exports.includes("LIQUID_GLASS_ELEMENT_NAMES"), "./elements exports LIQUID_GLASS_ELEMENT_NAMES");
});

test("R2: styles.css defines intentional :not(:defined) frost fallback rules and :defined layout rules for F-2.1 tags", () => {
  const css = read("src/styles/styles.css");
  for (const selector of [
    /lg-stage:not\(:defined\)/,
    /lg-stage-chrome:not\(:defined\)/,
    /lg-container:not\(:defined\)/,
    /lg-surface:not\(:defined\)/,
    /lg-stage:defined/,
    /lg-stage-chrome:defined/,
    /lg-container:defined/,
    /lg-surface:defined/,
  ]) {
    assert.match(css, selector, `styles.css must define ${selector}`);
  }
  const surfaceFallback = /:where\(lg-surface:not\(:defined\)\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(surfaceFallback, /-webkit-backdrop-filter:/, "lg-surface:not(:defined) sets -webkit-backdrop-filter");
  assert.match(surfaceFallback, /(?<!-webkit-)backdrop-filter:/, "lg-surface:not(:defined) sets backdrop-filter");
  assert.match(surfaceFallback, /box-shadow:/, "lg-surface:not(:defined) paints an intentional rim/shadow");
});

test("G-F2 normaliser: sorts attributes, strips generated ids while keeping explicit ids, collapses whitespace", () => {
  const reactSsr =
    '<div class="lgw-container" data-lgw-container="_R_0_"><svg class="lgw-svg-host" aria-hidden="true" focusable="false"><mask id="lgw-union-mask-_R_q_" x="0" y="0" width="0" height="0"><path fill="#fff"/></mask></svg><div class="lgw-container__union" style="display:none" aria-hidden="true"></div></div>';
  const wcDom =
    '<div data-lgw-container="lgwc12" class="lgw-container"> <svg focusable="false" aria-hidden="true" class="lgw-svg-host"><mask width="0" height="0" y="0" x="0" id="lgw-union-mask-lgw-el-4"><path fill="#fff"></path></mask></svg>\n<div aria-hidden="true" style="display: none;" class="lgw-container__union"></div> </div>';
  assert.equal(normalizeParityHtml(wcDom), normalizeParityHtml(reactSsr));

  // Explicit user ids stay untouched.
  const explicitA = normalizeParityHtml('<div class="lgw-container" data-lgw-container="nav"></div>');
  const explicitB = normalizeParityHtml('<div class="lgw-container" data-lgw-container="other"></div>');
  assert.notEqual(explicitA, explicitB);
  assert.match(explicitA, /data-lgw-container="nav"/);

  // Unwrap helper only removes listed transparent host tags.
  assert.equal(
    normalizeParityHtml(unwrapTransparentHosts("<lg-surface><div class=\"lgw-glass-surface\">Hi</div></lg-surface>", ["lg-surface"])),
    normalizeParityHtml('<div class="lgw-glass-surface">Hi</div>'),
  );
});

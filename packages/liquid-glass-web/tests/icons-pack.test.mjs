import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isGlassIconDescriptor, renderGlassIconToString, sanitizeSvgMarkup } from "../src/core/icon.ts";
import { allResolvedToDist, compileSnippetsAgainstDist } from "./helpers/compile-snippets.mjs";

// `@pavlonekrasov/liquid-glass-web/icons`: the site's icon set as GlassIconDescriptor constants, in an entry of
// its own. Importing the main entry must cost nothing for it, and importing one icon must cost one icon.

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = (p) => path.join(pkgRoot, "dist", p);
const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
const require = createRequire(import.meta.url);
const built = existsSync(dist("index.js"));
const skipUnbuilt = built ? false : "dist/ not built yet; run pnpm build:pkg first";

/** Every icon the pack ships: the site's 19 pickable icons plus a filled drawing for the 4 that have one. */
const PACK = [
  "lgwArrowLeft",
  "lgwArrowRight",
  "lgwArrowUpRight",
  "lgwCheck",
  "lgwChevronDown",
  "lgwChevronLeft",
  "lgwChevronRight",
  "lgwClose",
  "lgwCopy",
  "lgwFileText",
  "lgwGrip",
  "lgwHeart",
  "lgwHeartFilled",
  "lgwHome",
  "lgwHomeFilled",
  "lgwLayers",
  "lgwLayersFilled",
  "lgwLensMark",
  "lgwMoon",
  "lgwSearch",
  "lgwStar",
  "lgwStarFilled",
  "lgwSun",
];

test("package.json exports ./icons for import and require, each with its own types", () => {
  assert.deepEqual(pkgJson.exports["./icons"], {
    import: { types: "./dist/icons/index.d.ts", default: "./dist/icons/index.js" },
    require: { types: "./dist/icons/index.d.cts", default: "./dist/icons/index.cjs" },
  });
  // Only CSS has side effects, so every JS entry (./icons included) can be tree-shaken.
  assert.ok(Array.isArray(pkgJson.sideEffects));
  assert.ok(pkgJson.sideEffects.every((p) => p.endsWith(".css")), JSON.stringify(pkgJson.sideEffects));
});

test("src/icons is one plain `export const` per icon, with no imports at run time", () => {
  const src = readFileSync(path.join(pkgRoot, "src/icons/index.ts"), "utf8");
  const consts = [...src.matchAll(/^export const (lgw[A-Za-z]+)\b/gm)].map((m) => m[1]).sort();
  assert.deepEqual(consts, PACK);
  assert.doesNotMatch(src, /^import (?!type )/m, "the pack may import types only");
  assert.doesNotMatch(src, /^export (?!const |type )/m, "nothing but icon constants (and types) is exported");
});

test("built ./icons: ESM and CJS export the same 23 descriptors, with no client boundary", { skip: skipUnbuilt }, async () => {
  for (const f of ["icons/index.js", "icons/index.cjs", "icons/index.d.ts", "icons/index.d.cts"]) {
    assert.ok(existsSync(dist(f)), `dist/${f} missing`);
  }
  const esm = await import(pathToFileURL(dist("icons/index.js")).href);
  const cjs = require(dist("icons/index.cjs"));
  assert.deepEqual(Object.keys(esm).sort(), PACK);
  assert.deepEqual(Object.keys(cjs).sort(), PACK);
  for (const name of PACK) assert.deepEqual(esm[name], cjs[name], name);
  // Plain data: Server Components can import it, so no "use client" directive.
  assert.equal(readFileSync(dist("icons/index.js"), "utf8").includes('"use client"'), false);
  assert.equal(readFileSync(dist("icons/index.cjs"), "utf8").includes('"use client"'), false);
});

test("every pack icon is a safe, canonical SVG drawn in currentColor", async () => {
  const pack = await import("../src/icons/index.ts");
  for (const name of PACK) {
    const icon = pack[name];
    assert.ok(isGlassIconDescriptor(icon), name);
    assert.equal(icon.kind, "svg", name);
    // Canonical: the sanitizer gives back exactly the same markup, so nothing in it was dropped.
    assert.equal(sanitizeSvgMarkup(icon.svg), icon.svg, `${name} is not in sanitised form`);
    assert.match(icon.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24" fill="(none|currentColor)">/, name);
    assert.doesNotMatch(icon.svg, /#[0-9a-f]{3,8}\b|rgb\(|width="\d+" height="\d+">/i, `${name} must not hardcode a colour or a size`);
    assert.doesNotMatch(icon.svg, /\sid=/, `${name} must not carry ids`);
    const html = renderGlassIconToString(icon, { size: 20 });
    assert.match(html, /^<svg [^>]*class="lgw-icon"[^>]*aria-hidden="true" focusable="false">/, name);
  }
  // Filled drawings exist exactly for the icons whose outline has a filled twin.
  for (const name of PACK.filter((n) => n.endsWith("Filled"))) {
    assert.ok(PACK.includes(name.replace(/Filled$/, "")), name);
    assert.match(pack[name].svg, /fill="currentColor" stroke="currentColor"/, `${name} is not filled`);
  }
});

/** esbuild ships with tsup; resolve it from there so the package needs no extra dependency. */
async function esbuild() {
  const fromTsup = createRequire(require.resolve("tsup"));
  return import(pathToFileURL(fromTsup.resolve("esbuild")).href);
}

async function bundle(contents) {
  const { build } = await esbuild();
  const result = await build({
    stdin: { contents, resolveDir: pkgRoot, loader: "js" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    minify: true,
    treeShaking: true,
    metafile: true,
    logLevel: "silent",
    external: ["react", "react-dom", "react/jsx-runtime", "motion", "motion/react"],
  });
  return { code: result.outputFiles[0].text, meta: result.metafile };
}

/** Output bytes that came from files under `dir`, per the esbuild metafile. */
function bytesFrom(meta, dir) {
  let bytes = 0;
  for (const outFile of Object.values(meta.outputs)) {
    for (const [input, info] of Object.entries(outFile.inputs)) {
      if (input.replace(/\\/g, "/").includes(dir)) bytes += info.bytesInOutput;
    }
  }
  return bytes;
}

test("importing the main entry pulls 0 bytes of the icon pack (esbuild metafile)", { skip: skipUnbuilt }, async () => {
  const main = await bundle(`export * from "./dist/index.js";`);
  assert.equal(bytesFrom(main.meta, "dist/icons/"), 0);
  assert.equal(Object.keys(main.meta.inputs).some((f) => f.replace(/\\/g, "/").includes("icons/")), false);
  const core = await bundle(`export * from "./dist/core/index.js";`);
  assert.equal(bytesFrom(core.meta, "dist/icons/"), 0);

  // The built main and /core entries never contain src/icons, by their source maps and by their bytes.
  const home = (await import("../src/icons/index.ts")).lgwHome.svg.match(/ d="([^"]+)"/)[1];
  for (const f of ["index.js", "index.cjs", "core/index.js", "core/index.cjs"]) {
    const map = JSON.parse(readFileSync(dist(`${f}.map`), "utf8"));
    assert.equal(map.sources.some((s) => s.includes("src/icons")), false, `${f} map lists src/icons`);
    assert.equal(readFileSync(dist(f), "utf8").includes(home), false, `${f} holds pack path data`);
  }
  for (const f of readdirSync(dist("."))) {
    if (/^chunk-.*\.(c?js)$/.test(f)) assert.equal(readFileSync(dist(f), "utf8").includes(home), false, f);
  }
});

test("importing one icon pulls that icon only (tree-shaking)", { skip: skipUnbuilt }, async () => {
  const pack = await import("../src/icons/index.ts");
  const one = await bundle(`import { lgwHome } from "./dist/icons/index.js"; console.log(lgwHome);`);
  assert.ok(one.code.includes(pack.lgwHome.svg.match(/ d="([^"]+)"/)[1]), "lgwHome missing");
  for (const name of PACK.filter((n) => n !== "lgwHome")) {
    const marker = pack[name].svg.match(/ (?:d|cx|x)="([^"]+)"/)[1];
    if (pack.lgwHome.svg.includes(marker)) continue;
    assert.equal(one.code.includes(pack[name].svg), false, `${name} was bundled with lgwHome`);
  }
  const all = await bundle(`import * as icons from "./dist/icons/index.js"; console.log(icons);`);
  assert.ok(one.code.length < all.code.length / 8, `one icon ${one.code.length} B vs all ${all.code.length} B`);
});

test("pack icons type-check in every icon slot, resolved from the built dist/ typings", { skip: skipUnbuilt }, () => {
  const code = `import { GlassButton, GlassOrb, GlassSlider, GlassSwitch, GlassTabBar } from "@pavlonekrasov/liquid-glass-web";
import type { GlassTabItem } from "@pavlonekrasov/liquid-glass-web";
import type { GlassIconDescriptor } from "@pavlonekrasov/liquid-glass-web/core";
import { lgwCheck, lgwClose, lgwHome, lgwHomeFilled, lgwMoon, lgwSearch, lgwSun } from "@pavlonekrasov/liquid-glass-web/icons";

const tabs: readonly GlassTabItem[] = [{ id: "home", label: "Home", icon: lgwHome, activeIcon: lgwHomeFilled }];
const asDescriptor: GlassIconDescriptor = lgwSearch;

export function Demo({ value }: { value: number }) {
  return (
    <>
      <GlassTabBar items={tabs} value="home" onChange={() => {}} />
      <GlassOrb icon={asDescriptor} aria-label="Search" />
      <GlassButton leadingIcon={lgwCheck}>Save</GlassButton>
      <GlassButton iconOnly leadingIcon={lgwClose} aria-label="Close" />
      <GlassSlider value={value} onValueChange={() => {}} minIcon={lgwMoon} maxIcon={lgwSun} aria-label="Level" />
      <GlassSwitch checked onCheckedChange={() => {}} onIcon={lgwCheck} offIcon={lgwClose} aria-label="On" />
    </>
  );
}
`;
  const { errors, resolved } = compileSnippetsAgainstDist([["pack-slots", code]]);
  assert.deepEqual(errors["pack-slots"], []);
  assert.ok(allResolvedToDist(resolved), JSON.stringify(resolved));
  assert.ok(resolved.some((f) => f.replace(/\\/g, "/").endsWith("dist/icons/index.d.ts")), JSON.stringify(resolved));
});

// Phase F-1 (Layer F, L2 headless controllers): the `./controllers` entry is framework-free.
//  - It ships for import, require and types.
//  - G-F5 framework purity: its import graph resolves 0 modules from react, react-dom or motion/react.
//  - No DOM or `window` at import time, so SSR hosts (Nuxt, SvelteKit, Angular Universal, Next) can import it.
//  - The root entry keeps exactly the exports it had before the extraction began.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(pkgRoot, rel), "utf8");
const pkg = JSON.parse(read("package.json"));
const require = createRequire(import.meta.url);

const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));
const CONTROLLER_DIST = ["dist/controllers/index.js", "dist/controllers/index.cjs"];
const CONTROLLER_SRC_DIR = path.join(pkgRoot, "src/controllers");

/** esbuild ships with tsup; resolve it from there rather than adding a dependency. */
function loadEsbuild() {
  const tsupEntry = require.resolve("tsup");
  return createRequire(tsupEntry)("esbuild");
}

// `motion` (the vanilla entry the controllers animate with) is `export * from "framer-motion/dom"`: the
// React-free DOM build of the same engine. That one entry is allowed. The React build is not: no
// `framer-motion` root or other subpath, no `motion/react`, and no module anywhere in the graph that
// imports react, react-dom or scheduler (a React file of framer-motion would be caught there too).
const REACT_SPECIFIER = /^(react|react-dom|scheduler)(\/|$)|^framer-motion(?!\/dom$)(\/|$)|^motion\/react(\/|$)/;
const REACT_PATH = /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]|[\\/]motion[\\/]dist[\\/].*react/;

/** Bundles `entry` with every import resolved, and returns what React-family modules it reached. */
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

test("package.json exposes ./controllers for import, require and types", () => {
  assert.deepEqual(pkg.exports["./controllers"], {
    import: {
      types: "./dist/controllers/index.d.ts",
      default: "./dist/controllers/index.js",
    },
    require: {
      types: "./dist/controllers/index.d.cts",
      default: "./dist/controllers/index.cjs",
    },
  });
});

test("G-F5: the controllers source graph reaches no React module", async () => {
  const entry = path.join(CONTROLLER_SRC_DIR, "index.ts");
  assert.ok(existsSync(entry), "src/controllers/index.ts is the ./controllers entry");
  const reach = await reactReach(entry, [stubWorkerSource]);
  assert.deepEqual(reach.reactSpecifiers, [], "no import of react, react-dom or motion/react");
  assert.deepEqual(reach.reactInputs, [], "no React module in the bundle");
  assert.deepEqual(
    reach.inputs.filter((p) => p.endsWith(".tsx")),
    [],
    "no .tsx module (React components) in the controllers graph",
  );
});

test("G-F5: built dist/controllers resolves 0 modules from react, react-dom or motion/react", async (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  for (const rel of CONTROLLER_DIST) {
    const file = path.join(pkgRoot, rel);
    assert.ok(existsSync(file), `${rel} is built`);
    const reach = await reactReach(file);
    assert.deepEqual(reach.reactSpecifiers, [], `${rel} imports no React package`);
    assert.deepEqual(reach.reactInputs, [], `${rel} bundles no React module`);
    assert.equal(read(rel).includes('"use client"'), false, `${rel} is framework-free, so no "use client"`);
  }
  for (const rel of ["dist/controllers/index.d.ts", "dist/controllers/index.d.cts"]) {
    assert.ok(existsSync(path.join(pkgRoot, rel)), `${rel} is built`);
    assert.doesNotMatch(read(rel), /from ['"](react|react-dom|motion\/react)['"]/, `${rel} names no React types`);
  }
});

function importWithoutDom(files) {
  const child = spawnSync(
    process.execPath,
    [path.join(pkgRoot, "tests/helpers/import-without-dom.mjs"), ...files],
    { encoding: "utf8", cwd: pkgRoot },
  );
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout.trim().split("\n").at(-1));
}

test("no DOM or window at import time: every src/controllers module imports in bare Node", () => {
  const files = readdirSync(CONTROLLER_SRC_DIR)
    .filter((name) => /\.ts$/.test(name) && !name.endsWith(".d.ts"))
    .map((name) => path.join(CONTROLLER_SRC_DIR, name));
  assert.ok(files.length >= 3, `found the L2 modules: ${files.map((f) => path.basename(f)).join(", ")}`);
  for (const result of importWithoutDom(files)) {
    assert.deepEqual(result.env, { window: "undefined", document: "undefined", navigator: "undefined" });
    assert.ok(result.ok, `${path.basename(result.file)} threw at import:\n${result.error}`);
  }
});

test("no DOM or window at import time: built ./controllers imports in bare Node (ESM and CJS)", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm, cjs] = importWithoutDom(CONTROLLER_DIST.map((rel) => path.join(pkgRoot, rel)));
  assert.ok(esm.ok, esm.error);
  assert.ok(cjs.ok, cjs.error);
  assert.deepEqual(esm.exports, cjs.exports, "ESM and CJS export the same names");
  for (const name of [
    "createBackdropMirrorController",
    "createGlassController",
    "createHicStageController",
    "createStageController",
    "createContainerController",
    "createSurfaceController",
    "createSwitchController",
  ]) {
    assert.ok(esm.exports.includes(name), `./controllers exports ${name}`);
  }
});

test("useLiquidGlass and useBackdropMirror are thin React callers of the L2 controllers", () => {
  const hook = read("src/engines/useLiquidGlass.ts");
  assert.match(hook, /createGlassController\(/, "useLiquidGlass creates a glass controller");
  for (const engineWork of [
    /new ResizeObserver/,
    /new MutationObserver/,
    /createElementNS/,
    /getComputedStyle/,
    /LruCache/,
    /matchMedia/,
  ]) {
    assert.doesNotMatch(hook, engineWork, `useLiquidGlass keeps no engine work (${engineWork})`);
  }
  const mirrorHook = read("src/engines/useBackdropMirror.ts");
  assert.match(mirrorHook, /createBackdropMirrorController\(/, "useBackdropMirror creates a mirror controller");
  assert.doesNotMatch(mirrorHook, /attachMirror\(/, "useBackdropMirror leaves attaching to the controller");
  assert.doesNotMatch(read("src/engines/backdropMirror.ts"), /from "react"/, "the mirror orchestrator is React-free");
});

test("GlassStage and HicStage are thin React callers of the L2 stage controllers", () => {
  const stage = read("src/primitives/GlassStage.tsx");
  assert.match(stage, /createStageController\(/, "GlassStage creates a stage controller");
  const hic = read("src/engines/HicStage.tsx");
  assert.match(hic, /createHicStageController\(/, "HicStage creates a HicStage controller");
  for (const [name, source] of [
    ["GlassStage", stage],
    ["HicStage", hic],
  ]) {
    for (const engineWork of [
      /matchMedia/,
      /addEventListener/,
      /requestAnimationFrame/,
      /getContext\(/,
      /new ResizeObserver/,
      /readGlassCapabilities/,
      /resolveEngineTier/,
      /resolveGlassConfig/,
      /acquireProMotion120Hz/,
      /createHicGlassBridge/,
      /\bgl\./,
    ]) {
      assert.doesNotMatch(source, engineWork, `${name} keeps no engine work (${engineWork})`);
    }
  }
});

test("GlassContainer and GlassSurface are thin React callers of the L2 container and surface controllers", () => {
  const container = read("src/primitives/GlassContainer.tsx");
  assert.match(container, /createContainerController\(/, "GlassContainer creates a container controller");
  const surface = read("src/primitives/GlassSurface.tsx");
  assert.match(surface, /createSurfaceController\(/, "GlassSurface creates a surface controller");
  for (const [name, source] of [
    ["GlassContainer", container],
    ["GlassSurface", surface],
  ]) {
    for (const engineWork of [
      /addEventListener/,
      /requestAnimationFrame/,
      /setTimeout/,
      /new ResizeObserver/,
      /new MutationObserver/,
      /getBoundingClientRect/,
      /getComputedStyle/,
      /createElementNS/,
      /getContext\(/,
      /toDataURL/,
      /createUnionWebGLRenderer/,
      /renderUnionCapsulesBackdropMirror/,
      /buildPolySmin/,
      /onProMotionMidpoint/,
      /resolveGlassConfig/,
      /useLiquidGlass/,
      /upsertSurface/,
      /paintTouchGlow/,
      /gelatinousPull/,
      /glassDeformationForSize/,
      /\banimate\(/,
      /from "motion\/react"/,
    ]) {
      assert.doesNotMatch(source, engineWork, `${name} keeps no engine work (${engineWork})`);
    }
  }
});

test("GlassSwitch is a thin React caller of the L2 switch controller", () => {
  const source = read("src/components/GlassSwitch.tsx");
  assert.match(source, /createSwitchController\(/, "GlassSwitch creates a switch controller");
  for (const engineWork of [
    /addEventListener/,
    /requestAnimationFrame/,
    /setTimeout/,
    /setPointerCapture/,
    /getBoundingClientRect/,
    /performance\.now/,
    /resolveGlassConfig/,
    /useLiquidGlass/,
    /upsertSurface/,
    /upsertLoupe/,
    /paintTouchGlow/,
    /glassDeformationForSize/,
    /decideSwitchRelease/,
    /rubberband/,
    /\.style\./,
    /\banimate\(/,
    /from "motion\/react"/,
  ]) {
    assert.doesNotMatch(source, engineWork, `GlassSwitch keeps no engine work (${engineWork})`);
  }
});

test("spring guard: L2 controllers animate with vanilla motion, never motion/react", () => {
  const files = readdirSync(CONTROLLER_SRC_DIR).filter((name) => name.endsWith(".ts"));
  for (const name of files) {
    const src = read(`src/controllers/${name}`);
    assert.doesNotMatch(src, /from ["']motion\/react["']|from ["']framer-motion/, `${name} imports no React animation entry`);
  }
  const surfacePath = "src/controllers/surfaceController.ts";
  assert.ok(existsSync(path.join(pkgRoot, surfacePath)), `${surfacePath} exists`);
  const surface = read(surfacePath);
  assert.match(surface, /import \{[^}]*\banimate\b[^}]*\} from "motion";/, "the surface springs come from vanilla motion");
  assert.match(surface, /config\.motion\.springs\.micro/, "press glow and squash use the resolved micro spring");
  assert.match(surface, /config\.motion\.springs\.interactive/, "release uses the resolved interactive spring");
  const switchSrc = read("src/controllers/switchController.ts");
  assert.match(switchSrc, /import \{[^}]*\banimate\b[^}]*\} from "motion";/, "the switch springs come from vanilla motion");
  for (const spring of ["micro", "loupeLift", "snappy", "interactive", "loupeSettle"]) {
    assert.match(switchSrc, new RegExp(`springs\\.${spring}\\b`), `the switch reads the resolved ${spring} spring`);
  }
});

test("the root entry keeps exactly its exports while hooks move into controllers", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const fixture = JSON.parse(read("tests/fixtures/root-exports.json"));
  assert.deepEqual(Object.keys(require(path.join(pkgRoot, "dist/index.cjs"))).sort(), fixture.values);
  const dts = read("dist/index.d.ts");
  const list = /export \{([^}]*)\};\s*$/.exec(dts)?.[1] ?? "";
  const types = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  assert.deepEqual(types, fixture.types, "dist/index.d.ts exports the same value and type names");
});

// F-1.6 Orb: GlassOrb is a thin caller of createOrbController, which the ./controllers entry
// exports, and whose springs come from vanilla motion.
test("F-1.6: ./controllers exports createOrbController (ESM and CJS)", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm, cjs] = importWithoutDom(CONTROLLER_DIST.map((rel) => path.join(pkgRoot, rel)));
  assert.ok(esm.exports.includes("createOrbController"), "./controllers exports createOrbController (ESM)");
  assert.ok(cjs.exports.includes("createOrbController"), "./controllers exports createOrbController (CJS)");
});

test("F-1.6: GlassOrb is a thin React caller of the L2 orb controller", () => {
  const source = read("src/components/GlassOrb.tsx");
  assert.match(source, /createOrbController\(/, "GlassOrb creates an orb controller");
  assert.match(source, /useContainerController\(\)/, "GlassOrb hands its container's controller in explicitly");
  for (const engineWork of [
    /addEventListener/,
    /requestAnimationFrame/,
    /getBoundingClientRect/,
    /performance\.now/,
    /resolveGlassConfig/,
    /useLiquidGlass/,
    /upsertSurface/,
    /removeSurface/,
    /registerUnionElement/,
    /paintTouchGlow/,
    /gelatinousPull/,
    /glassDeformationForSize/,
    /blendSpringVelocity/,
    /velocityStretch/,
    /\.style\./,
    /\banimate\(/,
    /from "motion\/react"/,
  ]) {
    assert.doesNotMatch(source, engineWork, `GlassOrb keeps no engine work (${engineWork})`);
  }
});

test("F-1.6 spring guard: the orb animates with vanilla motion on its resolved springs", () => {
  const orbPath = "src/controllers/orbController.ts";
  assert.ok(existsSync(path.join(pkgRoot, orbPath)), `${orbPath} exists`);
  const orb = read(orbPath);
  assert.match(orb, /import \{[^}]*\banimate\b[^}]*\} from "motion";/, "the orb springs come from vanilla motion");
  assert.doesNotMatch(orb, /from ["']motion\/react["']/);
  for (const spring of ["micro", "interactive", "morph"]) {
    assert.match(orb, new RegExp(`springs\\.${spring}\\b`), `the orb reads the resolved ${spring} spring`);
  }
});

// F-1.8: the tab bar's block (kept apart so the parallel F-1 rows merge append-only).
test("F-1.8: built ./controllers exports createTabBarController", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm] = importWithoutDom([path.join(pkgRoot, CONTROLLER_DIST[0])]);
  assert.ok(esm.ok, esm.error);
  assert.ok(esm.exports.includes("createTabBarController"), "./controllers exports createTabBarController");
});

test("GlassTabBar is a thin React caller of the L2 tab bar controller", () => {
  const source = read("src/components/GlassTabBar.tsx");
  assert.match(source, /createTabBarController\(/, "GlassTabBar creates a tab bar controller");
  for (const engineWork of [
    /addEventListener/,
    /requestAnimationFrame/,
    /setInterval/,
    /setTimeout/,
    /setPointerCapture/,
    /getBoundingClientRect/,
    /performance\.now/,
    /new ResizeObserver/,
    /resolveGlassConfig/,
    /useLiquidGlass/,
    /upsertSurface/,
    /upsertLoupe/,
    /registerUnionElement/,
    /notifyBackdropMirrorsDirty/,
    /loupeCutoutMaskSvg/,
    /createLegibilitySchedule/,
    /sampleBackdropBehind/,
    /solveAdaptiveLegibility/,
    /buildClampTable/,
    /paintTouchGlow/,
    /glassDeformationForSize/,
    /rubberband/,
    /projectMomentum/,
    /\.style\./,
    /\banimate\(/,
    /from "motion\/react"/,
  ]) {
    assert.doesNotMatch(source, engineWork, `GlassTabBar keeps no engine work (${engineWork})`);
  }
});

test("spring guard (F-1.8): the tab bar animates with vanilla motion and the resolved springs", () => {
  const tabBarPath = "src/controllers/tabBarController.ts";
  assert.ok(existsSync(path.join(pkgRoot, tabBarPath)), `${tabBarPath} exists`);
  const tabBarSrc = read(tabBarPath);
  assert.match(tabBarSrc, /import \{[^}]*\banimate\b[^}]*\} from "motion";/, "the tab bar springs come from vanilla motion");
  for (const spring of ["micro", "loupeLift", "snappy", "interactive", "loupeSettle"]) {
    assert.match(tabBarSrc, new RegExp(`springs\\.${spring}\\b`), `the tab bar reads the resolved ${spring} spring`);
  }
});

// F-1.9 ScrollEdge: GlassScrollEdge is a thin caller of createScrollEdgeController, which the
// ./controllers entry exports. It has no springs (its fade is a CSS opacity transition).
test("F-1.9: ./controllers exports createScrollEdgeController (ESM and CJS)", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm, cjs] = importWithoutDom(CONTROLLER_DIST.map((rel) => path.join(pkgRoot, rel)));
  assert.ok(esm.exports.includes("createScrollEdgeController"), "./controllers exports createScrollEdgeController (ESM)");
  assert.ok(cjs.exports.includes("createScrollEdgeController"), "./controllers exports createScrollEdgeController (CJS)");
});

test("F-1.9: GlassScrollEdge is a thin React caller of the L2 scroll edge controller", () => {
  const source = read("src/components/GlassScrollEdge.tsx");
  assert.match(source, /createScrollEdgeController\(/, "GlassScrollEdge creates a scroll edge controller");
  assert.match(source, /useStageController\(\)/, "GlassScrollEdge hands its stage's controller in explicitly");
  for (const engineWork of [
    /addEventListener/,
    /removeEventListener/,
    /requestAnimationFrame/,
    /new ResizeObserver/,
    /querySelector/,
    /closest\(/,
    /scrollTop/,
    /scrollHeight/,
    /innerHeight/,
    /clamp01/,
    /setTimeout/,
    /\banimate\(/,
    /from "motion/,
  ]) {
    assert.doesNotMatch(source, engineWork, `GlassScrollEdge keeps no engine work (${engineWork})`);
  }
  const controller = read("src/controllers/scrollEdgeController.ts");
  assert.doesNotMatch(controller, /from ["']motion/, "the scroll edge animates nothing in JS: no spring to keep in parity");
});

// F-1.7 Button: its own block, so the parallel F-1 rows append without touching each other's lines.
test("F-1.7: ./controllers exports createButtonController with no DOM at import time", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const [esm, cjs] = importWithoutDom(CONTROLLER_DIST.map((rel) => path.join(pkgRoot, rel)));
  assert.ok(esm.ok, esm.error);
  assert.ok(cjs.ok, cjs.error);
  assert.ok(esm.exports.includes("createButtonController"), "./controllers exports createButtonController (ESM)");
  assert.ok(cjs.exports.includes("createButtonController"), "./controllers exports createButtonController (CJS)");
});

test("F-1.7: GlassButton is a thin React caller of the L2 button controller", () => {
  const source = read("src/components/GlassButton.tsx");
  assert.match(source, /createButtonController\(/, "GlassButton creates a button controller");
  for (const engineWork of [
    /addEventListener/,
    /requestAnimationFrame/,
    /getBoundingClientRect/,
    /resolveGlassConfig/,
    /useLiquidGlass/,
    /upsertSurface/,
    /removeSurface/,
    /registerUnionElement/,
    /notifyUnionMove/,
    /paintTouchGlow/,
    /glassDeformationForSize/,
    /gelatinousPull/,
    /\.style\./,
    /\banimate\(/,
    /from "motion\/react"/,
  ]) {
    assert.doesNotMatch(source, engineWork, `GlassButton keeps no engine work (${engineWork})`);
  }
});

test("F-1.7: the button springs come from vanilla motion with the resolved presets", () => {
  const buttonSrc = read("src/controllers/buttonController.ts");
  assert.doesNotMatch(buttonSrc, /from ["']motion\/react["']|from ["']framer-motion/, "no React animation entry");
  assert.match(buttonSrc, /import \{[^}]*\banimate\b[^}]*\} from "motion";/, "the button springs come from vanilla motion");
  for (const spring of ["micro", "interactive"]) {
    assert.match(buttonSrc, new RegExp(`config\\.motion\\.springs\\.${spring}\\b`), `the button reads the resolved ${spring} spring`);
  }
});

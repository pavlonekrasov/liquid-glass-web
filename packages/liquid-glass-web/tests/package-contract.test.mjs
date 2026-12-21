import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";

import * as coreSrc from "../src/core/index.ts";
import { CHROMIUM_REFRACT_INIT_SCRIPT as engineInitScript } from "../src/engines/capabilities.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const read = (absPath) => readFileSync(absPath, "utf8");

test("CHROMIUM_REFRACT_INIT_SCRIPT is exported from /core for zero-client-bundle Server Components", () => {
  assert.equal(
    typeof coreSrc.CHROMIUM_REFRACT_INIT_SCRIPT,
    "string",
    "src/core/index.ts must export CHROMIUM_REFRACT_INIT_SCRIPT so Next.js App Router layouts do not pull client chunks",
  );
  assert.equal(
    coreSrc.CHROMIUM_REFRACT_INIT_SCRIPT,
    engineInitScript,
    "root and /core CHROMIUM_REFRACT_INIT_SCRIPT exports must be identical",
  );
  assert.match(coreSrc.CHROMIUM_REFRACT_INIT_SCRIPT, /data-lg-refract/);

  const layout = read(path.join(repoRoot, "apps/web/src/app/layout.tsx"));
  assert.match(
    layout,
    /from\s+"@pavlonekrasov\/liquid-glass-web\/core"/,
    "apps/web/src/app/layout.tsx should import CHROMIUM_REFRACT_INIT_SCRIPT from /core",
  );

  for (const rel of [
    "README.md",
    "skills/liquid-glass-web/SKILL.md",
    "apps/web/src/lib/labExport.ts",
  ]) {
    const doc = read(path.join(repoRoot, rel));
    assert.match(
      doc,
      /CHROMIUM_REFRACT_INIT_SCRIPT[\s\S]{0,120}@pavlonekrasov\/liquid-glass-web\/core|CHROMIUM_REFRACT_INIT_SCRIPT[\s\S]{0,80}\$\{PACKAGE_NAME\}\/core/,
      `${rel} should show importing CHROMIUM_REFRACT_INIT_SCRIPT from /core for SSR Server Components`,
    );
  }
});

test("GlassScrollEdge tracks stage scroll container on Tier 0 as well as window scroll", () => {
  // F-1.9: the scroll tracking moved into createScrollEdgeController; GlassScrollEdge calls it.
  const component = read(path.join(pkgRoot, "src/components/GlassScrollEdge.tsx"));
  assert.match(component, /createScrollEdgeController\(/, "GlassScrollEdge delegates to its L2 controller");
  const src = read(path.join(pkgRoot, "src/controllers/scrollEdgeController.ts"));
  assert.match(
    src,
    /data-lgw-scroll-container/,
    "GlassScrollEdge must observe [data-lgw-scroll-container] so it works inside Tier 0 html-in-canvas stages",
  );
  assert.match(src, /window\.addEventListener\("scroll"/, "and the window scroll");
});

test("solid tab indicators use the same appearance through props and material optics", async () => {
  const { GlassTabBar } = await import("../dist/index.js");
  const props = {
    items: [{ id: "one", label: "One" }],
    value: "one",
    onChange: () => {},
  };
  const render = (options) => renderToString(React.createElement(GlassTabBar, { ...props, ...options }));
  const solid = render({ activePill: "solid" });
  assert.match(solid, /lgw-tabbar__thumb--solid/);
  assert.match(solid, /lgw-tab is-active is-inverted/);
  assert.equal(render({ optics: { activePill: "solid" } }), solid);
  assert.equal(render({ activePill: "obsolete" }), render({}));
});

test("scroll edge uses the page background and accepts a local tint override", async () => {
  const { GlassScrollEdge } = await import("../dist/index.js");
  const defaults = renderToString(React.createElement(GlassScrollEdge));
  assert.match(defaults, /--lgw-edge-tint:var\(--bg, #faf8f4\)/);
  const custom = renderToString(React.createElement(GlassScrollEdge, {
    tintColor: "red",
    style: { "--lgw-edge-tint": "blue" },
  }));
  assert.match(custom, /--lgw-edge-tint:blue/);
  assert.doesNotMatch(custom, /--lgw-edge-tint:red/);
});

test("GlassTabBar scrub release re-syncs even when activePill is tint or solid or parkedLoupe is true", () => {
  // GlassTabBar's effects moved into its L2 controller (F-1.8).
  const src = read(path.join(pkgRoot, "src/controllers/tabBarController.ts"));
  assert.match(
    src,
    /\[\s*activeIdx\s*,\s*loupeLifted\s*,\s*parkedLoupe\s*,\s*scrubbing\s*,\s*syncIndicators\s*\]/,
    "GlassTabBar sync effect must include scrubbing so releasing a same-tab scrub with a tint, solid or parked loupe indicator always settles back",
  );
});

test("GlassStage marks interactive and adaptiveContrast as explicit props and keeps inline motion literals stable", () => {
  const src = read(path.join(pkgRoot, "src/controllers/stageController.ts"));
  const explicitBlock = /const hasExplicitStageStyle\s*=([\s\S]*?);/.exec(src)?.[1] ?? "";
  assert.match(explicitBlock, /\binteractive\s*!==\s*undefined/, "hasExplicitStageStyle must include interactive");
  assert.match(
    explicitBlock,
    /\badaptiveContrast\s*!==\s*undefined/,
    "hasExplicitStageStyle must include adaptiveContrast",
  );
  assert.match(
    src,
    /motion\?\.preset/,
    "GlassStage should depend on primitive motion fields so inline motion={{ ... }} objects keep stageConfig referentially stable",
  );
});

test("useLiquidGlass and GlassSurface re-measure corner radius when border-radius changes without resizing", () => {
  const hookSrc = read(path.join(pkgRoot, "src/controllers/glassController.ts"));
  assert.match(
    hookSrc,
    /new MutationObserver/,
    "useLiquidGlass must observe style/class changes so border-radius updates without a resize re-bake overlays and refraction",
  );
  assert.match(
    hookSrc,
    /attributeFilter:\s*\["style",\s*"class"\]/,
    "useLiquidGlass MutationObserver should filter to style/class attributes",
  );
  assert.match(
    hookSrc,
    /el\.style\.borderRadius[\s\S]*el\.className/,
    "useLiquidGlass MutationObserver must guard against unrelated transform/--lgw-* style mutations",
  );

  const surfaceSrc = read(path.join(pkgRoot, "src/controllers/surfaceController.ts"));
  assert.match(
    surfaceSrc,
    /Number\.isFinite\(parsedR\)/,
    "GlassSurface Tier 0 radius parsing must handle 0px and percentage radii accurately",
  );
  assert.match(
    surfaceSrc,
    // The L2 effect list names its deps before its body: [slot, deps, body].
    /unionNotifyEffect,\s*\[\s*useHic,\s*frostOnly,\s*container\.mergeRadius,\s*notifyUnionMove,\s*radius,[\s\S]{0,400}?notifyUnionMove\(\);/,
    "GlassSurface must notify GlassContainer when radius changes inside a fused union",
  );
  assert.match(
    surfaceSrc,
    /stage\.hicBridge,\s*stage\.layoutVersion,\s*pushHic,\s*radius,/,
    "GlassSurface must re-push Tier 0 geometry when radius changes without resizing",
  );
});

test("built dist ESM/CJS exports, banners, CSS parity, and pure-Node React SSR hold cleanly", async (t) => {
  const distIndexEsm = path.join(pkgRoot, "dist/index.js");
  const distIndexCjs = path.join(pkgRoot, "dist/index.cjs");
  const distCoreEsm = path.join(pkgRoot, "dist/core/index.js");
  const distCoreCjs = path.join(pkgRoot, "dist/core/index.cjs");
  const distCss = path.join(pkgRoot, "dist/styles.css");
  const srcCss = path.join(pkgRoot, "src/styles/styles.css");

  if (!existsSync(distIndexEsm)) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }

  // Banner checks: root is client boundary, /core has zero "use client" directive (Server Component safe)
  assert.equal(read(distIndexEsm).startsWith('"use client";'), true, "dist/index.js must begin with \"use client\";");
  assert.equal(read(distIndexCjs).startsWith('"use client";'), true, "dist/index.cjs must begin with \"use client\";");
  assert.equal(read(distCoreEsm).includes('"use client"'), false, "dist/core/index.js must not include \"use client\"");
  assert.equal(read(distCoreCjs).includes('"use client"'), false, "dist/core/index.cjs must not include \"use client\"");

  // Stylesheet parity
  assert.equal(read(distCss), read(srcCss), "dist/styles.css must match src/styles/styles.css byte-for-byte");

  // ESM <-> CJS export parity on both entrypoints
  const require = createRequire(import.meta.url);
  const esm = await import(pathToFileURL(distIndexEsm).href);
  const cjs = require(distIndexCjs);
  const coreEsm = await import(pathToFileURL(distCoreEsm).href);
  const coreCjs = require(distCoreCjs);

  assert.deepEqual(Object.keys(esm).sort(), Object.keys(cjs).sort(), "root ESM and CJS exports must match");
  assert.deepEqual(Object.keys(coreEsm).sort(), Object.keys(coreCjs).sort(), "/core ESM and CJS exports must match");
  assert.equal(
    coreEsm.CHROMIUM_REFRACT_INIT_SCRIPT,
    esm.CHROMIUM_REFRACT_INIT_SCRIPT,
    "built /core and root CHROMIUM_REFRACT_INIT_SCRIPT must match",
  );

  // Full pure-Node SSR of every component (normal + pathological NaN/empty/min===max inputs)
  const {
    GlassStage,
    GlassContainer,
    GlassSurface,
    GlassTabBar,
    GlassOrb,
    GlassButton,
    GlassSwitch,
    GlassSlider,
    GlassScrollEdge,
  } = cjs;

  const normalHtml = renderToString(
    React.createElement(
      GlassStage,
      { variant: "regular", motion: { preset: "bouncy" } },
      React.createElement("main", null, "Page content"),
      React.createElement(
        GlassStage.Chrome,
        null,
        React.createElement(
          GlassContainer,
          { id: "nav", mergeRadius: 22 },
          React.createElement(GlassTabBar, {
            items: [
              { id: "home", label: "Home" },
              { id: "search", label: "Search" },
            ],
            value: "home",
            onChange: () => {},
          }),
          React.createElement(GlassOrb, { merged: true, "aria-label": "Search" }, "S"),
          React.createElement(GlassButton, { size: "md" }, "Action"),
          React.createElement(GlassSurface, { radius: 20 }, "Panel"),
        ),
        React.createElement(GlassSwitch, { checked: true, onCheckedChange: () => {} }),
        React.createElement(GlassSlider, { value: 0.62, onValueChange: () => {} }),
        React.createElement(GlassScrollEdge, { position: "bottom" }),
      ),
    ),
  );
  assert.ok(normalHtml.includes('role="tablist"'));
  assert.ok(normalHtml.includes('role="switch"'));
  assert.ok(normalHtml.includes('role="slider"'));
  assert.ok(normalHtml.includes("lgw-touch-glow"));
  assert.equal(normalHtml.includes("NaN"), false, "normal SSR HTML must contain zero NaN");

  const edgeHtml = renderToString(
    React.createElement(
      GlassStage,
      { refraction: NaN, frost: NaN, motion: { response: NaN, bounce: NaN, elasticity: NaN } },
      React.createElement(
        GlassStage.Chrome,
        null,
        React.createElement(GlassTabBar, { items: [], value: "missing", onChange: () => {} }),
        React.createElement(GlassSlider, { value: 50, min: 10, max: 10, onValueChange: () => {} }),
        React.createElement(GlassSlider, { value: NaN, min: 0, max: 1, onValueChange: () => {} }),
        React.createElement(GlassScrollEdge, { height: NaN, fadeDistance: NaN }),
      ),
    ),
  );
  assert.equal(edgeHtml.includes("NaN"), false, `pathological SSR HTML leaked NaN: ${edgeHtml}`);
});

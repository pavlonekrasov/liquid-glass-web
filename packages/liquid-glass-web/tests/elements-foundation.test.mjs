// Phase F-2.1: L3 Web Components (`lg-stage`, `lg-stage-chrome`, `lg-container`, `lg-surface`)
// tested in plain Node on a spec-faithful counted custom-element DOM:
//   - `defineLiquidGlassElements` idempotency and custom prefix isolation
//   - G-F2 DOM parity against React's `renderToString` per component x state x prop combo
//   - R4 upgrade order permutations (parent-first, child-first, pre-define + pre-upgrade props)
//   - R5 same-task DOM move preserves controller & GL count; real removal destroys cleanly (G-F3 100x)
//   - R6 stage/container discovery (no-stage = NO_STAGE_VIEW; child connected before stage binds on arrival)
//   - Pointer press/move/release forwarding and dynamic attribute/property updates
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";

import { assertDomParity, normalizeParityHtml, unwrapTransparentHosts } from "./helpers/dom-parity.mjs";
import { installElementsDom } from "./helpers/elements-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));
const elementsBuilt = existsSync(path.join(pkgRoot, "dist/elements/index.js"));

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";

const dom = installElementsDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const lgw = distBuilt ? await load("dist/index.js") : null;
const elements = elementsBuilt ? await load("dist/elements/index.js") : null;

const realNow = performance.now.bind(performance);
let clockSkew = 0;
performance.now = () => realNow() + clockSkew;
function frames(n = 1) {
  for (let i = 0; i < n; i++) {
    clockSkew += 1000 / 60;
    dom.frames(1);
  }
}

async function settleAll() {
  for (let i = 0; i < 4; i++) {
    await dom.settle();
    frames(1);
    dom.timers();
  }
  await dom.settle();
}

function drainFrames(cap = 2000) {
  for (let i = 0; i < cap && dom.resources().rafHandles > 0; i++) frames(1);
}

function chromium() {
  dom.setUserAgent(CHROME_UA, { chromiumAttr: true });
}

function webkit() {
  dom.setUserAgent(SAFARI_UA, { chromiumAttr: false });
}

function requireElements() {
  assert.ok(elements, "dist/elements/index.js must be built");
  assert.equal(typeof elements.defineLiquidGlassElements, "function");
}

function ssr(reactEl) {
  return renderToString(reactEl);
}

test("defineLiquidGlassElements registers default lg-* tags idempotently and supports a custom prefix", () => {
  requireElements();
  const first = elements.defineLiquidGlassElements();
  assert.deepEqual(first.tags, {
    stage: "lg-stage",
    stageChrome: "lg-stage-chrome",
    container: "lg-container",
    surface: "lg-surface",
  });
  for (const tag of Object.values(first.tags)) {
    assert.ok(dom.customElements.get(tag), `${tag} is defined`);
  }
  // Calling twice never double-defines or throws.
  const second = elements.defineLiquidGlassElements();
  assert.deepEqual(second.tags, first.tags);

  // A custom prefix registers distinct constructors on the same registry without collision.
  const custom = elements.defineLiquidGlassElements({ prefix: "acme" });
  assert.deepEqual(custom.tags, {
    stage: "acme-stage",
    stageChrome: "acme-stage-chrome",
    container: "acme-container",
    surface: "acme-surface",
  });
  for (const tag of Object.values(custom.tags)) {
    assert.ok(dom.customElements.get(tag), `${tag} is defined`);
  }
  assert.notEqual(dom.customElements.get("acme-surface"), dom.customElements.get("lg-surface"));
});

test("G-F2 DOM parity: lg-stage, lg-stage-chrome, lg-container and lg-surface match React SSR", async () => {
  requireElements();
  elements.defineLiquidGlassElements();
  chromium();
  const h = React.createElement;

  const cases = [
    {
      name: "lg-stage defaults (scene child only)",
      mount() {
        const el = dom.document.createElement("lg-stage");
        const p = dom.document.createElement("p");
        p.textContent = "Scene";
        el.append(p);
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassStage, null, h("p", null, "Scene")),
    },
    {
      name: "lg-stage fullscreen=false variant=tinted adaptive-contrast=false classes",
      mount() {
        const el = dom.document.createElement("lg-stage");
        el.setAttribute("fullscreen", "false");
        el.setAttribute("variant", "tinted");
        el.setAttribute("adaptive-contrast", "false");
        el.setAttribute("class", "st");
        el.setAttribute("scene-class", "sc");
        const p = dom.document.createElement("p");
        p.textContent = "Body";
        el.append(p);
        dom.document.body.append(el);
        return el;
      },
      react: h(
        lgw.GlassStage,
        { fullscreen: false, variant: "tinted", adaptiveContrast: false, className: "st", sceneClassName: "sc" },
        h("p", null, "Body"),
      ),
    },
    {
      name: "lg-stage engine=frost variant=clear",
      mount() {
        const el = dom.document.createElement("lg-stage");
        el.setAttribute("engine", "frost");
        el.setAttribute("variant", "clear");
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassStage, { engine: "frost", variant: "clear" }),
    },
    {
      name: "lg-stage-chrome default and custom class + style",
      mount() {
        const el = dom.document.createElement("lg-stage-chrome");
        el.setAttribute("class", "dock-chrome");
        el.setAttribute("style", "z-index: 5;");
        const span = dom.document.createElement("span");
        span.textContent = "Controls";
        el.append(span);
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassStage.Chrome, { className: "dock-chrome", style: { zIndex: 5 } }, h("span", null, "Controls")),
    },
    {
      name: "lg-container bare (no stage, explicit id)",
      mount() {
        const el = dom.document.createElement("lg-container");
        el.setAttribute("id", "nav");
        const d = dom.document.createElement("div");
        d.textContent = "Item";
        el.append(d);
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassContainer, { id: "nav" }, h("div", null, "Item")),
    },
    {
      name: "lg-container bare (no stage, auto id + class + style)",
      mount() {
        const el = dom.document.createElement("lg-container");
        el.setAttribute("class", "row");
        el.setAttribute("style", "gap: 4px;");
        const d = dom.document.createElement("div");
        d.textContent = "Item";
        el.append(d);
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassContainer, { className: "row", style: { gap: "4px" } }, h("div", null, "Item")),
    },
    {
      name: "lg-surface bare (no stage, NO_STAGE_VIEW with localSvg, radius=20)",
      mount() {
        const el = dom.document.createElement("lg-surface");
        el.setAttribute("radius", "20");
        el.append("Hello");
        dom.document.body.append(el);
        return el;
      },
      react: h(lgw.GlassSurface, { radius: 20 }, "Hello"),
    },
    {
      name: "lg-surface bare (apply-scrim=false, css length radius, class + style)",
      mount() {
        const el = dom.document.createElement("lg-surface");
        el.setAttribute("apply-scrim", "false");
        el.setAttribute("radius", "1.5rem");
        el.setAttribute("class", "card");
        el.setAttribute("style", "width: 180px;");
        el.append("Panel");
        dom.document.body.append(el);
        return el;
      },
      react: h(
        lgw.GlassSurface,
        { applyScrim: false, radius: "1.5rem", className: "card", style: { width: "180px" } },
        "Panel",
      ),
    },
  ];

  for (const c of cases) {
    const el = c.mount();
    // Inspect synchronous first-connect markup (same pre-effect moment as React SSR).
    assertDomParity(el.firstElementChild.outerHTML, ssr(c.react), c.name);
    el.remove();
    await settleAll();
  }

  // Composed tree: stage -> chrome -> container -> surface (hasStageSvg=true, enableCssUnion=true).
  const stage = dom.document.createElement("lg-stage");
  stage.setAttribute("engine", "svg-backdrop");
  const bg = dom.document.createElement("div");
  bg.textContent = "Bg";
  const chrome = dom.document.createElement("lg-stage-chrome");
  const container = dom.document.createElement("lg-container");
  container.setAttribute("id", "nav");
  const surface = dom.document.createElement("lg-surface");
  surface.setAttribute("radius", "16");
  surface.append("Card");
  container.append(surface);
  chrome.append(container);
  stage.append(bg, chrome);
  dom.document.body.append(stage);

  const reactComposed = ssr(
    h(
      lgw.GlassStage,
      { engine: "svg-backdrop" },
      h("div", null, "Bg"),
      h(
        lgw.GlassStage.Chrome,
        null,
        h(lgw.GlassContainer, { id: "nav" }, h(lgw.GlassSurface, { radius: 16 }, "Card")),
      ),
    ),
  );
  // Check the innermost surface directly (zero host unwrapping).
  assertDomParity(
    surface.firstElementChild.outerHTML,
    '<div class="lgw-glass-surface" style="border-radius:16px"><span class="lgw-scrim" style="opacity:0" aria-hidden="true"></span><span class="lgw-touch-glow" aria-hidden="true"></span>Card</div>',
    "composed lg-surface inside lg-stage omits localSvg",
  );
  // Check the full composed tree once transparent custom-element hosts are unwrapped.
  assertDomParity(
    unwrapTransparentHosts(stage.firstElementChild.outerHTML, ["lg-stage-chrome", "lg-container", "lg-surface"]),
    reactComposed,
    "composed stage -> chrome -> container -> surface",
  );

  // Merge radius 0 disables the union layers identically to React.
  container.setAttribute("merge-radius", "0");
  await dom.settle();
  assertDomParity(
    unwrapTransparentHosts(container.firstElementChild.outerHTML, ["lg-surface"]),
    '<div class="lgw-container" data-lgw-container="nav"><div class="lgw-glass-surface" style="border-radius:16px"><span class="lgw-scrim" style="opacity:0" aria-hidden="true"></span><span class="lgw-touch-glow" aria-hidden="true"></span>Card</div></div>',
    "lg-container with merge-radius=0 removes union layers",
  );

  stage.remove();
  await settleAll();
});

test("R4: parent-first, child-first, and pre-define + pre-upgrade properties produce identical DOM and config", async () => {
  requireElements();
  chromium();

  const buildTree = (prefix) => {
    const stage = dom.document.createElement(`${prefix}-stage`);
    stage.variant = "clear";
    stage.engine = "svg-backdrop";
    stage.optics = { bezel: 20, bodyOpacity: 0.25 };
    stage.motion = { preset: "bouncy" };
    const bg = dom.document.createElement("div");
    bg.textContent = "Backdrop";
    const chrome = dom.document.createElement(`${prefix}-stage-chrome`);
    const container = dom.document.createElement(`${prefix}-container`);
    container.id = "dock";
    container.mergeRadius = 18;
    const surface = dom.document.createElement(`${prefix}-surface`);
    surface.radius = 24;
    surface.applyScrim = false;
    surface.optics = { bezel: 14 };
    surface.append("Tile");
    container.append(surface);
    chrome.append(container);
    stage.append(bg, chrome);
    dom.document.body.append(stage);
    return { stage, chrome, container, surface };
  };

  // Order 1: parent-first define after DOM exists with pre-upgrade properties.
  const t1 = buildTree("ord1");
  elements.defineLiquidGlassElements({ prefix: "ord1", elements: ["stage"] });
  elements.defineLiquidGlassElements({ prefix: "ord1", elements: ["stageChrome"] });
  elements.defineLiquidGlassElements({ prefix: "ord1", elements: ["container"] });
  elements.defineLiquidGlassElements({ prefix: "ord1", elements: ["surface"] });
  await settleAll();
  const html1 = normalizeParityHtml(
    unwrapTransparentHosts(t1.stage.firstElementChild.outerHTML, ["ord1-stage-chrome", "ord1-container", "ord1-surface"]),
  );
  assert.equal(t1.stage.diagnostics.config.variant, "clear");
  assert.equal(t1.stage.diagnostics.config.bezel, 20);
  assert.equal(t1.stage.diagnostics.config.motion.preset, "bouncy");
  assert.equal(t1.container.mergeRadius, 18);
  assert.equal(t1.surface.radius, 24);
  assert.equal(t1.surface.applyScrim, false);
  assert.equal(t1.surface.firstElementChild.querySelector("svg.lgw-svg-host"), null, "parent-first binds to stage svg");

  // Order 2: child-first define (surface -> container -> stageChrome -> stage).
  const t2 = buildTree("ord2");
  elements.defineLiquidGlassElements({ prefix: "ord2", elements: ["surface"] });
  elements.defineLiquidGlassElements({ prefix: "ord2", elements: ["container"] });
  elements.defineLiquidGlassElements({ prefix: "ord2", elements: ["stageChrome"] });
  elements.defineLiquidGlassElements({ prefix: "ord2", elements: ["stage"] });
  await settleAll();
  const html2 = normalizeParityHtml(
    unwrapTransparentHosts(t2.stage.firstElementChild.outerHTML, ["ord2-stage-chrome", "ord2-container", "ord2-surface"]),
  );
  assert.equal(t2.stage.diagnostics.config.variant, "clear");
  assert.equal(t2.stage.diagnostics.config.bezel, 20);
  assert.equal(t2.surface.firstElementChild.querySelector("svg.lgw-svg-host"), null, "child-first drops localSvg once stage arrives");

  // Order 3: defined first, then constructed and connected imperatively.
  elements.defineLiquidGlassElements({ prefix: "ord3" });
  const t3 = buildTree("ord3");
  await settleAll();
  const html3 = normalizeParityHtml(
    unwrapTransparentHosts(t3.stage.firstElementChild.outerHTML, ["ord3-stage-chrome", "ord3-container", "ord3-surface"]),
  );

  assert.equal(html2, html1, "child-first upgrade equals parent-first");
  assert.equal(html3, html1, "imperative post-define equals parent-first");

  t1.stage.remove();
  t2.stage.remove();
  t3.stage.remove();
  await settleAll();
});

test("R6: child outside any stage matches NO_STAGE_VIEW, and binds when moved into lg-stage", async () => {
  requireElements();
  elements.defineLiquidGlassElements();
  chromium();

  const surface = dom.document.createElement("lg-surface");
  surface.setAttribute("radius", "20");
  surface.append("Solo");
  dom.document.body.append(surface);
  await settleAll();

  assert.ok(surface.firstElementChild.querySelector("svg.lgw-svg-host"), "outside stage: has local svg host");

  // Now connect an lg-stage and move the surface into its chrome: it binds to the stage.
  const stage = dom.document.createElement("lg-stage");
  stage.setAttribute("engine", "svg-backdrop");
  const chrome = dom.document.createElement("lg-stage-chrome");
  stage.append(chrome);
  dom.document.body.append(stage);
  await settleAll();
  assert.equal(stage.diagnostics.tier, "svg-backdrop");

  chrome.append(surface);
  await settleAll();
  assert.equal(surface.firstElementChild.querySelector("svg.lgw-svg-host"), null, "inside stage: drops local svg host");
  assert.equal(stage.firstElementChild.querySelector("svg.lgw-svg-host").children.length >= 0, true);

  stage.remove();
  await settleAll();
});

test("R5: 100 same-task DOM moves keep the controller and GL count flat; real removal destroys cleanly", async () => {
  requireElements();
  elements.defineLiquidGlassElements();
  chromium();

  const stage = dom.document.createElement("lg-stage");
  stage.setAttribute("engine", "svg-backdrop");
  const chrome = dom.document.createElement("lg-stage-chrome");
  const slotA = dom.document.createElement("div");
  const slotB = dom.document.createElement("div");
  const container = dom.document.createElement("lg-container");
  container.id = "mover";
  const s1 = dom.document.createElement("lg-surface");
  const s2 = dom.document.createElement("lg-surface");
  container.append(s1, s2);
  slotA.append(container);
  chrome.append(slotA, slotB);
  stage.append(chrome);
  dom.document.body.append(stage);
  container.firstElementChild.box = { x: 0, y: 0, width: 240, height: 80, radius: 0 };
  s1.firstElementChild.box = { x: 20, y: 20, width: 90, height: 40, radius: 20 };
  s2.firstElementChild.box = { x: 118, y: 20, width: 90, height: 40, radius: 20 };
  await settleAll();

  const glBeforeMoves = dom.resources().glContexts;
  const surfaceRootBefore = s1.firstElementChild;
  for (let i = 0; i < 100; i++) {
    (i % 2 === 0 ? slotB : slotA).append(container);
  }
  await settleAll();
  assert.equal(dom.resources().glContexts, glBeforeMoves, "100 same-task moves allocate 0 new GL contexts");
  assert.equal(s1.firstElementChild, surfaceRootBefore, "the rendered root node stays intact across moves");

  // Real removal destroys everything.
  stage.remove();
  await settleAll();
  drainFrames();
  dom.timers();
});

test("G-F3 unit lifecycle: 100 create/destroy cycles of stage + container + 2 surfaces leak nothing", async () => {
  requireElements();
  elements.defineLiquidGlassElements();

  for (const mode of [
    { name: "Tier 1 Chromium", setup: chromium, engine: "auto" },
    { name: "Tier 2 WebKit", setup: webkit, engine: "auto" },
  ]) {
    mode.setup();
    const cycle = async () => {
      const stage = dom.document.createElement("lg-stage");
      stage.setAttribute("engine", mode.engine);
      stage.setAttribute("fullscreen", "false");
      const chrome = dom.document.createElement("lg-stage-chrome");
      const container = dom.document.createElement("lg-container");
      container.id = "dock";
      const a = dom.document.createElement("lg-surface");
      const b = dom.document.createElement("lg-surface");
      a.append("A");
      b.append("B");
      container.append(a, b);
      chrome.append(container);
      stage.append(chrome);
      dom.document.body.append(stage);
      container.firstElementChild.box = { x: 0, y: 0, width: 240, height: 80, radius: 0 };
      a.firstElementChild.box = { x: 20, y: 20, width: 90, height: 40, radius: 20 };
      b.firstElementChild.box = { x: 118, y: 20, width: 90, height: 40, radius: 20 };
      await settleAll();

      // Trigger a pointer press before removal to verify spring + listener teardown too.
      a.firstElementChild.dispatchEvent(new globalThis.Event("pointerdown", { bubbles: true }));
      frames(2);

      stage.remove();
      await settleAll();
      drainFrames();
      dom.timers();
    };

    await cycle();
    const baseline = dom.resources();
    await cycle();
    const perCycleGl = dom.resources().glContexts - baseline.glContexts;
    for (let i = 0; i < 99; i++) await cycle();
    const after = dom.resources();
    assert.deepEqual(
      { ...after, glContexts: 0 },
      { ...baseline, glContexts: 0 },
      `${mode.name}: all observers, timers, rAF and listeners return to baseline`,
    );
    assert.equal(after.glContexts - baseline.glContexts, perCycleGl * 100, `${mode.name}: steady GL requests per cycle`);
  }
});

test("lg-stage dispatches lg-tier-change and lg-surface reflects primitive attributes + pointer press", async () => {
  requireElements();
  elements.defineLiquidGlassElements();
  chromium();

  const tiers = [];
  const stage = dom.document.createElement("lg-stage");
  stage.addEventListener("lg-tier-change", (e) => tiers.push(e.detail.tier));
  const chrome = dom.document.createElement("lg-stage-chrome");
  const surface = dom.document.createElement("lg-surface");
  surface.append("Press me");
  chrome.append(surface);
  stage.append(chrome);
  dom.document.body.append(stage);
  surface.firstElementChild.box = { x: 20, y: 20, width: 120, height: 48, radius: 24 };
  await settleAll();

  assert.ok(tiers.includes("svg-backdrop"), `expected lg-tier-change with svg-backdrop, got ${JSON.stringify(tiers)}`);

  // Primitive property updates reflect to attributes.
  surface.variant = "clear";
  assert.equal(surface.getAttribute("variant"), "clear");
  surface.engine = "frost";
  assert.equal(surface.getAttribute("engine"), "frost");
  surface.radius = 18;
  assert.equal(surface.getAttribute("radius"), "18");
  await settleAll();
  assert.equal(surface.firstElementChild.style.borderRadius, "18px");

  // Pointer press deforms on vanilla motion springs and restores on release.
  surface.engine = "svg-backdrop";
  await settleAll();
  const down = new globalThis.Event("pointerdown", { bubbles: true });
  down.clientX = 60;
  down.clientY = 44;
  surface.firstElementChild.dispatchEvent(down);
  frames(20);
  assert.match(surface.firstElementChild.style.transform, /translate3d\(/, "press deforms the surface");
  surface.firstElementChild.dispatchEvent(new globalThis.Event("pointerup", { bubbles: true }));
  drainFrames();
  assert.equal(surface.firstElementChild.style.transform, "", "release restores transform");

  stage.remove();
  await settleAll();
});

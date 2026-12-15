// Phase F-1.7: createButtonController (the body of GlassButton) in plain Node on a counted fake DOM.
//  - It paints the press exactly as GlassButton did: the same transform string, to the same number
//    of decimals, on the micro spring down and the interactive spring back from a gelatinous pull.
//  - A press listens for its release on window, and a release (or destroy) drops those listeners.
//  - The button bakes through the glass controller on Tier 1/2, joins its container's union, and on
//    Tier 0 goes to the stage's bridge with the container's morph group, and leaves it on destroy.
//  - A host that renders (React) runs render() and update() where GlassButton ran its render and
//    its effects, and disconnect() for StrictMode.
//  - G-F3 at unit level: 100 create/press/pull/release/destroy cycles leave every counted resource
//    at its baseline.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const SVG_NS = "http://www.w3.org/2000/svg";

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const { glassDeformationForSize } = await load("src/core/motion.ts");
const hasButton = typeof controllers?.createButtonController === "function";

const skipUnlessBuilt = (t) => {
  if (distBuilt) return false;
  t.skip("dist/ not built yet; run pnpm build:pkg first");
  return true;
};

function chromium() {
  dom.setUserAgent(CHROME_UA, { chromiumAttr: true });
}

function webkit() {
  dom.setUserAgent(SAFARI_UA, { chromiumAttr: false });
}

/** Makes `supportsHtmlInCanvasWebGL()` true: the fake canvas still returns no WebGL2 context. */
function withHicApis(fn) {
  const proto = globalThis.HTMLCanvasElement.prototype;
  const saved = globalThis.WebGL2RenderingContext;
  globalThis.WebGL2RenderingContext = function WebGL2RenderingContext() {};
  globalThis.WebGL2RenderingContext.prototype.texElementSubImage2D = () => {};
  proto.requestPaint = () => {};
  proto.updateElementGeometry = () => {};
  proto.getElementImageDefaultSize = () => ({ width: 0, height: 0 });
  const restore = () => {
    delete proto.requestPaint;
    delete proto.updateElementGeometry;
    delete proto.getElementImageDefaultSize;
    if (saved === undefined) delete globalThis.WebGL2RenderingContext;
    else globalThis.WebGL2RenderingContext = saved;
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

const make = (tag, className) => {
  const el = dom.document.createElement(tag);
  el.className = className;
  return el;
};

/** GlassStage's markup (no Tier 0 canvas) and its controller. */
function mountStage(options = { engine: "auto" }) {
  const host = make("div", "lgw-stage");
  const svg = dom.document.createElementNS(SVG_NS, "svg");
  svg.className = "lgw-svg-host";
  host.append(svg);
  dom.document.body.append(host);
  const stage = controllers.createStageController(host, options, { svgHost: svg });
  return { host, svg, stage };
}

/** GlassContainer's markup: the container and its union layers. */
function containerMarkup(parent) {
  const container = make("div", "lgw-container");
  container.box = { x: 0, y: 0, width: 260, height: 80, radius: 0 };
  const maskSvg = dom.document.createElementNS(SVG_NS, "svg");
  const mask = dom.document.createElementNS(SVG_NS, "mask");
  const maskPath = dom.document.createElementNS(SVG_NS, "path");
  mask.append(maskPath);
  maskSvg.append(mask);
  const unionWrap = make("div", "lgw-container__union");
  const unionBackdrop = make("div", "lgw-container__union-backdrop");
  const unionMirror = dom.document.createElement("canvas");
  unionMirror.className = "lgw-container__union-mirror";
  unionMirror.hidden = true;
  const surfaceCanvas = dom.document.createElement("canvas");
  surfaceCanvas.className = "lgw-container__union-surface lgw-container__union-optics";
  unionWrap.append(unionBackdrop, unionMirror, surfaceCanvas);
  container.append(maskSvg, unionWrap);
  parent.append(container);
  return { container, maskSvg, mask, maskPath, unionWrap, unionBackdrop, unionMirror, surfaceCanvas };
}

const BOX = { x: 20, y: 20, width: 120, height: 46, radius: 23 };
const RIGHT = { x: 148, y: 20, width: 90, height: 46, radius: 23 };

/** GlassButton's markup: the button, its scrim and its touch glow. */
function buttonMarkup(parent, box = BOX) {
  const root = make("button", "lgw-glass-surface lgw-button lgw-button--md");
  root.box = box;
  const scrim = make("span", "lgw-scrim");
  const glow = make("span", "lgw-touch-glow");
  root.append(scrim, glow);
  parent.append(root);
  return { root, glow };
}

// A 60 Hz frame clock: motion times springs from each frame's timestamp.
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

const point = (clientX, clientY = 43) => ({ clientX, clientY });

// GlassButton's transform at rest, and the parts of a pressed one.
const REST = "translate3d(0.00px, 0.00px, 0) scale(1.0000, 1.0000)";
const transformParts = (s) => {
  const m = /^translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\((-?[\d.]+), (-?[\d.]+)\)$/.exec(s);
  assert.ok(m, `GlassButton's transform format: ${s}`);
  return m.slice(1).map(Number);
};
const PRESS_SCALE = glassDeformationForSize(BOX.width, BOX.height, true).pressScale;

test("./controllers exports createButtonController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createButtonController, "function");
});

test("button (vanilla, Tier 1): bakes its glass, presses on the micro spring, pulls and springs back", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const n = buttonMarkup(host);
  const btn = controllers.createButtonController({ root: n.root, glow: n.glow }, stage, null, {});
  assert.equal(btn.el, n.root);
  await settleAll();
  drainFrames();
  const diag = btn.getDiagnostics();
  assert.equal(diag.useHic, false);
  assert.equal(diag.frostOnly, false);
  assert.ok(diag.glass, "the button's glass baked");
  assert.ok(svg.children.length > 0, "its filter lives in the stage's SVG host");
  assert.ok(n.root.hasAttribute("data-lgw-lens"));
  assert.equal(n.root.style.transform, REST, "the rest pose is painted");
  const idle = dom.resources();

  btn.pointerMove(point(80));
  assert.equal(n.root.style.transform, REST, "an unpressed move paints nothing new");
  btn.release();
  assert.deepEqual(dom.resources(), idle, "a release with no press does nothing");

  btn.pointerDown(point(80));
  assert.equal(dom.resources().windowListeners["pointerup|false"], 1, "a press listens for the release on window");
  assert.equal(dom.resources().windowListeners["pointercancel|false"], 1);
  await dom.settle();
  assert.equal(btn.getDiagnostics().pressed, true, "the press re-renders (pressed)");
  assert.ok(dom.resources().rafHandles > 0, "the press springs run on animation frames");
  drainFrames();
  assert.equal(n.root.style.transform, `translate3d(0.00px, 0.00px, 0) scale(${PRESS_SCALE.toFixed(4)}, ${PRESS_SCALE.toFixed(4)})`, "pressed: squashed to the size's press scale");
  assert.equal(n.glow.style.opacity, "0", "the touch glow is painted (kept inert at opacity 0)");

  btn.pointerMove(point(110, 50));
  const [tx, ty, sx, sy] = transformParts(n.root.style.transform);
  assert.ok(tx > 0 && ty > 0, `the pull follows the pointer (${tx}, ${ty})`);
  assert.notEqual(sx, sy, "the pull stretches the glass along the drag");

  // motion caches its clock until the next microtask; a browser runs one between frames.
  await dom.settle();
  btn.release();
  assert.equal(dom.resources().windowListeners["pointerup|false"], undefined, "release drops the window listeners");
  await dom.settle();
  assert.equal(btn.getDiagnostics().pressed, false);
  frames(4);
  const mid = transformParts(n.root.style.transform);
  assert.ok(mid[0] > 0 && mid[0] < tx, `the pull springs back, it does not jump (${mid[0]})`);
  drainFrames();
  assert.equal(n.root.style.transform, REST, "springs settle at rest exactly");
  assert.deepEqual(dom.resources(), idle, "no frame or listener stays");

  // A press that is never released is torn down by destroy().
  btn.pointerDown(point(80));
  frames(2);
  btn.destroy();
  drainFrames();
  stage.destroy();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("button with interactive off: no squash, no pull, still releases its listeners", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = buttonMarkup(host);
  const btn = controllers.createButtonController({ root: n.root, glow: n.glow }, stage, null, { interactive: false });
  await settleAll();
  drainFrames();
  btn.pointerDown(point(80));
  await dom.settle();
  drainFrames();
  btn.pointerMove(point(120, 60));
  assert.equal(n.root.style.transform, REST, "interactive off: the button never deforms");
  btn.release();
  assert.equal(dom.resources().windowListeners["pointerup|false"], undefined);
  btn.destroy();
  stage.destroy();
  host.remove();
});

test("button in a container (Tier 1): it joins the union with a surface and leaves it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const nodes = containerMarkup(host);
  const container = controllers.createContainerController(nodes, stage, { id: "actions" });
  const b = buttonMarkup(nodes.container, BOX);
  const s = buttonMarkup(nodes.container, RIGHT);
  const btn = controllers.createButtonController({ root: b.root, glow: b.glow }, stage, container, {});
  const surface = controllers.createSurfaceController(s.root, stage, container, {}, { glow: s.glow });
  await settleAll();
  assert.equal(nodes.container.getAttribute("data-lgw-union"), "true", "the button and the surface fuse");
  assert.equal(nodes.container.getAttribute("data-lgw-union-count"), "2");

  btn.destroy();
  await settleAll();
  assert.equal(nodes.container.hasAttribute("data-lgw-union"), false, "the button left: the union clears");
  surface.destroy();
  container.destroy();
  stage.destroy();
  drainFrames();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
  host.remove();
});

test("button on Tier 0: pushes GlassButton's glass to the bridge with the container's group, removes it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  await withHicApis(async () => {
    const before = dom.resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const nodes = containerMarkup(host);
    const container = controllers.createContainerController(nodes, stage, { id: "dock", mergeRadius: 18 });
    const n = buttonMarkup(nodes.container);
    const stageResize = dom.resources().windowListeners["resize|false"] ?? 0;
    const btn = controllers.createButtonController({ root: n.root, glow: n.glow }, stage, container, {}, { instanceId: ":r5:" });
    await settleAll();
    const pushed = stage.bridge.getSurfaces();
    assert.equal(pushed.length, 1, "one glass surface on the bridge");
    const [g] = pushed;
    assert.equal(g.kind, "glass");
    assert.equal(g.morphGroup, container.view.morphGroup);
    assert.equal(g.mergeK, 18);
    assert.equal(g.applyScrim, true);
    assert.equal(g.cx, 80);
    assert.equal(g.cy, 43);
    assert.equal(g.w, 120);
    assert.equal(g.h, 46);
    assert.equal(g.radius, 23, "a capsule: half the short side");
    assert.equal(g.touchX, 80, "no touch yet: the glow sits at the centre");
    assert.equal(btn.getDiagnostics().glass, null, "no SVG bake on Tier 0");
    assert.equal(n.root.hasAttribute("data-lgw-lens"), false);
    assert.equal(dom.resources().windowListeners["resize|false"] - stageResize, 1, "Tier 0 re-paints on resize");

    btn.pointerDown(point(60, 40));
    await dom.settle();
    frames(6);
    const [pressedSurface] = stage.bridge.getSurfaces();
    assert.equal(pressedSurface.touchX, 60, "the press moves the glow to the touch");
    assert.ok(pressedSurface.touchGlow > 0, "the glow rises on the micro spring");
    btn.release();

    btn.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    container.destroy();
    stage.destroy();
    drainFrames();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("button under Reduce Motion: no springs, the press scale and the glow jump", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  dom.setMedia("(prefers-reduced-motion: reduce)", true);
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().reducedMotion, true);
  const n = buttonMarkup(host);
  const btn = controllers.createButtonController({ root: n.root, glow: n.glow }, stage, null, {});
  await settleAll();
  drainFrames();
  assert.equal(n.root.style.transform, REST);
  const idle = dom.resources().rafHandles;
  btn.pointerDown(point(80));
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no glow spring");
  assert.equal(btn.getDiagnostics().touchGlow, 0.55, "the glow jumps to 0.55");
  await dom.settle();
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no scale spring");
  assert.equal(n.root.style.transform, `translate3d(0.00px, 0.00px, 0) scale(${PRESS_SCALE.toFixed(4)}, ${PRESS_SCALE.toFixed(4)})`, "the press scale jumps");
  btn.pointerMove(point(120, 60));
  assert.match(n.root.style.transform, /^translate3d\(0\.00px, 0\.00px, 0\)/, "Reduce Motion: no pull");
  btn.release();
  await dom.settle();
  assert.equal(n.root.style.transform, REST, "release jumps back");
  assert.equal(btn.getDiagnostics().touchGlow, 0);
  btn.destroy();
  stage.destroy();
  dom.setMedia("(prefers-reduced-motion: reduce)", false);
  host.remove();
});

test("button (React host): render and update split like GlassButton; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const n = buttonMarkup(host);
  drainFrames();
  const before = dom.resources();
  let flushes = 0;
  const opts = { stageView };
  const btn = controllers.createButtonController(
    { root: () => n.root, glow: () => n.glow, localSvg: () => null },
    stage,
    null,
    opts,
    { instanceId: ":r1:", idBase: ":r2:", hostRenders: true, requestFlush: () => flushes++ },
  );
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  assert.equal(n.root.style.transform, "", "...and paints nothing");
  const r1 = btn.render(opts);
  assert.equal(r1.config, btn.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(btn.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.frostOnly, false);

  btn.render(opts);
  btn.update(opts);
  assert.equal(n.root.style.transform, REST, "the scale effect paints the rest pose");
  btn.render(opts);
  btn.update(opts);
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");
  assert.equal(svg.children.length, 1, "the button's filter baked");

  btn.pointerDown(point(80));
  assert.ok(flushes >= 2, "a press asks the host to render (pressed)");
  assert.equal(btn.getDiagnostics().pressed, true);

  btn.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys the glass and removes its filter");
  drainFrames();
  assert.deepEqual(dom.resources(), before, "disconnect() stops every spring and listener");
  btn.render(opts);
  btn.update(opts);
  btn.render(opts);
  btn.update(opts);
  assert.equal(svg.children.length, 1, "update() after disconnect() runs every effect again");
  btn.destroy();
  drainFrames();
  assert.deepEqual(dom.resources(), before);
  stage.destroy();
  host.remove();
});

const MODES = [
  { name: "Tier 1 (Chromium svg-backdrop)", ua: chromium, options: { engine: "auto" } },
  { name: "Tier 2 forced (gpu-scene)", ua: chromium, options: { engine: "gpu-scene" } },
  { name: "Tier 2 WebKit (svg-content)", ua: webkit, options: { engine: "auto" } },
  { name: "Tier 0 (html-in-canvas bridge)", ua: chromium, options: { engine: "html-in-canvas" }, hic: true },
  { name: "rendering host, StrictMode double effects", ua: chromium, options: { engine: "auto" }, strict: true },
];

for (const mode of MODES) {
  test(`G-F3: 100 button create/press/pull/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasButton) return assert.ok(hasButton, "createButtonController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const nodes = containerMarkup(host);
        const n = buttonMarkup(nodes.container);
        let container;
        let btn;
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          container = controllers.createContainerController(nodes, stage, { stageView }, { hostRenders: true });
          const view = container.render({ stageView }).view;
          const opts = { stageView, containerView: view };
          btn = controllers.createButtonController(n, stage, container, opts, { hostRenders: true, requestFlush: () => {} });
          btn.render(opts);
          container.layout({ stageView });
          btn.update(opts);
          container.update({ stageView });
          btn.disconnect();
          container.disconnect();
          btn.render(opts);
          btn.update(opts);
          container.update({ stageView });
        } else {
          container = controllers.createContainerController(nodes, stage, {});
          btn = controllers.createButtonController(n, stage, container, {});
        }
        await settleAll();
        btn.pointerDown(point(80));
        frames(3);
        btn.pointerMove(point(100, 50));
        frames(1);
        btn.release();
        frames(2);
        // A second press, never released: destroy() tears it down mid-spring.
        btn.pointerDown(point(70));
        frames(1);
        btn.destroy();
        container.destroy();
        stage.destroy();
        drainFrames();
        dom.timers();
        assert.equal(svg.children.length, 0, "no filter stays in the stage's SVG host");
        host.remove();
      };
      await cycle();
      const baseline = dom.resources();
      await cycle();
      const perCycle = dom.resources().glContexts - baseline.glContexts;
      for (let i = 0; i < 99; i++) await cycle();
      const after = dom.resources();
      assert.deepEqual({ ...after, glContexts: 0 }, { ...baseline, glContexts: 0 });
      assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
      assert.equal(baseline.timeouts, 0, "no timer stays pending");
      assert.equal(after.windowListeners["pointerup|false"], undefined, "no release listener stays on window");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}

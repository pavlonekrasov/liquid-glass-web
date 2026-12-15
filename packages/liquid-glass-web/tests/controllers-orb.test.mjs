// Phase F-1.6: createOrbController (the body of GlassOrb) in plain Node on a counted fake DOM.
//  - It paints the orb's transform exactly as GlassOrb did: offset, press scale, gelatinous pull and
//    merge-flight stretch, to the same number of decimals.
//  - merged / mergeOffsetPx run the morph spring; a press runs the micro spring, a release the
//    interactive spring; every spring comes from vanilla `motion` and lets go of its frames.
//  - The orb joins its container's union (the tab bar fusion) through the container controller it is
//    handed, and on Tier 0 goes to the stage's bridge with the container's morph group.
//  - A host that renders (React) runs render() and update() where GlassOrb ran its render and its
//    effects, and disconnect() for StrictMode.
//  - G-F3 at unit level: 100 create/press/merge/destroy cycles leave every counted resource at its baseline.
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
const hasOrb = typeof controllers?.createOrbController === "function";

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
function containerMarkup(parent, box = { x: 0, y: 0, width: 300, height: 80, radius: 0 }) {
  const container = make("div", "lgw-container");
  container.box = box;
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

// The tab bar's pill and the orb beside it (lg, 60 px), 8 px apart: close enough to fuse at 22 px.
const BAR = { x: 20, y: 10, width: 200, height: 60, radius: 30 };
const ORB = { x: 228, y: 10, width: 60, height: 60, radius: 30 };

/** GlassOrb's markup: the button and its touch glow (the stage owns the SVG host). */
function orbMarkup(parent, box = ORB) {
  const root = make("button", "lgw-glass-surface lgw-orb lgw-orb--lg");
  root.box = box;
  const glow = make("span", "lgw-touch-glow");
  root.append(make("span", "lgw-scrim"), glow);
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

const REST = "translate3d(0.00px, 0.00px, 0) scale(1.0000, 1.0000)";
const MERGED = "translate3d(-11.00px, 0.00px, 0) scale(1.0000, 1.0000)";
const parse = (transform) => {
  const m = /^translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\((-?[\d.]+), (-?[\d.]+)\)$/.exec(transform);
  assert.ok(m, `GlassOrb's transform shape: ${transform}`);
  return { tx: Number(m[1]), ty: Number(m[2]), sx: Number(m[3]), sy: Number(m[4]) };
};

test("./controllers exports createOrbController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createOrbController, "function");
});

test("orb (vanilla, Tier 1): paints GlassOrb's rest pose, bakes its glass, and destroy releases it all", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const n = orbMarkup(host);
  const orb = controllers.createOrbController(n, stage, null, {});
  assert.equal(orb.el, n.root);
  assert.equal(n.root.style.transform, REST, "the orb rests where it stands, at scale 1");
  await settleAll();
  const diag = orb.getDiagnostics();
  assert.equal(diag.useHic, false);
  assert.equal(diag.frostOnly, false);
  assert.equal(diag.diameter, 60, "size lg (default) is 60 px");
  assert.ok(diag.glass, "the orb's glass baked");
  assert.equal(svg.children.length, 1, "its filter lives in the stage's SVG host");
  assert.ok(n.root.hasAttribute("data-lgw-lens"));
  const small = controllers.createOrbController({ root: null }, null, null, { size: "sm" });
  assert.equal(small.getDiagnostics().diameter, 52, "size sm is 52 px");
  small.destroy();

  orb.destroy();
  stage.destroy();
  drainFrames();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("orb merge: starts merged at -11 px, detaches on the morph spring with flight stretch, re-merges at a new offset", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = orbMarkup(host);
  const orb = controllers.createOrbController(n, stage, null, { merged: true });
  assert.equal(n.root.style.transform, MERGED, "merged at mount: no flight, it starts at mergeOffsetPx");
  await settleAll();
  drainFrames();
  const idle = dom.resources();

  orb.update({ merged: false });
  assert.ok(dom.resources().rafHandles > 0, "detaching runs the morph spring");
  frames(6);
  const mid = parse(n.root.style.transform);
  assert.ok(mid.tx > -11 && mid.tx < 0, `mid-flight offset (${mid.tx})`);
  assert.ok(mid.sx > 1 && mid.sy < 1, `velocity stretches along the flight (${mid.sx}, ${mid.sy})`);
  // Interrupt mid-flight: the merge spring hands the flight velocity over.
  orb.update({ merged: true, mergeOffsetPx: -20 });
  drainFrames();
  await dom.settle(); // motion calls onComplete after the last frame
  assert.equal(n.root.style.transform, "translate3d(-20.00px, 0.00px, 0) scale(1.0000, 1.0000)");
  assert.equal(orb.getDiagnostics().offsetX, -20);
  assert.deepEqual(dom.resources(), idle, "the spring settled and let go of its frames");

  orb.update({ interactive: false, merged: false });
  frames(6);
  const flat = parse(n.root.style.transform);
  assert.ok(flat.tx > -20 && flat.tx < 0);
  assert.equal(flat.sx, 1, "interactive off: no flight stretch");
  assert.equal(flat.sy, 1);
  drainFrames();
  orb.destroy();
  stage.destroy();
  host.remove();
});

test("orb press: squash on micro, gelatinous pull while held, spring back on release; window listeners come and go", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = orbMarkup(host);
  const before = dom.resources();
  const orb = controllers.createOrbController(n, stage, null, {});
  await settleAll();
  drainFrames();
  const idle = dom.resources();

  orb.pointerDown({ clientX: 258, clientY: 40 });
  assert.equal(dom.resources().windowListeners["pointerup|false"], 1, "a press listens for the release on window");
  assert.equal(dom.resources().windowListeners["pointercancel|false"], 1);
  await dom.settle();
  assert.equal(orb.getDiagnostics().pressed, true);
  frames(30);
  const squashed = parse(n.root.style.transform);
  assert.ok(squashed.sx < 1 && squashed.sx === squashed.sy, `press compression (${squashed.sx})`);

  orb.pointerMove({ clientX: 290, clientY: 52 });
  const pulled = parse(n.root.style.transform);
  assert.ok(pulled.tx > 0 && pulled.ty > 0, `the orb follows the finger (${pulled.tx}, ${pulled.ty})`);
  assert.notEqual(pulled.sx, pulled.sy, "and stretches toward it");

  orb.release();
  assert.equal(dom.resources().windowListeners["pointerup|false"], undefined, "release drops the window listeners");
  await dom.settle();
  assert.equal(orb.getDiagnostics().pressed, false);
  drainFrames();
  assert.equal(n.root.style.transform, REST, "pull and squash spring back to rest exactly");
  assert.deepEqual(dom.resources(), idle, "springs settled: no frame stays scheduled");

  // A press that is never released is torn down by destroy().
  orb.pointerDown({ clientX: 258, clientY: 40 });
  frames(3);
  orb.destroy();
  drainFrames();
  assert.deepEqual(dom.resources(), before, "destroy() stops the springs and the release listeners");
  stage.destroy();
  host.remove();
});

test("orb + tab bar in a container (Tier 1): the orb joins the union and fuses; leaving it clears the union", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const nodes = containerMarkup(host);
  const container = controllers.createContainerController(nodes, stage, { id: "dock" });
  // The tab bar's pill registers as a glass surface would.
  const bar = make("div", "lgw-glass-surface");
  bar.box = BAR;
  nodes.container.append(bar);
  const barSurface = controllers.createSurfaceController(bar, stage, container, {});
  const n = orbMarkup(nodes.container);
  const orb = controllers.createOrbController(n, stage, container, { merged: true });
  await settleAll();
  drainFrames();
  await settleAll();
  assert.equal(nodes.container.getAttribute("data-lgw-union"), "true", "the orb fuses with the bar");
  assert.equal(nodes.container.getAttribute("data-lgw-union-count"), "2");
  assert.equal(container.getDiagnostics().capsules, 2);

  orb.destroy();
  await settleAll();
  assert.equal(nodes.container.hasAttribute("data-lgw-union"), false, "the orb leaves: one surface, no union");
  barSurface.destroy();
  container.destroy();
  stage.destroy();
  drainFrames();
  dom.timers();
  assert.equal(svg.children.length, 0);
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
  host.remove();
});

test("orb on Tier 0: goes to the stage's bridge in its container's morph group, and leaves it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  await withHicApis(async () => {
    const before = dom.resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const nodes = containerMarkup(host);
    const container = controllers.createContainerController(nodes, stage, { id: "dock", mergeRadius: 18 });
    const stageResize = dom.resources().windowListeners["resize|false"] ?? 0;
    const n = orbMarkup(nodes.container);
    const orb = controllers.createOrbController(n, stage, container, {}, { orbId: ":r5:" });
    await settleAll();
    const pushed = stage.bridge.getSurfaces();
    assert.equal(pushed.length, 1, "one glass surface on the bridge");
    assert.equal(pushed[0].kind, "glass");
    assert.equal(pushed[0].morphGroup, container.view.morphGroup);
    assert.equal(pushed[0].mergeK, 18);
    assert.equal(pushed[0].applyScrim, false);
    assert.equal(pushed[0].w, 60);
    assert.equal(pushed[0].h, 60);
    assert.equal(pushed[0].radius, 30);
    assert.equal(pushed[0].cx, 258);
    assert.equal(pushed[0].cy, 40);
    assert.equal(orb.getDiagnostics().glass, null, "no SVG bake on Tier 0");
    assert.equal(n.root.hasAttribute("data-lgw-lens"), false);
    assert.equal(dom.resources().windowListeners["resize|false"] - stageResize, 1, "Tier 0 re-paints on resize");
    orb.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    container.destroy();
    stage.destroy();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("orb under Reduce Motion: merge and press land at once, the glow jumps to 0.6", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  dom.setMedia("(prefers-reduced-motion: reduce)", true);
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().reducedMotion, true);
  const n = orbMarkup(host);
  const orb = controllers.createOrbController(n, stage, null, {});
  await settleAll();
  drainFrames();
  const idle = dom.resources().rafHandles;
  orb.update({ merged: true });
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no morph spring");
  assert.equal(n.root.style.transform, MERGED);
  orb.pointerDown({ clientX: 258, clientY: 40 });
  await dom.settle();
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no press spring");
  orb.pointerMove({ clientX: 290, clientY: 52 });
  assert.equal(parse(n.root.style.transform).tx, -11, "Reduce Motion: no pull");
  orb.release();
  orb.destroy();
  stage.destroy();
  dom.setMedia("(prefers-reduced-motion: reduce)", false);
  host.remove();
});

test("orb (React host): render and update split like GlassOrb; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const n = orbMarkup(host);
  drainFrames();
  const before = dom.resources();
  let flushes = 0;
  const opts = { merged: true, stageView };
  const orb = controllers.createOrbController(
    { root: () => n.root, glow: () => n.glow },
    stage,
    null,
    opts,
    { orbId: ":r1:", idBase: ":r2:", hostRenders: true, requestFlush: () => flushes++ },
  );
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  assert.equal(n.root.style.transform, "", "...and paints nothing");
  const r1 = orb.render(opts);
  assert.equal(r1.config, orb.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(orb.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.frostOnly, false);
  assert.equal(orb.render({ ...opts, size: "md" }).diameter, 56);

  orb.render(opts);
  orb.update(opts);
  assert.equal(n.root.style.transform, MERGED, "the merge effect paints the merged pose");
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");
  orb.render(opts);
  orb.update(opts);
  assert.equal(svg.children.length, 1, "the orb's filter baked");

  const f = flushes;
  orb.pointerDown({ clientX: 258, clientY: 40 });
  assert.ok(flushes > f, "a press asks the host to render (pressed)");
  assert.equal(orb.getDiagnostics().pressed, true);
  orb.render(opts);
  orb.update(opts);
  assert.ok(dom.resources().rafHandles > 0, "the pressed commit starts the squash spring");

  orb.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys the glass and removes its filter");
  drainFrames();
  assert.deepEqual(dom.resources(), before, "disconnect() stops every spring and listener");
  orb.render(opts);
  orb.update(opts);
  orb.render(opts);
  orb.update(opts);
  assert.equal(svg.children.length, 1, "update() after disconnect() runs every effect again");
  orb.destroy();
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
  test(`G-F3: 100 container + orb create/press/merge/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasOrb) return assert.ok(hasOrb, "createOrbController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const nodes = containerMarkup(host);
        const n = orbMarkup(nodes.container);
        let container;
        let orb;
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          container = controllers.createContainerController(nodes, stage, { stageView }, { hostRenders: true });
          const view = container.render({ stageView }).view;
          const opts = { merged: true, stageView, containerView: view };
          orb = controllers.createOrbController(n, stage, container, opts, { hostRenders: true, requestFlush: () => {} });
          orb.render(opts);
          container.layout({ stageView });
          orb.update(opts);
          container.update({ stageView });
          orb.disconnect();
          container.disconnect();
          orb.render(opts);
          orb.update(opts);
          container.update({ stageView });
        } else {
          container = controllers.createContainerController(nodes, stage, {});
          orb = controllers.createOrbController(n, stage, container, { merged: true });
        }
        await settleAll();
        orb.pointerDown({ clientX: 258, clientY: 40 });
        frames(2);
        orb.pointerMove({ clientX: 270, clientY: 44 });
        orb.update({ merged: false });
        frames(3);
        // Children go first, then their container, then the stage (a host that unmounts bottom-up).
        orb.destroy();
        container.destroy();
        stage.destroy();
        drainFrames();
        dom.timers();
        assert.equal(svg.children.length, 0, "no filter stays in the stage's SVG host");
        host.remove();
      };
      await cycle(); // warm the shared singletons (render host, ProMotion, union encode canvas)
      const baseline = dom.resources();
      await cycle();
      const perCycle = dom.resources().glContexts - baseline.glContexts;
      for (let i = 0; i < 99; i++) await cycle();
      const after = dom.resources();
      assert.deepEqual({ ...after, glContexts: 0 }, { ...baseline, glContexts: 0 });
      assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
      assert.equal(baseline.timeouts, 0, "no timer stays pending");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle, none piling up");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}

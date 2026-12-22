// Phase F-1.3: createContainerController (the body of GlassContainer) and createSurfaceController
// (the body of GlassSurface) in plain Node on a counted fake DOM.
//  - render() derives what the components derived while rendering (ids, the container context with
//    the same identities, the resolved config); update() runs their effects in order.
//  - A host that renders (React) commits what its last render saw: the surface's `onDiagnostics`
//    sees a bake one commit after it lands, as GlassSurface's diag effect did.
//  - Children register with the container and fuse; Tier 0 surfaces push to the stage's bridge.
//  - Press springs run on vanilla `motion` and release every listener and frame.
//  - G-F3 at unit level: 100 create/destroy cycles leave every counted resource at its baseline.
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
const hasContainer = Boolean(controllers?.createContainerController && controllers?.createSurfaceController);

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

const div = (className) => {
  const el = dom.document.createElement("div");
  el.className = className;
  return el;
};

/** GlassStage's markup (no Tier 0 canvas) and its controller. */
function mountStage(options = { engine: "auto" }) {
  const host = div("lgw-stage");
  const svg = dom.document.createElementNS(SVG_NS, "svg");
  svg.className = "lgw-svg-host";
  host.append(svg);
  dom.document.body.append(host);
  const stage = controllers.createStageController(host, options, { svgHost: svg });
  return { host, svg, stage };
}

/** GlassContainer's markup: the container and its union layers. */
function containerMarkup(parent, box = { x: 0, y: 0, width: 240, height: 80, radius: 0 }) {
  const container = div("lgw-container");
  container.box = box;
  const maskSvg = dom.document.createElementNS(SVG_NS, "svg");
  const mask = dom.document.createElementNS(SVG_NS, "mask");
  const maskPath = dom.document.createElementNS(SVG_NS, "path");
  mask.append(maskPath);
  maskSvg.append(mask);
  const unionWrap = div("lgw-container__union");
  const unionBackdrop = div("lgw-container__union-backdrop");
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

/** GlassSurface's markup: the surface and its touch glow. */
function surfaceMarkup(parent, box) {
  const el = div("lgw-glass-surface");
  el.box = box;
  const glow = dom.document.createElement("span");
  glow.className = "lgw-touch-glow";
  el.append(glow);
  parent.append(el);
  return { el, glow };
}

const LEFT = { x: 20, y: 20, width: 90, height: 40, radius: 20 };
const RIGHT = { x: 118, y: 20, width: 90, height: 40, radius: 20 };

// A 60 Hz frame clock: motion times springs from each frame's timestamp, so every fake frame moves
// the clock 16.7 ms forward (back-to-back real frames would be microseconds apart).
const realNow = performance.now.bind(performance);
let clockSkew = 0;
performance.now = () => realNow() + clockSkew;
function frames(n = 1) {
  for (let i = 0; i < n; i++) {
    clockSkew += 1000 / 60;
    dom.frames(1);
  }
}

/** Lets the vanilla flushes, the settle timer and a few frames run. */
async function settleAll() {
  for (let i = 0; i < 4; i++) {
    await dom.settle();
    frames(1);
    dom.timers();
  }
  await dom.settle();
}

/** Runs frames until no animation frame is pending (springs settled), at most `cap`. */
function drainFrames(cap = 2000) {
  for (let i = 0; i < cap && dom.resources().rafHandles > 0; i++) frames(1);
}

test("./controllers exports createContainerController and createSurfaceController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createContainerController, "function");
  assert.equal(typeof controllers.createSurfaceController, "function");
});

test("container (vanilla, Tier 1): two surfaces register and fuse into one union", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createContainerController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "svg-backdrop");

  const nodes = containerMarkup(host);
  const container = controllers.createContainerController(nodes, stage, { id: "nav" });
  assert.equal(container.el, nodes.container);
  const view = container.view;
  assert.equal(view.id, "nav");
  assert.equal(view.mergeRadius, 22, "default merge radius is GLASS_PHYSICS.sminMergeRadiusPx");
  assert.equal(view.morphGroup, 1, "the stage hands out morph group 1 for the first container");
  assert.equal(container.getDiagnostics().enableCssUnion, true);

  const a = surfaceMarkup(nodes.container, LEFT);
  const b = surfaceMarkup(nodes.container, RIGHT);
  const sa = controllers.createSurfaceController(a.el, stage, container, {}, { glow: a.glow });
  const sb = controllers.createSurfaceController(b.el, stage, container, {}, { glow: b.glow });
  await settleAll();

  assert.equal(nodes.container.getAttribute("data-lgw-union"), "true", "two surfaces fuse");
  assert.equal(nodes.container.getAttribute("data-lgw-union-count"), "2");
  assert.equal(nodes.unionWrap.style.display, "block");
  assert.ok((nodes.maskPath.getAttribute("d") ?? "").length > 10, "the union contour is drawn into the mask");
  const unionFilters = svg.children.filter((c) => (c.getAttribute("id") ?? "").startsWith("lgw-union-disp-"));
  assert.equal(unionFilters.length, 1, "the union displacement filter lives in the stage's SVG host");
  assert.equal(container.getDiagnostics().fused, true);
  assert.equal(container.getDiagnostics().capsules, 2);
  assert.equal(container.getDiagnostics().displacement, "settled", "the settle timer baked the unified polySmin map");
  assert.ok(sa.getDiagnostics(), "the surface's glass baked");
  assert.ok(a.el.hasAttribute("data-lgw-lens"));

  sb.destroy();
  await settleAll();
  assert.equal(nodes.container.hasAttribute("data-lgw-union"), false, "one surface left: the union clears");

  sa.destroy();
  container.destroy();
  stage.destroy();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("container render(): the context keeps GlassContainer's identities; mergeRadius 0 turns the union off", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createContainerController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const nodes = containerMarkup(host);
  let morphCalls = 0;
  const stageView = stage.getDiagnostics();
  const counted = { ...stageView, registerMorphGroup: (id) => (morphCalls++, stageView.registerMorphGroup(id)) };
  const container = controllers.createContainerController(nodes, stage, { stageView: counted }, { idBase: ":r7:", hostRenders: true });
  const a = container.render({ stageView: counted });
  const b = container.render({ stageView: counted });
  assert.equal(a.view, b.view, "the context value keeps its identity across equal renders");
  assert.equal(a.view.registerUnionElement, b.view.registerUnionElement);
  assert.equal(a.view.id, ":r7:", "no id: the host's own id (React's useId)");
  assert.equal(a.unionMaskId, "lgw-union-mask-r7", "ids are sanitized like GlassContainer's");
  assert.equal(morphCalls, 1, "registerMorphGroup runs once, like useMemo");

  const off = container.render({ stageView: counted, mergeRadius: 0 });
  assert.notEqual(off.view, a.view);
  assert.equal(off.view.morphGroup, 0, "mergeRadius 0: no morph group");
  assert.equal(off.enableCssUnion, false);

  const frost = container.render({ stageView: { ...counted, tier: "frost" } });
  assert.equal(frost.enableCssUnion, false, "frost tier: no union");
  const hic = container.render({ stageView: { ...counted, hicBridge: stage.bridge } });
  assert.equal(hic.enableCssUnion, false, "Tier 0 draws unions in its own shader");

  container.destroy();
  stage.destroy();
  host.remove();
});

test("container (React host, Chromium auto): skips commit-1 Tier 2 union mirror & WebGL2 until stage settles", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createContainerController exists");
  chromium();

  // Mount a fresh rendering-host stage so commit 1 sees the SSR pre-capabilities state (tier="svg-content").
  const h1 = div("lgw-stage");
  const s1 = dom.document.createElementNS(SVG_NS, "svg");
  s1.className = "lgw-svg-host";
  h1.append(s1);
  dom.document.body.append(h1);
  const reactStage = controllers.createStageController(() => h1, { engine: "auto" }, {
    svgHost: () => s1,
    hostRenders: true,
    requestFlush: () => {},
  });
  const stageView1 = reactStage.render({ engine: "auto" });
  assert.equal(stageView1.tier, "svg-content", "commit 1 starts in SSR-safe svg-content before capabilities run");
  assert.equal(stageView1.capabilities.chromiumSvgBackdrop, false);

  const nodes = containerMarkup(h1);
  const a = surfaceMarkup(nodes.container, LEFT);
  const b = surfaceMarkup(nodes.container, RIGHT);
  const before = dom.resources();

  const container = controllers.createContainerController(
    nodes,
    reactStage,
    { id: "nav", stageView: stageView1 },
    { hostRenders: true },
  );
  const snap1 = container.render({ id: "nav", stageView: stageView1 });
  assert.equal(snap1.enableCssUnion, true, "SSR/hydration markup keeps enableCssUnion true (zero hydration mismatch)");
  const sa = controllers.createSurfaceController(
    a.el,
    reactStage,
    container,
    { stageView: stageView1, containerView: snap1.view },
    { glow: a.glow, hostRenders: true, requestFlush: () => {} },
  );
  const sb = controllers.createSurfaceController(
    b.el,
    reactStage,
    container,
    { stageView: stageView1, containerView: snap1.view },
    { glow: b.glow, hostRenders: true, requestFlush: () => {} },
  );
  try {
    sa.render({ stageView: stageView1, containerView: snap1.view });
    sb.render({ stageView: stageView1, containerView: snap1.view });
    container.layout({ id: "nav", stageView: stageView1 });
    sa.update({ stageView: stageView1, containerView: snap1.view });
    sb.update({ stageView: stageView1, containerView: snap1.view });
    container.update({ id: "nav", stageView: stageView1 });

    assert.equal(container.getDiagnostics().fused, false, "commit 1 on Chromium auto must not fuse prematurely as Tier 2");
    assert.equal(nodes.container.hasAttribute("data-lgw-union"), false);
    assert.equal(dom.resources().glContexts, before.glContexts, "0 WebGL2 contexts allocated during commit-1 Chromium hydration");
    assert.equal(dom.resources().timeouts, before.timeouts, "0 settle timers scheduled during commit-1 Chromium hydration");

    // Commit 2: parent GlassStage capabilities effect settles to Tier 1 (svg-backdrop).
    reactStage.update({ engine: "auto" });
    const stageView2 = reactStage.render({ engine: "auto" });
    assert.equal(stageView2.tier, "svg-backdrop");
    const snap2 = container.render({ id: "nav", stageView: stageView2 });
    sa.render({ stageView: stageView2, containerView: snap2.view });
    sb.render({ stageView: stageView2, containerView: snap2.view });
    container.layout({ id: "nav", stageView: stageView2 });
    sa.update({ stageView: stageView2, containerView: snap2.view });
    sb.update({ stageView: stageView2, containerView: snap2.view });
    container.update({ id: "nav", stageView: stageView2 });
    await settleAll();

    assert.equal(container.getDiagnostics().fused, true, "commit 2 fuses cleanly once Chromium tier settles to Tier 1");
    assert.equal(container.getDiagnostics().displacement, "settled");
    assert.equal(nodes.container.getAttribute("data-lgw-union"), "true");
  } finally {
    sb.destroy();
    sa.destroy();
    container.destroy();
    reactStage.destroy();
    h1.remove();
  }
});

test("surface (React host): onDiagnostics sees a bake one commit after it lands; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createSurfaceController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const { el, glow } = surfaceMarkup(host, LEFT);
  const before = dom.resources();
  let flushes = 0;
  const calls = [];
  const onDiagnostics = (d) => calls.push(d);
  const opts = { stageView, onDiagnostics };
  const surface = controllers.createSurfaceController(() => el, stage, null, opts, {
    idBase: ":r2:",
    surfaceId: ":r1:",
    glow: () => glow,
    hostRenders: true,
    requestFlush: () => flushes++,
  });
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  const r1 = surface.render(opts);
  assert.equal(r1.config, surface.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(surface.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.frostOnly, false);

  surface.render(opts);
  surface.update(opts);
  assert.deepEqual(calls, [null], "the first commit reports no bake yet, as GlassSurface did");
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");

  surface.render(opts);
  surface.update(opts);
  assert.ok(surface.getDiagnostics(), "the bake landed in the second commit");
  assert.deepEqual(calls, [null], "...but this commit's diag effect saw its render's diag (null)");
  surface.render(opts);
  surface.update(opts);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], surface.getDiagnostics(), "the next commit reports it");

  surface.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys the glass and removes its filter");
  assert.deepEqual(dom.resources(), before, "disconnect() releases every listener and observer");
  surface.render(opts);
  surface.update(opts);
  surface.render(opts);
  surface.update(opts);
  assert.equal(svg.children.length, 1, "update() after disconnect() runs every effect again: a new glass, a new filter");
  surface.destroy();
  assert.deepEqual(dom.resources(), before);
  stage.destroy();
  host.remove();
});

test("surface on Tier 0: pushes its geometry to the stage's bridge and removes it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createSurfaceController exists");
  chromium();
  await withHicApis(async () => {
    const before = dom.resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const nodes = containerMarkup(host);
    const container = controllers.createContainerController(nodes, stage, { id: "dock", mergeRadius: 18 });
    assert.equal(container.getDiagnostics().enableCssUnion, false, "Tier 0 fuses in its own shader");
    const { el, glow } = surfaceMarkup(nodes.container, LEFT);
    const surface = controllers.createSurfaceController(el, stage, container, { applyScrim: false });
    await settleAll();
    const pushed = stage.bridge.getSurfaces();
    assert.equal(pushed.length, 1, "one glass surface on the bridge");
    assert.equal(pushed[0].kind, "glass");
    assert.equal(pushed[0].morphGroup, container.view.morphGroup);
    assert.equal(pushed[0].mergeK, 18);
    assert.equal(pushed[0].applyScrim, false);
    assert.equal(pushed[0].w, LEFT.width);
    assert.equal(pushed[0].radius, LEFT.radius);
    assert.equal(el.hasAttribute("data-lgw-lens"), false, "no SVG bake on Tier 0");
    assert.equal(dom.resources().windowListeners["resize|false"], 1, "Tier 0 re-pushes on resize");
    void glow;

    surface.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    container.destroy();
    stage.destroy();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("surface press: vanilla motion springs deform and release, then every frame and listener is gone", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createSurfaceController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const { el, glow } = surfaceMarkup(host, LEFT);
  const before = dom.resources();
  const surface = controllers.createSurfaceController(el, stage, null, { transform: "rotate(1deg)" }, { glow });
  await settleAll();
  drainFrames();
  const idle = dom.resources();

  surface.pointerDown({ clientX: 60, clientY: 40 });
  assert.equal(dom.resources().windowListeners["pointerup|false"], 1, "a press listens for the release on window");
  assert.equal(dom.resources().windowListeners["pointercancel|false"], 1);
  assert.ok(dom.resources().rafHandles > 0, "the press springs run on animation frames");
  frames(30);
  assert.match(el.style.transform, /^rotate\(1deg\) translate3d\(/, "the motion transform follows the host's own transform");
  assert.equal(glow.style.opacity, "0", "the touch glow is painted (kept inert at opacity 0)");

  surface.pointerMove({ clientX: 90, clientY: 46 });
  frames(5);
  surface.release();
  assert.equal(dom.resources().windowListeners["pointerup|false"], undefined, "release drops the window listeners");
  drainFrames();
  assert.equal(el.style.transform, "rotate(1deg)", "at rest the host's transform is restored exactly");
  assert.deepEqual(dom.resources(), idle, "springs settled: no frame stays scheduled");

  // A press that is never released is torn down by destroy().
  surface.pointerDown({ clientX: 60, clientY: 40 });
  surface.destroy();
  drainFrames();
  assert.deepEqual(dom.resources(), before, "destroy() stops the springs and the release listeners");
  stage.destroy();
  host.remove();
});

test("surface press under Reduce Motion: no springs, the glow jumps to half", async (t) => {
  if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createSurfaceController exists");
  chromium();
  dom.setMedia("(prefers-reduced-motion: reduce)", true);
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().reducedMotion, true);
  const { el, glow } = surfaceMarkup(host, LEFT);
  const surface = controllers.createSurfaceController(el, stage, null, {}, { glow });
  await settleAll();
  drainFrames();
  const idle = dom.resources().rafHandles;
  surface.pointerDown({ clientX: 60, clientY: 40 });
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no spring frames");
  assert.equal(el.style.transform, "", "no press deformation");
  surface.release();
  surface.destroy();
  stage.destroy();
  dom.setMedia("(prefers-reduced-motion: reduce)", false);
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
  test(`G-F3: 100 container + 2 surface create/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasContainer) return assert.ok(hasContainer, "createContainerController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const nodes = containerMarkup(host);
        const a = surfaceMarkup(nodes.container, LEFT);
        const b = surfaceMarkup(nodes.container, RIGHT);
        let container;
        let surfaces;
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          container = controllers.createContainerController(nodes, stage, { stageView }, { hostRenders: true });
          const view = container.render({ stageView }).view;
          const opts = { stageView, containerView: view };
          surfaces = [a, b].map(({ el, glow }) =>
            controllers.createSurfaceController(el, stage, container, opts, { glow, hostRenders: true, requestFlush: () => {} }),
          );
          for (const s of surfaces) s.render(opts);
          container.layout({ stageView });
          for (const s of surfaces) s.update(opts);
          container.update({ stageView });
          for (const s of surfaces) s.disconnect();
          container.disconnect();
          for (const s of surfaces) {
            s.render(opts);
            s.update(opts);
          }
          container.update({ stageView });
        } else {
          container = controllers.createContainerController(nodes, stage, {});
          surfaces = [a, b].map(({ el, glow }) => controllers.createSurfaceController(el, stage, container, {}, { glow }));
        }
        await settleAll();
        surfaces[0].pointerDown({ clientX: 50, clientY: 40 });
        frames(3);
        // Children go first, then their container, then the stage (a host that unmounts bottom-up).
        for (const s of surfaces) s.destroy();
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
      assert.equal(baseline.timeouts, 0, "no settle timer stays pending");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle, none piling up");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}

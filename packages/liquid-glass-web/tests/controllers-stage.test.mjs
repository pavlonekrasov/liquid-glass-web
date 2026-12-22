// Phase F-1.2: createStageController (the body of GlassStage) and createHicStageController (the
// body of HicStage) in plain Node on a counted fake DOM.
//  - render() derives what GlassStage derived while rendering (tier, config, legibility, the
//    stage callbacks) with the same identities; update() runs GlassStage's effects in order.
//  - A host that renders (React) commits what its last render saw, and nothing runs before the
//    host's first update(). disconnect() + update() re-runs every effect with state kept (StrictMode).
//  - G-F3 at unit level: 100 create/destroy cycles leave every counted resource at its baseline.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;

const skipUnlessBuilt = (t) => {
  if (distBuilt) return false;
  t.skip("dist/ not built yet; run pnpm build:pkg first");
  return true;
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const REDUCED_TRANSPARENCY = "(prefers-reduced-transparency: reduce)";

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

function stageHost() {
  const host = dom.document.createElement("div");
  host.className = "lgw-stage";
  const svg = dom.document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.className = "lgw-svg-host";
  host.append(svg);
  dom.document.body.append(host);
  return { host, svg };
}

function hicNodes(host) {
  const canvas = dom.document.createElement("canvas");
  const scene = dom.document.createElement("div");
  const chrome = dom.document.createElement("div");
  canvas.append(scene, chrome);
  host.append(canvas);
  return { canvas, scene, chrome };
}

test("./controllers exports createStageController and createHicStageController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createStageController, "function");
  assert.equal(typeof controllers.createHicStageController, "function");
});

test("createStageController (vanilla): commits on create, resolves the tier from capabilities", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { host, svg } = stageHost();
  const tiers = [];
  const before = dom.resources();
  const stage = controllers.createStageController(host, { engine: "auto", onTierChange: (tier) => tiers.push(tier) }, { svgHost: svg });
  assert.equal(stage.el, host);
  assert.equal(stage.svgHost, svg, "the stage hands children its SVG host");
  assert.equal(dom.resources().mediaListeners - before.mediaListeners, 4, "the 4 accessibility queries are watched");

  await dom.settle();
  const snap = stage.getDiagnostics();
  assert.equal(snap.tier, "svg-backdrop", "Chromium without HTML-in-canvas: Tier 1");
  assert.equal(snap.capabilities.chromiumSvgBackdrop, true);
  assert.equal(snap.useHic, false);
  assert.equal(snap.hicBridge, null, "no Tier 0 bridge off html-in-canvas");
  assert.deepEqual(snap.attributes, {
    "data-lgw-tier": "svg-backdrop",
    "data-fg": snap.effectiveFg,
    "data-adaptive-a11y": snap.config.adaptiveContrast ? "true" : "false",
    "data-hic-webgl": "false",
  });
  assert.deepEqual(tiers, ["svg-content", "svg-backdrop"], "onTierChange sees the first render's tier, then the real one");

  dom.setMedia(REDUCED_TRANSPARENCY, true);
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "frost", "Reduce Transparency picks frost");
  assert.equal(tiers.at(-1), "frost");
  dom.setMedia(REDUCED_TRANSPARENCY, false);
  await dom.settle();

  stage.destroy();
  assert.deepEqual(dom.resources(), before, "destroy() releases every listener");
  host.remove();
});

test("chrome-only stage (hasScene: false, engine: auto) skips Tier 0 HicStage on Chromium and allocates 0 WebGL2 contexts", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  await withHicApis(async () => {
    const { host, svg } = stageHost();
    const hic = hicNodes(host);
    const before = dom.resources();
    const chromeOnly = controllers.createStageController(
      host,
      { engine: "auto", hasScene: false },
      { svgHost: svg, hic },
    );
    try {
      await dom.settle();
      const snap = chromeOnly.getDiagnostics();
      assert.equal(snap.tier, "svg-backdrop", "chrome-only auto stage resolves straight to Tier 1");
      assert.equal(snap.useHic, false, "chrome-only auto stage never boots HicStage");
      assert.equal(snap.hicBridge, null);
      assert.equal(dom.resources().glContexts, before.glContexts, "0 WebGL2 contexts created for chrome-only stage");
    } finally {
      chromeOnly.destroy();
      host.remove();
    }

    // Explicit engine="html-in-canvas" still opts in even without scene children.
    const { host: h2, svg: s2 } = stageHost();
    const explicit = controllers.createStageController(
      h2,
      { engine: "html-in-canvas", hasScene: false },
      { svgHost: s2, hic: hicNodes(h2) },
    );
    try {
      await dom.settle();
      assert.equal(dom.resources().glContexts, before.glContexts + 1, "explicit html-in-canvas still attempts Tier 0");
    } finally {
      explicit.destroy();
      h2.remove();
    }
  });
});

test("render() derives with the same identities as GlassStage's memos; update() of equal values is a no-op", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { host, svg } = stageHost();
  const legibilityCalls = [];
  const onLegibilityChange = (l) => legibilityCalls.push(l);
  const stage = controllers.createStageController(host, { engine: "auto", onLegibilityChange }, { svgHost: svg });
  await dom.settle();
  const a = stage.render({ engine: "auto", onLegibilityChange });
  const b = stage.render({ engine: "auto", onLegibilityChange });
  for (const key of ["config", "capabilities", "reportLegibility", "registerMorphGroup", "requestChromePaint", "syncStageConfig", "handleFallbackNeeded"]) {
    assert.equal(a[key], b[key], `${key} keeps its identity across equal renders`);
  }
  const variant = stage.render({ engine: "auto", onLegibilityChange, variant: "clear" });
  assert.notEqual(variant.config, a.config, "a material prop resolves a new config");
  assert.equal(variant.config.variant, "clear");
  const otherCallback = stage.render({ engine: "auto", onLegibilityChange: () => {} });
  assert.notEqual(otherCallback.reportLegibility, a.reportLegibility, "reportLegibility follows onLegibilityChange, like useCallback");
  assert.equal(otherCallback.registerMorphGroup, a.registerMorphGroup);

  // registerMorphGroup: one group per container id, at most 3.
  assert.equal(a.registerMorphGroup("x"), 1);
  assert.equal(a.registerMorphGroup("y"), 2);
  assert.equal(a.registerMorphGroup("x"), 1);
  a.registerMorphGroup("z");
  assert.equal(a.registerMorphGroup("w"), 3);

  // reportLegibility bails out inside the old thresholds, but always calls back.
  const first = { polarity: "dark", scrimAlpha: 0.2, scrimRgb: [0, 0, 0], worstContrast: 5 };
  a.reportLegibility(first);
  await dom.settle();
  assert.equal(stage.getDiagnostics().legibility, first);
  a.reportLegibility({ ...first, scrimAlpha: 0.21, worstContrast: 5.1 });
  await dom.settle();
  assert.equal(stage.getDiagnostics().legibility, first, "a change under 0.015 alpha and 0.2 contrast keeps the old result");
  assert.equal(legibilityCalls.length, 2);

  // syncStageConfig: children set the config while the stage has no explicit material props.
  const childConfig = { ...a.config, variant: "tinted" };
  a.syncStageConfig(childConfig);
  await dom.settle();
  assert.equal(stage.getDiagnostics().config, childConfig);
  const explicit = stage.render({ engine: "auto", onLegibilityChange, refraction: 0.5 });
  assert.notEqual(explicit.config, childConfig, "explicit stage props win over a child's config");

  stage.destroy();
  host.remove();
});

test("a rendering host (React): nothing runs before the first update(), commits use the last render's state", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { host, svg } = stageHost();
  let flushes = 0;
  const tiers = [];
  const before = dom.resources();
  const opts = { engine: "auto", onTierChange: (tier) => tiers.push(tier) };
  const stage = controllers.createStageController(() => host, opts, {
    svgHost: () => svg,
    hostRenders: true,
    requestFlush: () => flushes++,
  });
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  const first = stage.render(opts);
  assert.equal(first.tier, "svg-content", "the first render has no capabilities yet, as GlassStage's initial state");
  assert.ok(stage.bridge, "the Tier 0 bridge exists from the first render on");

  stage.update(opts);
  assert.equal(dom.resources().mediaListeners - before.mediaListeners, 4);
  assert.equal(flushes, 1, "reading capabilities asks the host for a render");
  assert.deepEqual(tiers, ["svg-content"], "the commit used its render's state, not the state its effects just set");
  assert.equal(stage.getDiagnostics().tier, "svg-content");

  const second = stage.render(opts);
  assert.equal(second.tier, "svg-backdrop");
  stage.update(opts);
  assert.deepEqual(tiers, ["svg-content", "svg-backdrop"]);
  stage.update(opts);
  assert.equal(tiers.length, 2, "an equal commit runs nothing");

  // StrictMode: effects clean up and run again on the same state.
  stage.disconnect();
  assert.deepEqual(dom.resources(), before, "disconnect() releases every listener");
  const capsBefore = stage.getDiagnostics().capabilities;
  stage.update(opts);
  assert.equal(dom.resources().mediaListeners - before.mediaListeners, 4, "update() after disconnect() runs every effect again");
  assert.deepEqual(tiers, ["svg-content", "svg-backdrop", "svg-backdrop"], "onTierChange runs again, as React re-runs effects");
  assert.equal(flushes, 2, "capabilities are read again (a new object, as setCapabilities did)");
  stage.render(opts);
  assert.notEqual(stage.render(opts).capabilities, capsBefore);

  stage.disconnect();
  stage.destroy();
  stage.update(opts);
  assert.deepEqual(dom.resources(), before, "a destroyed stage never runs again");
  host.remove();
});

test("scroll ticks layoutVersion only for an in-flow Tier 0 stage", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  await withHicApis(async () => {
    const { host, svg } = stageHost();
    const before = dom.resources();
    const scrollListeners = [];
    const origAdd = dom.window.addEventListener;
    dom.window.addEventListener = (type, fn, opts) => {
      if (type === "scroll") scrollListeners.push(fn);
      return origAdd(type, fn, opts);
    };
    const opts = { engine: "html-in-canvas", fullscreen: false, layoutVersion: 2 };
    const stage = controllers.createStageController(host, opts, { svgHost: svg });
    try {
      await dom.settle();
      assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
      assert.equal(stage.getDiagnostics().useHic, true);
      assert.equal(stage.getDiagnostics().hicBridge, stage.bridge);
      assert.equal(stage.getDiagnostics().layoutVersion, 2);
      assert.equal(dom.resources().windowListeners["scroll|false"], 1, "in-flow Tier 0 listens to scroll");
      assert.equal(scrollListeners.length, 1);

      // Off-screen in-flow Tier 0 stage skips layout ticks while scrolled past.
      host.box = { x: 0, y: -500, width: 600, height: 300, radius: 0 };
      scrollListeners[0]();
      dom.frames(1);
      await dom.settle();
      assert.equal(stage.getDiagnostics().layoutVersion, 2, "off-screen stage skips scroll layout tick");

      // Back in viewport: resumes ticking layoutVersion on scroll.
      host.box = { x: 0, y: 40, width: 600, height: 300, radius: 0 };
      scrollListeners[0]();
      dom.frames(1);
      await dom.settle();
      assert.equal(stage.getDiagnostics().layoutVersion, 3, "visible stage ticks layoutVersion on scroll");

      stage.update({ fullscreen: true });
      assert.equal(dom.resources().windowListeners["scroll|false"], undefined, "fullscreen: no scroll listener");
    } finally {
      dom.window.addEventListener = origAdd;
      stage.destroy();
      host.remove();
    }
    assert.deepEqual(dom.resources(), before);
  });
});

test("Tier 0 failure falls back: the stage's HicStage reports it and the tier moves to Tier 1", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  await withHicApis(async () => {
    const { host, svg } = stageHost();
    const before = dom.resources();
    const tiers = [];
    const hic = hicNodes(host);
    const stage = controllers.createStageController(
      host,
      { engine: "auto", onTierChange: (tier) => tiers.push(tier) },
      { svgHost: svg, hic },
    );
    await dom.settle();
    await dom.settle();
    assert.equal(stage.getDiagnostics().hicFailed, true, "no WebGL2 context: HicStage asked for the fallback");
    assert.equal(stage.getDiagnostics().tier, "svg-backdrop");
    assert.deepEqual(tiers, ["svg-content", "html-in-canvas", "svg-backdrop"]);
    assert.equal(dom.resources().glContexts - before.glContexts, 1, "one context was asked for, as HicStage did");
    stage.destroy();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("ProMotion is held only for an svg-content stage that opts in, and released on destroy", async (t) => {
  if (skipUnlessBuilt(t)) return;
  webkit();
  const { host, svg } = stageHost();
  const stage = controllers.createStageController(host, { proMotion120Hz: true }, { svgHost: svg });
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "svg-content");
  assert.equal(stage.getDiagnostics().proMotion, true, "held while svg-content and opted in");
  dom.setMedia(REDUCED_MOTION, true);
  await dom.settle();
  assert.equal(stage.getDiagnostics().proMotion, false, "Reduce Motion releases it");
  dom.setMedia(REDUCED_MOTION, false);
  await dom.settle();
  assert.equal(stage.getDiagnostics().proMotion, true);
  stage.destroy();
  assert.equal(stage.getDiagnostics().proMotion, false);
  host.remove();
  chromium();
});

test("createHicStageController: config, sceneKey and continuousScene drive the bridge like HicStage's effects", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { host } = stageHost();
  const before = dom.resources();
  const nodes = hicNodes(host);
  const calls = { draw: 0, paint: 0 };
  const bridge = {
    requestDraw: () => calls.draw++,
    requestPaint: () => calls.paint++,
    bind: () => () => {},
  };
  let fallbacks = 0;
  const config = { blur: 1 };
  const hic = controllers.createHicStageController(nodes, {
    config,
    bridge,
    sceneKey: "a",
    onFallbackNeeded: () => fallbacks++,
  });
  assert.equal(calls.draw, 1, "config effect asks for a draw");
  assert.equal(calls.paint, 1, "sceneKey effect asks for a paint");
  assert.equal(fallbacks, 1, "no WebGL2 context: the WebGL effect asks for the fallback");
  assert.equal(hic.el, nodes.canvas);

  hic.update({ config, sceneKey: "a" });
  assert.deepEqual(calls, { draw: 1, paint: 1 }, "equal values: no effect runs");
  hic.update({ sceneKey: "b" });
  assert.equal(calls.paint, 2);
  hic.update({ config: { blur: 2 } });
  assert.equal(calls.draw, 2);

  hic.update({ continuousScene: true });
  assert.equal(dom.resources().rafHandles - before.rafHandles, 1, "continuous scene runs a frame loop");
  dom.frames(3);
  assert.ok(calls.paint >= 3, "the loop asks for paints");
  hic.destroy();
  assert.equal(dom.resources().rafHandles, before.rafHandles, "destroy() cancels the loop");
  host.remove();
});

test("createHicStageController verifies uploaded textures asynchronously via PBO + fenceSync (0 sync readPixels stalls, 0 leaks)", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { host } = stageHost();
  const nodes = hicNodes(host);
  nodes.canvas.box = { x: 0, y: 0, width: 320, height: 180, radius: 0 };
  nodes.chrome.innerText = "Home";

  const stats = {
    syncReadPixels: 0,
    pboReadPixels: 0,
    fencesCreated: 0,
    fencesDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    draws: 0,
  };
  let fenceSignaled = false;
  let boundPackBuffer = null;

  const gl = {
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE2: 0x84c2,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    PIXEL_PACK_BUFFER: 0x88eb,
    STREAM_READ: 0x88e1,
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    SYNC_STATUS: 0x9114,
    SIGNALED: 0x9119,
    UNSIGNALED: 0x9118,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TRIANGLES: 0x0004,
    COLOR_BUFFER_BIT: 0x4000,
    NO_ERROR: 0,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    isContextLost: () => false,
    getError: () => 0,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    getUniformLocation: () => ({}),
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    deleteTexture: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    deleteFramebuffer: () => {},
    createBuffer: () => {
      stats.buffersCreated += 1;
      return { id: stats.buffersCreated };
    },
    bindBuffer: (target, buf) => {
      if (target === 0x88eb) boundPackBuffer = buf;
    },
    bufferData: () => {},
    deleteBuffer: () => {
      stats.buffersDeleted += 1;
    },
    pixelStorei: () => {},
    texElementSubImage2D: () => {},
    readPixels: (_x, _y, _w, _h, _fmt, _type, dst) => {
      if (typeof dst === "number" && boundPackBuffer !== null) stats.pboReadPixels += 1;
      else stats.syncReadPixels += 1;
    },
    fenceSync: () => {
      stats.fencesCreated += 1;
      return { id: stats.fencesCreated };
    },
    flush: () => {},
    getSyncParameter: () => (fenceSignaled ? 0x9119 : 0x9118),
    deleteSync: () => {
      stats.fencesDeleted += 1;
    },
    getBufferSubData: (_target, _offset, dst) => {
      dst.fill(200);
    },
    viewport: () => {},
    useProgram: () => {},
    activeTexture: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform2iv: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniform4fv: () => {},
    uniform1fv: () => {},
    drawArrays: () => {
      stats.draws += 1;
    },
    clearColor: () => {},
    clear: () => {},
    disable: () => {},
    enable: () => {},
    blendFunc: () => {},
  };

  nodes.canvas.getContext = (type) => (type === "webgl2" ? gl : null);
  nodes.canvas.requestPaint = () => {};
  nodes.canvas.updateElementGeometry = () => {};
  nodes.canvas.getElementImageDefaultSize = () => ({ width: 320, height: 180 });

  const bridge = {
    legibility: { adaptiveA11y: false, fgDark: true, scrimRgb: [0, 0, 0], scrimAlpha: 0 },
    getSurfaces: () => [{ cx: 160, cy: 90, w: 120, h: 48, radius: 24, morphGroup: 0, mergeK: 0, kind: "glass", applyScrim: false, tintAlpha: 0.1, pressScale: 1, touchX: 0, touchY: 0, touchGlow: 0 }],
    getLoupes: () => [],
    requestDraw: () => {},
    requestPaint: () => {},
    bind: () => () => {},
  };

  const before = dom.resources();
  const stage = controllers.createStageController(host, { engine: "auto" }, { svgHost: host.children[0] });
  const config = stage.getDiagnostics().config;
  stage.destroy();

  let fallbacks = 0;
  const hic = controllers.createHicStageController(nodes, {
    config,
    bridge,
    onFallbackNeeded: () => fallbacks++,
  });
  try {
    stats.draws = 0;
    nodes.canvas.onpaint({ changedElements: [] });

    assert.equal(stats.syncReadPixels, 0, "texture verification must never perform synchronous gl.readPixels()");
    assert.ok(stats.pboReadPixels > 0, "texture verification must pack pixels into PIXEL_PACK_BUFFER");
    assert.equal(stats.fencesCreated, 1, "one fenceSync tracks both scene and chrome probe readbacks");
    assert.equal(stats.draws, 0, "do not draw before the async texture fence signals");

    // Still unsignaled on frame 1 -> still waiting cleanly.
    dom.frames(1);
    assert.equal(stats.draws, 0);

    // Fence signals -> draws immediately and releases probe sync + buffers.
    fenceSignaled = true;
    dom.frames(1);
    assert.ok(stats.draws >= 1, "draws once the async texture probe confirms populated textures");
    assert.equal(stats.fencesDeleted, stats.fencesCreated, "probe fenceSync is deleted after collection");
    assert.equal(stats.buffersDeleted, stats.buffersCreated, "one-time probe PBOs are deleted after verification");
    assert.equal(fallbacks, 0);
  } finally {
    hic.destroy();
    host.remove();
  }
  assert.equal(dom.resources().rafHandles, before.rafHandles, "no rAF leaked after destroy");
  assert.equal(dom.resources().timeouts, before.timeouts, "no watchdog timeout leaked after destroy");
});

test("Tier 0 HicStage and hicStageController are lazy-loaded, not statically imported by GlassStage or stageController", () => {
  const stageComp = readFileSync(path.join(pkgRoot, "src/primitives/GlassStage.tsx"), "utf8");
  const stageCtrl = readFileSync(path.join(pkgRoot, "src/controllers/stageController.ts"), "utf8");
  assert.doesNotMatch(
    stageComp,
    /^import\s+\{[^}]*\bHicStage\b[^}]*\}\s+from/m,
    "GlassStage.tsx should lazy-load HicStage so non-Tier-0 browsers never download Tier 0 GLSL/WebGL2",
  );
  assert.doesNotMatch(
    stageCtrl,
    /^import\s+\{[^}]*\bcreateHicStageController\b[^}]*\}\s+from/m,
    "stageController.ts should lazy-load createHicStageController on demand instead of statically bundling it",
  );
});

const MODES = [
  { name: "Tier 1 stage (Chromium svg-backdrop)", ua: chromium, options: { engine: "auto" } },
  { name: "Tier 2 stage forced (gpu-scene, ProMotion)", ua: chromium, options: { engine: "gpu-scene", proMotion120Hz: true } },
  { name: "Tier 2 WebKit stage (svg-content, ProMotion)", ua: webkit, options: { engine: "auto", proMotion120Hz: true } },
  { name: "Tier 0 stage in flow with HicStage (falls back)", ua: chromium, options: { engine: "html-in-canvas", fullscreen: false }, hic: true },
  { name: "rendering host, StrictMode double effects", ua: chromium, options: { engine: "auto" }, strict: true },
];

for (const mode of MODES) {
  test(`G-F3: 100 stage create/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t)) return;
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg } = stageHost();
        const hic = mode.hic ? hicNodes(host) : undefined;
        let stage;
        if (mode.strict) {
          stage = controllers.createStageController(host, mode.options, { svgHost: svg, hostRenders: true, requestFlush: () => {} });
          stage.render(mode.options);
          stage.update(mode.options);
          stage.disconnect();
          stage.update(mode.options);
          stage.render(mode.options);
          stage.update(mode.options);
        } else {
          stage = controllers.createStageController(host, mode.options, { svgHost: svg, hic });
        }
        await dom.settle();
        await dom.settle();
        dom.frames(3);
        stage.render({ ...mode.options, layoutVersion: 1 }).reportLegibility(null);
        stage.destroy();
        dom.frames(3);
        host.remove();
      };
      await cycle(); // warm the shared singletons (ProMotion controller)
      const baseline = dom.resources();
      for (let i = 0; i < 100; i++) await cycle();
      const after = dom.resources();
      assert.deepEqual({ ...after, glContexts: 0 }, { ...baseline, glContexts: 0 });
      assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
      assert.equal(baseline.mediaListeners, 0, "no media query stays watched");
      assert.equal(after.glContexts - baseline.glContexts, mode.hic ? 100 : 0, "one Tier 0 context per HicStage mount, as before; none otherwise");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}

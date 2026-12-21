// In WebKit and Chromium the union renders in ONE WebGL2 context for the page (unionWebgl.ts), on a
// canvas the module owns, and each container's canvas shows the frame through its own 2D context.
// Gecko keeps one context per container canvas, as before (checked at the end).
//  - Mounting and unmounting 100 containers creates no WebGL context after the first: WebKit frees
//    a slot of its 16 active contexts only on GC (WEBGL_lose_context doesn't free it), and past 16
//    it logs an error and loses the least recently used context; Chrome loses the oldest, live or not.
//  - A container canvas never holds a WebGL context, so a container made again on the same canvas
//    (StrictMode cleanup + setup, an effect re-run) or on a canvas that left the document and came
//    back (a host that caches DOM) draws on its first frame.
//  - The frame reaches the container canvas unchanged: same size, `copy`, no smoothing.
//  - Containers of different sizes don't resize the shared drawing buffer every frame (a resize
//    reallocates it: two such containers cost ~8 ms a frame in Chrome 159). It only grows, and
//    each frame draws in its top-left corner.
//  - A lost shared context is kept restorable (as the lens context); meanwhile the container paints
//    with its CPU path, and on restore every live container is redrawn.
// The fake below counts contexts per canvas and records each 2D present.
import assert from "node:assert/strict";
import test from "node:test";

const glContexts = [];

function fakeGl(canvas) {
  const state = { lost: false, draws: 0 };
  const token = () => ({});
  const methods = {
    canvas,
    isContextLost: () => state.lost,
    createShader: () => (state.lost ? null : token()),
    createProgram: () => (state.lost ? null : token()),
    createVertexArray: () => (state.lost ? null : token()),
    createTexture: () => (state.lost ? null : token()),
    getProgramParameter: () => !state.lost,
    getShaderParameter: () => !state.lost,
    getUniformLocation: () => (state.lost ? null : token()),
    drawArrays: () => {
      if (!state.lost) state.draws++;
    },
  };
  const gl = new Proxy(methods, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "state") return state;
      if (typeof key === "string" && /^[A-Z0-9_]+$/.test(key)) return 0; // GL enums
      return () => undefined;
    },
  });
  glContexts.push(gl);
  return gl;
}

function fake2d(canvas) {
  const ctx = {
    canvas,
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
    presents: [],
    drawImage(src, ...args) {
      ctx.presents.push({
        src,
        args,
        op: ctx.globalCompositeOperation,
        smoothing: ctx.imageSmoothingEnabled,
        dstSize: `${canvas.width}x${canvas.height}`,
      });
    },
  };
  return ctx;
}

let webgl2Available = true;
function fakeCanvas() {
  let width = 300;
  let height = 150;
  const canvas = {
    resizes: 0,
    get width() {
      return width;
    },
    set width(v) {
      canvas.resizes++;
      width = v;
    },
    get height() {
      return height;
    },
    set height(v) {
      canvas.resizes++;
      height = v;
    },
    kind: null,
    ctx: null,
    listeners: {},
    addEventListener(type, fn) {
      (canvas.listeners[type] ??= []).push(fn);
    },
    dispatch(type) {
      const ev = { type, defaultPrevented: false, preventDefault: () => (ev.defaultPrevented = true) };
      for (const fn of canvas.listeners[type] ?? []) fn(ev);
      return ev;
    },
    getContext(type) {
      if (this.kind && this.kind !== type) return null; // one context type per canvas, as in browsers
      if (type === "webgl2") {
        if (!webgl2Available) return null;
        this.ctx ??= fakeGl(canvas);
      } else if (type === "2d") {
        this.ctx ??= fake2d(canvas);
      } else return null;
      this.kind = type;
      return this.ctx;
    },
  };
  return canvas;
}
globalThis.document = { createElement: (tag) => (tag === "canvas" ? fakeCanvas() : {}) };

const UA = {
  chrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  safari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  iosFirefox:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0",
};
const setUserAgent = (userAgent) =>
  Object.defineProperty(globalThis, "navigator", { value: { userAgent }, configurable: true, writable: true });
setUserAgent(UA.safari);

const { createUnionWebGLRenderer, unionPresentsDirect } = await import("../src/engines/unionWebgl.ts");

const SRGBA = (r, g, b, a) => ({ r, g, b, a });
const PARAMS = {
  optics: { bezel: 16, thickness: 20, ior: 1.5168, profile: "c2squircle", minJacobian: 0.2, maxMultiplier: 1 },
  lighting: {
    angleDeg: -125,
    lift: 0.6,
    exponent: 3,
    backBounce: 0.4,
    highlight: SRGBA(255, 255, 255, 0.6),
    shade: SRGBA(0, 0, 0, 0.2),
  },
  bodyRgb: { r: 250, g: 251, b: 254 },
  bodyAlpha: 0.2,
  rimAlphaMin: 0.05,
  scrimRgb: { r: 0, g: 0, b: 0 },
  scrimAlpha: 0,
  edgeRgb: { r: 255, g: 255, b: 255 },
  edgeAlpha: 0.3,
  borderWidth: 1,
  shadowAlpha: 0.2,
  padCss: 12,
  scale: 2,
};
const CAPS = [
  { cx: 55, cy: 24, hw: 55, hh: 24, r: 24 },
  { cx: 173, cy: 24, hw: 55, hh: 24, r: 24 },
];
const draw = (r) => r.renderCapsules(240, 48, CAPS, 22, PARAMS);
// (240 + 2 * 12) * 2 = 528, (48 + 2 * 12) * 2 = 144
const SIZE = "528x144";

test("100 mount/unmount cycles create one WebGL context in all; container canvases hold none", () => {
  const before = glContexts.length;
  const hosts = [];
  for (let i = 0; i < 100; i++) {
    const host = fakeCanvas();
    hosts.push(host);
    const r = createUnionWebGLRenderer(host);
    assert.ok(r, "a renderer");
    assert.equal(draw(r), true, "it draws");
    r.destroy();
  }
  assert.equal(glContexts.length - before, 1, "one shared WebGL2 context for 100 mounts");
  assert.ok(hosts.every((h) => h.kind === "2d"), "every container canvas has a 2D context, none a WebGL one");
});

test("each frame reaches the container canvas unchanged: same size, copy, no smoothing", () => {
  const host = fakeCanvas();
  const r = createUnionWebGLRenderer(host);
  assert.equal(draw(r), true);
  const [p] = host.ctx.presents;
  assert.equal(host.ctx.presents.length, 1);
  assert.equal(p.src, glContexts.at(-1).canvas, "drawn from the shared context's canvas");
  assert.deepEqual(p.args, [0, 0, 528, 144, 0, 0, 528, 144], "the frame's own rect, 1:1");
  assert.deepEqual([p.op, p.smoothing], ["copy", false]);
  assert.equal(p.dstSize, SIZE, "the container canvas is sized to the frame before the copy");
  r.destroy();
});

test("containers of different sizes don't resize the shared drawing buffer every frame", () => {
  const small = fakeCanvas();
  const large = fakeCanvas();
  const a = createUnionWebGLRenderer(small);
  const b = createUnionWebGLRenderer(large);
  const shared = glContexts.at(-1).canvas;
  for (let f = 0; f < 10; f++) {
    assert.equal(a.renderCapsules(240, 48, CAPS, 22, PARAMS), true);
    assert.equal(b.renderCapsules(320, 64, CAPS, 22, PARAMS), true);
  }
  const before = shared.resizes;
  for (let f = 0; f < 10; f++) {
    a.renderCapsules(240, 48, CAPS, 22, PARAMS);
    b.renderCapsules(320, 64, CAPS, 22, PARAMS);
  }
  assert.equal(shared.resizes - before, 0, "no resize once the buffer fits both");
  // (320 + 24) * 2 = 688, (64 + 24) * 2 = 176
  assert.deepEqual(small.ctx.presents.at(-1).args, [0, 0, 528, 144, 0, 0, 528, 144]);
  assert.deepEqual(large.ctx.presents.at(-1).args, [0, 0, 688, 176, 0, 0, 688, 176]);
  a.destroy();
  b.destroy();
});

test("a container made again on the same canvas draws on its first frame (StrictMode, effect re-run)", () => {
  const host = fakeCanvas();
  const first = createUnionWebGLRenderer(host);
  assert.equal(draw(first), true);
  first.destroy();
  const second = createUnionWebGLRenderer(host);
  assert.ok(second, "a renderer on the same canvas");
  assert.equal(draw(second), true);
  assert.equal(host.ctx.presents.length, 2);
  second.destroy();
});

test("a destroyed renderer draws nothing more", () => {
  const host = fakeCanvas();
  const r = createUnionWebGLRenderer(host);
  r.destroy();
  assert.equal(draw(r), false);
  assert.equal(host.ctx.presents.length, 0);
});

test("with no renderer left the shared drawing buffer shrinks to 1x1, and the context stays", () => {
  const host = fakeCanvas();
  const r = createUnionWebGLRenderer(host);
  draw(r);
  const gl = glContexts.at(-1);
  assert.equal(`${gl.canvas.width}x${gl.canvas.height}`, SIZE);
  r.destroy();
  assert.equal(`${gl.canvas.width}x${gl.canvas.height}`, "1x1");
  assert.equal(gl.isContextLost(), false);
  const again = createUnionWebGLRenderer(fakeCanvas());
  assert.equal(draw(again), true);
  assert.equal(glContexts.at(-1), gl, "the same context serves the next mount");
  again.destroy();
});

test("a lost shared context is kept restorable; on restore every live container is redrawn", () => {
  const a = fakeCanvas();
  const b = fakeCanvas();
  const gone = fakeCanvas();
  const ra = createUnionWebGLRenderer(a);
  const rb = createUnionWebGLRenderer(b);
  const rGone = createUnionWebGLRenderer(gone);
  assert.equal(draw(ra), true);
  assert.equal(rb.renderCapsules(320, 64, CAPS, 22, PARAMS), true);
  assert.equal(draw(rGone), true);
  rGone.destroy();
  const gl = glContexts.at(-1);
  const contexts = glContexts.length;
  gl.state.lost = true;
  const lostEv = gl.canvas.dispatch("webglcontextlost");
  assert.equal(lostEv.defaultPrevented, true, "the loss is cancelled, so the context can come back");
  assert.equal(draw(ra), false, "no GPU frame while lost: the container paints with its CPU path");
  const late = fakeCanvas();
  const rLate = createUnionWebGLRenderer(late);
  assert.ok(rLate, "a container mounted while the context is lost still gets a renderer");
  assert.equal(draw(rLate), false);
  const before = [a, b, gone, late].map((c) => c.ctx.presents.length);
  gl.state.lost = false;
  gl.canvas.dispatch("webglcontextrestored");
  const after = [a, b, gone, late].map((c) => c.ctx.presents.length);
  assert.deepEqual(
    after.map((n, i) => n - before[i]),
    [1, 1, 0, 1],
    "every live container is redrawn once, a destroyed one isn't",
  );
  assert.deepEqual(b.ctx.presents.at(-1).args, [0, 0, 688, 176, 0, 0, 688, 176], "with its last frame");
  assert.equal(glContexts.length, contexts, "the same context, restored: no new one");
  assert.equal(draw(ra), true);
  for (const r of [ra, rb, rLate]) r.destroy();
});

test("without WebGL2 there is no renderer (the container uses its CPU path), and no retry per frame", async () => {
  webgl2Available = false;
  let made = 0;
  const create = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    made++;
    return create(tag);
  };
  try {
    // A fresh copy of the module: no shared context made yet.
    const fresh = await import("../src/engines/unionWebgl.ts?no-webgl2");
    assert.equal(fresh.createUnionWebGLRenderer(fakeCanvas()), null);
    assert.equal(fresh.createUnionWebGLRenderer(fakeCanvas()), null);
    assert.equal(made, 1, "one attempt, then the CPU path for good");
  } finally {
    globalThis.document.createElement = create;
    webgl2Available = true;
  }
});

test("only Gecko presents directly: Chrome, Safari and Firefox on iOS (WebKit) share one context", () => {
  assert.equal(unionPresentsDirect(UA.firefox), true);
  assert.equal(unionPresentsDirect(UA.chrome), false);
  assert.equal(unionPresentsDirect(UA.safari), false);
  assert.equal(unionPresentsDirect(UA.iosFirefox), false);
  assert.equal(unionPresentsDirect(""), false);
});

test("Gecko: the container canvas has its own WebGL2 context, as before, and a re-create reuses it", () => {
  setUserAgent(UA.firefox);
  try {
    const before = glContexts.length;
    const host = fakeCanvas();
    const first = createUnionWebGLRenderer(host);
    assert.equal(draw(first), true);
    assert.equal(host.kind, "webgl2");
    assert.equal(`${host.width}x${host.height}`, SIZE, "the canvas is the frame");
    assert.equal(host.ctx.state.draws, 1);
    first.destroy();
    assert.equal(draw(first), false, "a destroyed renderer draws nothing");
    const second = createUnionWebGLRenderer(host);
    assert.equal(draw(second), true);
    assert.equal(host.ctx.state.draws, 2);
    assert.equal(glContexts.length - before, 1, "one context for the canvas's life");
    second.destroy();
  } finally {
    setUserAgent(UA.safari);
  }
});

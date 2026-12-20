// The union renderer's WebGL2 context lives exactly as long as its canvas (unionWebgl.ts).
//  - A canvas that leaves the document gives its context back with WEBGL_lose_context, so 100
//    mount/unmount cycles leave no live context behind (WebKit warns past 16 live contexts and
//    starts losing the oldest, which were other glass's contexts).
//  - A canvas that stays in the document (StrictMode's cleanup + setup, a React effect re-run, an
//    <Activity> hide) keeps its context, so a renderer created on it again draws on the next frame:
//    after loseContext(), getContext("webgl2") hands back the same lost context, which draws nothing.
//  - The loss is never cancelled: WebKit keeps a lost context whose webglcontextlost event was
//    cancelled counted against its 16 active contexts. So a released canvas can't be restored;
//    it is reported (isReleasedUnionCanvas) and its owner draws on a fresh canvas instead.
// The fake context below behaves as the WebGL spec says: getContext returns one context per
// canvas for life, loseContext/restoreContext fire their events in a later task, and a lost
// context restores only if its webglcontextlost event was cancelled.
import assert from "node:assert/strict";
import test from "node:test";

import { createUnionWebGLRenderer, isReleasedUnionCanvas } from "../src/engines/unionWebgl.ts";

const contexts = new Set();
const liveContexts = () => [...contexts].filter((gl) => !gl.isContextLost()).length;
const task = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeGl(canvas) {
  const state = { lost: false, canRestore: false, cancelled: 0, draws: 0 };
  const fire = (type) => {
    const event = {
      type,
      target: canvas,
      currentTarget: canvas,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    canvas.dispatch(event);
    return event;
  };
  const ext = {
    loseContext() {
      if (state.lost) return;
      state.lost = true;
      setTimeout(() => {
        state.canRestore = fire("webglcontextlost").defaultPrevented;
        if (state.canRestore) state.cancelled++;
      }, 0);
    },
    restoreContext() {
      if (!state.lost || !state.canRestore) return; // INVALID_OPERATION
      state.canRestore = false;
      setTimeout(() => {
        state.lost = false;
        fire("webglcontextrestored");
      }, 0);
    },
  };
  const token = () => ({});
  const methods = {
    isContextLost: () => state.lost,
    getExtension: (name) => (state.lost || name !== "WEBGL_lose_context" ? null : ext),
    // A lost context hands out no objects (the spec's "null on a lost context").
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
  contexts.add(gl);
  return gl;
}

function fakeCanvas() {
  const listeners = new Map();
  const canvas = {
    width: 300,
    height: 150,
    parent: null,
    get isConnected() {
      return this.parent !== null;
    },
    gl: null,
    getContext(type) {
      if (type !== "webgl2") return null;
      this.gl ??= fakeGl(canvas);
      return this.gl;
    },
    addEventListener(type, fn, options) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(options?.once) });
    },
    removeEventListener(type, fn) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((l) => l.fn !== fn),
      );
    },
    dispatch(event) {
      for (const l of [...(listeners.get(event.type) ?? [])]) {
        if (l.once) canvas.removeEventListener(event.type, l.fn);
        l.fn(event);
      }
    },
    listenerCount: () => [...listeners.values()].reduce((n, ls) => n + ls.length, 0),
  };
  return canvas;
}
const page = {};
const attach = (canvas) => {
  canvas.parent = page;
};
const detach = (canvas) => {
  canvas.parent = null;
};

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

test("100 mount/unmount cycles leave no live WebGL context (React order: canvas leaves, then destroy)", async () => {
  contexts.clear();
  for (let i = 0; i < 100; i++) {
    const canvas = fakeCanvas();
    attach(canvas);
    const r = createUnionWebGLRenderer(canvas);
    assert.ok(r, "a renderer");
    assert.equal(draw(r), true, "it draws");
    detach(canvas);
    r.destroy();
  }
  await task();
  assert.equal(contexts.size, 100, "one context per mounted canvas");
  assert.equal(liveContexts(), 0, "no live context after 100 cycles");
});

test("100 mount/unmount cycles leave no live WebGL context (vanilla order: destroy, then the host removes the canvas)", async () => {
  contexts.clear();
  for (let i = 0; i < 100; i++) {
    const canvas = fakeCanvas();
    attach(canvas);
    const r = createUnionWebGLRenderer(canvas);
    assert.equal(draw(r), true);
    r.destroy();
    detach(canvas); // same task as destroy(), as verify-controllers' container-controller does
    await Promise.resolve();
  }
  await task();
  assert.equal(liveContexts(), 0, "no live context after 100 cycles");
});

test("a canvas that stays in the document keeps its context: destroy, then create again, draws at once", async () => {
  contexts.clear();
  const canvas = fakeCanvas();
  attach(canvas);
  const first = createUnionWebGLRenderer(canvas);
  assert.equal(draw(first), true);
  const drawsBefore = canvas.gl.state.draws;
  // StrictMode: cleanup and setup in one commit; the container paints on a later frame.
  first.destroy();
  await task();
  await task();
  assert.equal(canvas.gl.isContextLost(), false, "the context of a canvas still in the document is kept");
  const second = createUnionWebGLRenderer(canvas);
  assert.ok(second, "a renderer on the same canvas");
  assert.equal(draw(second), true, "the re-created renderer draws on its first frame");
  assert.equal(canvas.gl.state.draws, drawsBefore + 1);
  assert.equal(liveContexts(), 1);
  // Unmount for real.
  detach(canvas);
  second.destroy();
  await task();
  assert.equal(liveContexts(), 0);
});

test("a kept context is released once its canvas leaves the document, at the next renderer created", async () => {
  contexts.clear();
  const kept = fakeCanvas();
  attach(kept);
  const r = createUnionWebGLRenderer(kept);
  r.destroy(); // still in the document: kept for a re-create
  await task();
  detach(kept); // the host drops it later, with no destroy() left to call
  const other = fakeCanvas();
  attach(other);
  const r2 = createUnionWebGLRenderer(other);
  assert.equal(kept.gl.isContextLost(), true, "the dropped canvas's context is lost");
  detach(other);
  r2.destroy();
  await task();
  assert.equal(liveContexts(), 0);
});

test("no loss is ever cancelled (WebKit counts a cancelled lost context as active)", async () => {
  contexts.clear();
  for (let i = 0; i < 20; i++) {
    const canvas = fakeCanvas();
    attach(canvas);
    const r = createUnionWebGLRenderer(canvas);
    detach(canvas);
    r.destroy();
    assert.equal(canvas.listenerCount(), 0, "no webglcontextlost / restored listener on the canvas");
  }
  await task();
  assert.equal([...contexts].reduce((n, gl) => n + gl.state.cancelled, 0), 0, "no cancelled loss");
  assert.equal(liveContexts(), 0);
});

test("a released canvas that comes back is reported, and no renderer is made on its dead context", async () => {
  contexts.clear();
  const canvas = fakeCanvas();
  attach(canvas);
  const first = createUnionWebGLRenderer(canvas);
  assert.equal(isReleasedUnionCanvas(canvas), false);
  assert.equal(draw(first), true);
  detach(canvas);
  first.destroy();
  await task();
  assert.equal(canvas.gl.isContextLost(), true, "released while out of the document");
  attach(canvas); // the same element goes back in
  assert.equal(isReleasedUnionCanvas(canvas), true, "the owner is told to draw elsewhere");
  assert.equal(createUnionWebGLRenderer(canvas), null, "a lost context can't draw");
  // A fresh canvas (the container's twin) draws, and is released like any other.
  const twin = fakeCanvas();
  attach(twin);
  const r = createUnionWebGLRenderer(twin);
  assert.equal(draw(r), true);
  detach(twin);
  r.destroy();
  await task();
  assert.equal(liveContexts(), 0);
});

test("a kept canvas is never reported released", async () => {
  contexts.clear();
  const canvas = fakeCanvas();
  attach(canvas);
  createUnionWebGLRenderer(canvas).destroy();
  for (let i = 0; i < 3; i++) await task();
  assert.equal(isReleasedUnionCanvas(canvas), false);
  assert.equal(canvas.gl.isContextLost(), false);
  detach(canvas);
  createUnionWebGLRenderer(attachFresh()).destroy(); // any later renderer sweeps it
  assert.equal(isReleasedUnionCanvas(canvas), true);
});

function attachFresh() {
  const c = fakeCanvas();
  attach(c);
  return c;
}

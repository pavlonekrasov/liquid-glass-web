/* ===========================================================================
   Hardware WebGL2 Renderer for Tier 1 / Tier 2 GlassContainer polySmin Union.
   Renders the exact pure-SDF outer contact shadow (zero destination-out fringe),
   Beer–Lambert volumetric body absorption, adaptive WCAG AA scrim, 3D bezel-
   normal dual-bounce Schlick Fresnel (sampling the exact cached 65x65
   `dualRimTerms` LUT texture from `union.ts`), and subtle 1px optical edge
   at FULL Retina DPR on EVERY 120Hz spring frame (~0.15ms/frame).
   =========================================================================== */

import { VERT_FULL } from "../core/hicShaders.ts";
import { absorptionFor } from "../core/optics.ts";
import {
  getRimLut,
  MAX_UNION_CAPSULES,
  type PolySminOpticsParams,
  type UnionCapsule,
} from "../core/union.ts";
import { createProgram, type WebGLProgramHandle } from "./webgl.ts";

const FRAG_UNION_OPTICS = /* glsl */ `#version 300 es
precision highp float;

const int MAX_CAPS = ${MAX_UNION_CAPSULES};

out vec4 fragColor;

uniform vec2 uCanvasPx;
uniform float uScale;
uniform float uPad;
uniform int uCapCount;
uniform vec4 uCaps[MAX_CAPS];       // cx, cy, hw, hh
uniform float uCapRadii[MAX_CAPS];
uniform vec4 uGeom;                 // 0, 0, mergeK, effBezel
uniform vec4 uProfileCfg;           // profileId, thickness, sigma, rimFloor
uniform vec4 uBody;                 // r, g, b, borderWidth
uniform vec4 uScrim;                // r, g, b, alpha
uniform vec4 uHiColor;              // r, g, b, 0
uniform vec4 uShColor;              // r, g, b, 0
uniform vec4 uEdge;                 // r, g, b, edgeAlpha
uniform vec4 uLutMeta;              // cosA, sinA, bins, shadowAlpha

uniform sampler2D uRimLut;

vec3 sdRoundedBoxGrad(vec2 p, vec2 b, float r) {
  float cr = min(r, min(b.x, b.y));
  vec2 q = abs(p) - (b - cr);
  vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    float len = length(q);
    return vec3(len - cr, s * (q / max(len, 1e-6)));
  }
  if (q.x > q.y) return vec3(q.x - cr, s.x, 0.0);
  return vec3(q.y - cr, 0.0, s.y);
}

float sdRoundedBoxDist(vec2 p, vec2 b, float r) {
  float cr = min(r, min(b.x, b.y));
  vec2 q = abs(p) - (b - cr);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
}

float sminPolyDist(vec2 pos) {
  float d = sdRoundedBoxDist(pos - uCaps[0].xy, uCaps[0].zw, uCapRadii[0]);
  float k = uGeom.z;
  for (int i = 1; i < MAX_CAPS; i++) {
    if (i >= uCapCount) break;
    float di = sdRoundedBoxDist(pos - uCaps[i].xy, uCaps[i].zw, uCapRadii[i]);
    if (k <= 0.001) {
      d = min(d, di);
    } else {
      float h = max(k - abs(d - di), 0.0) / k;
      d = min(d, di) - h * h * k * 0.25;
    }
  }
  return d;
}

vec3 sminPolyGrad(vec2 pos) {
  vec3 acc = sdRoundedBoxGrad(pos - uCaps[0].xy, uCaps[0].zw, uCapRadii[0]);
  float k = uGeom.z;
  for (int i = 1; i < MAX_CAPS; i++) {
    if (i >= uCapCount) break;
    vec3 cur = sdRoundedBoxGrad(pos - uCaps[i].xy, uCaps[i].zw, uCapRadii[i]);
    if (k <= 0.001) {
      if (cur.x < acc.x) acc = cur;
      continue;
    }
    float h = max(k - abs(acc.x - cur.x), 0.0) / k;
    float dist = min(acc.x, cur.x) - h * h * k * 0.25;
    float wA = acc.x <= cur.x ? (1.0 - 0.5 * h) : (0.5 * h);
    acc = vec3(dist, wA * acc.yz + (1.0 - wA) * cur.yz);
  }
  return acc;
}

float profileHeight(int pid, float x) {
  float t = clamp(x, 0.0, 1.0);
  if (pid == 0) return sqrt(max(0.0, 1.0 - (1.0 - t) * (1.0 - t)));
  if (pid == 2) return pow(max(0.0, 1.0 - pow(1.0 - t, 4.0)), 0.25);
  float smoothT = t * t * (3.0 - 2.0 * t);
  float u = 0.45 * t + 0.55 * smoothT;
  return pow(max(0.0, 1.0 - pow(1.0 - u, 4.0)), 0.25);
}

float gaussHalfPlane(float d, float sigma) {
  float x = clamp(d / sigma, -6.0, 6.0);
  float t = tanh(0.79788456 * x * (1.0 + 0.044715 * x * x));
  return 0.5 - 0.5 * t;
}

void main() {
  vec2 cssPos = vec2(
    gl_FragCoord.x / uScale - uPad,
    (uCanvasPx.y - gl_FragCoord.y) / uScale - uPad
  );
  float pixel = 1.0 / uScale;
  float halfPx = pixel * 0.5;

  vec3 sg = sminPolyGrad(cssPos);
  float dist = sg.x;
  float coverage = clamp(0.5 - dist / pixel, 0.0, 1.0);

  // Pure analytical Gaussian half-plane convolution for CSS box-shadow parity
  // (0 1px 3px + 0 6px 18px) strictly on the (1 - coverage) exterior area.
  float shAlpha = uLutMeta.w;
  float outerShadowA = 0.0;
  if (shAlpha > 0.001 && coverage < 0.999 && dist < 30.0) {
    float dNear = sminPolyDist(cssPos - vec2(0.0, 1.0));
    float dFar = sminPolyDist(cssPos - vec2(0.0, 6.0));
    float shNear = gaussHalfPlane(dNear, 1.5) * (shAlpha * 0.52);
    float shFar = gaussHalfPlane(dFar, 9.0) * (shAlpha * 0.72);
    float rawShadow = clamp(shNear + shFar * (1.0 - shNear), 0.0, 1.0);
    outerShadowA = rawShadow * (1.0 - coverage);
  }

  vec3 shadowRgb = vec3(15.0 / 255.0, 20.0 / 255.0, 32.0 / 255.0);
  if (coverage <= 0.0) {
    fragColor = vec4(shadowRgb * outerShadowA, outerShadowA);
    return;
  }

  float s = -dist;
  float effBezel = uGeom.w;
  float borderW = uBody.w;

  // Match the exact W3C CSS stacking order inside .lgw-glass-surface (isolation: isolate):
  //   1. element 1px border (bottom) -> 2. ::before body tint -> 3. .lgw-scrim -> 4. ::after 3D Fresnel (top)
  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // 1. Subtle 1px optical outer border (bottom layer, matches .lgw-glass-surface border)
  if (borderW > 0.0 && uEdge.a > 0.005 && s - halfPx < borderW) {
    float overlap = max(0.0, min(borderW, s + halfPx) - max(0.0, s - halfPx)) / pixel;
    float eA = uEdge.a * overlap;
    if (eA > 1e-5) {
      col = uEdge.rgb;
      alpha = eA;
    }
  }

  // 2. Beer–Lambert volumetric body absorption (::before, painted over border)
  float sBody = min(max(s, 0.0) + borderW, effBezel);
  int pid = int(uProfileCfg.x + 0.5);
  float h = uProfileCfg.y * profileHeight(pid, sBody / effBezel);
  float bodyA = max(uProfileCfg.w, 1.0 - exp(-uProfileCfg.z * h));
  if (bodyA > 1e-5) {
    float outA = bodyA + alpha * (1.0 - bodyA);
    if (outA > 1e-6) {
      col = (uBody.rgb * bodyA + col * alpha * (1.0 - bodyA)) / outA;
    }
    alpha = outA;
  }

  // 3. Adaptive WCAG AA scrim (.lgw-scrim, painted over ::before)
  if (uScrim.a > 0.005) {
    float outA = uScrim.a + alpha * (1.0 - uScrim.a);
    if (outA > 1e-6) {
      col = (uScrim.rgb * uScrim.a + col * alpha * (1.0 - uScrim.a)) / outA;
    }
    alpha = outA;
  }

  // 4. 3D bezel-normal dual-bounce Schlick Fresnel (::after, painted ON TOP of border + body + scrim)
  if (s < effBezel) {
    float gLen = length(sg.yz);
    if (gLen > 1e-4) {
      vec2 n = sg.yz / gLen;
      float saddleDamp = clamp((gLen - 0.15) / 0.6, 0.0, 1.0);
      float dotNL = clamp(n.x * uLutMeta.x + n.y * uLutMeta.y, -1.0, 1.0);
      float bins = uLutMeta.z;
      float texSize = bins + 1.0;
      float u = ((dotNL * 0.5 + 0.5) * bins + 0.5) / texSize;
      float v = (clamp(max(s, 0.0) / effBezel, 0.0, 1.0) * bins + 0.5) / texSize;
      vec2 lutSample = texture(uRimLut, vec2(u, v)).rg;
      float hA = lutSample.r * saddleDamp;
      float sA = lutSample.g * saddleDamp;
      float rimA = hA + sA * (1.0 - hA);
      if (rimA > 1e-5) {
        float wh = hA;
        float ws = sA * (1.0 - hA);
        vec3 litCol = (uHiColor.rgb * wh + uShColor.rgb * ws) / max(wh + ws, 1e-6);
        float outA = rimA + alpha * (1.0 - rimA);
        col = (litCol * rimA + col * alpha * (1.0 - rimA)) / outA;
        alpha = outA;
      }
    }
  }

  float gA = clamp(alpha * coverage, 0.0, 1.0);
  vec3 premul = col * gA + shadowRgb * outerShadowA;
  float outA = clamp(gA + outerShadowA, 0.0, 1.0);
  fragColor = vec4(premul, outA);
}
`;

export interface UnionWebGLRenderer {
  render: (
    widthCss: number,
    heightCss: number,
    a: UnionCapsule,
    b: UnionCapsule,
    k: number,
    params: PolySminOpticsParams,
  ) => boolean;
  renderCapsules: (
    widthCss: number,
    heightCss: number,
    capsules: readonly UnionCapsule[],
    k: number,
    params: PolySminOpticsParams,
  ) => boolean;
  destroy: () => void;
}


const CONTEXT_ATTRS: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: true,
  powerPreference: "high-performance",
};

/* ---------------------------------------------------------------------------
   Two ways to put the union on a container's canvas.
   Shared (WebKit, Chromium): the union renders in one WebGL2 context the module owns, on a
   canvas that is never in the document, and each container's canvas shows the frame through its
   own 2D context (`copy` at the same size: no resampling, no blending). No mount makes a WebGL
   context, so mounting and unmounting glass can't pile contexts up. WebKit frees a slot of its
   16 active contexts only when a context is garbage-collected (WEBGL_lose_context doesn't free
   it): with 40 canvases kept reachable and one busy "lens" context, WebKit 27.2 logged 25 "too
   many active WebGL contexts" errors whether the contexts were kept, lost or shrunk to 0x0, and
   0 with one shared context drawn into 2D canvases. Chrome 159, keeping them, lost the busy lens
   context (it recycles the oldest, live or not); shared, 0 warnings. The copy is GPU to GPU in
   both: +0.1 to 0.3 ms a frame (the lens path made the same trade, see renderHost.ts).
   Direct (Gecko): the container's canvas has its own WebGL2 context, as before. Firefox 161
   kept 41 contexts with no warning, and every frame that leaves a context there (drawImage or
   transferToImageBitmap) waits on the GPU process: 2.5 to 7 ms a frame against 0.1.
   --------------------------------------------------------------------------- */

/** Gecko keeps one WebGL2 context per container canvas (see above); WebKit and Chromium share one. */
export function unionPresentsDirect(userAgent: string): boolean {
  return /Gecko\/\d/i.test(userAgent) && !/AppleWebKit|Chrome|Chromium/i.test(userAgent);
}

/** A WebGL2 context's union program and buffers. */
interface UnionGl {
  readonly gl: WebGL2RenderingContext;
  readonly prog: WebGLProgramHandle;
  readonly vao: WebGLVertexArrayObject;
  readonly lutTex: WebGLTexture;
  uploadedLutKey: string;
}

function createUnionGl(gl: WebGL2RenderingContext): UnionGl | null {
  let prog: WebGLProgramHandle | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let lutTex: WebGLTexture | null = null;
  try {
    prog = createProgram(gl, VERT_FULL, FRAG_UNION_OPTICS);
    vao = gl.createVertexArray();
    lutTex = gl.createTexture();
    if (!vao || !lutTex) throw new Error("Failed to allocate WebGL2 union resources");
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  } catch {
    if (lutTex) gl.deleteTexture(lutTex);
    if (vao) gl.deleteVertexArray(vao);
    if (prog) gl.deleteProgram(prog.p);
    return null;
  }
  return { gl, prog, vao, lutTex, uploadedLutKey: "" };
}

function deleteUnionGl(u: UnionGl): void {
  u.gl.deleteTexture(u.lutTex);
  u.gl.deleteVertexArray(u.vao);
  u.gl.deleteProgram(u.prog.p);
}

/** One renderer's scratch buffers. */
interface UnionScratch {
  lutRgba: Uint8Array | null;
  readonly capsBuf: Float32Array;
  readonly radiiBuf: Float32Array;
}

const newScratch = (): UnionScratch => ({
  lutRgba: null,
  capsBuf: new Float32Array(MAX_UNION_CAPSULES * 4),
  radiiBuf: new Float32Array(MAX_UNION_CAPSULES),
});

/**
 * Draws the union in the top-left pw x ph corner of the context's drawing buffer, where
 * pw x ph is the frame's size in device px. `fit(pw, ph)` sizes the drawing buffer and returns
 * its height. With `scissor`, only that corner is cleared. Returns the frame's size.
 */
function drawUnion(
  u: UnionGl,
  scratch: UnionScratch,
  widthCss: number,
  heightCss: number,
  capsules: readonly UnionCapsule[],
  capCount: number,
  k: number,
  params: PolySminOpticsParams,
  fit: (pw: number, ph: number) => number,
  scissor: boolean,
): { pw: number; ph: number } {
  const { gl, prog, vao, lutTex } = u;
  const { capsBuf, radiiBuf } = scratch;

  const pad = Math.max(0, params.padCss ?? 0);
  const totalW = widthCss + pad * 2;
  const totalH = heightCss + pad * 2;
  const pw = Math.max(2, Math.round(totalW * params.scale));
  const ph = Math.max(2, Math.round(totalH * params.scale));
  const effScale = pw / totalW;

  const bufH = fit(pw, ph);

  let rMin = Infinity;
  for (let i = 0; i < capCount; i++) {
    const c = capsules[i];
    const r = Math.min(c.r, c.hw, c.hh);
    rMin = Math.min(rMin, r);
    const o = i * 4;
    capsBuf[o] = c.cx;
    capsBuf[o + 1] = c.cy;
    capsBuf[o + 2] = c.hw;
    capsBuf[o + 3] = c.hh;
    radiiBuf[i] = r;
  }
  const effBezel = Math.max(2, Math.min(params.optics.bezel, rMin));
  const effOptics = { ...params.optics, bezel: effBezel };
  const pixel = 1 / effScale;

  const lut = getRimLut(effOptics, params.lighting, pixel);
  if (u.uploadedLutKey !== lut.key) {
    const size = lut.bins + 1;
    const count = size * size;
    if (!scratch.lutRgba || scratch.lutRgba.length !== count * 4) {
      scratch.lutRgba = new Uint8Array(count * 4);
    }
    const lutRgba = scratch.lutRgba;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      lutRgba[o] = Math.round(255 * Math.min(1, Math.max(0, lut.hA[i])));
      lutRgba[o + 1] = Math.round(255 * Math.min(1, Math.max(0, lut.sA[i])));
      lutRgba[o + 2] = 0;
      lutRgba[o + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutRgba);
    u.uploadedLutKey = lut.key;
  }

  const sigma = absorptionFor(params.bodyAlpha, effOptics.thickness);
  const rimFloor = Math.min(params.rimAlphaMin, params.bodyAlpha);
  const profileId =
    effOptics.profile === "circle" ? 0 : effOptics.profile === "c2squircle" ? 1 : 2;

  // GL rows count from the bottom: the top-left corner starts at row bufH - ph.
  gl.viewport(0, bufH - ph, pw, ph);
  if (scissor) gl.scissor(0, bufH - ph, pw, ph);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.useProgram(prog.p);
  gl.bindVertexArray(vao);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, lutTex);
  gl.uniform1i(prog.u("uRimLut"), 0);

  // The shader's y is uCanvasPx.y - gl_FragCoord.y: with the buffer's height, the same values as
  // a buffer of exactly pw x ph.
  gl.uniform2f(prog.u("uCanvasPx"), pw, bufH);
  gl.uniform1f(prog.u("uScale"), effScale);
  gl.uniform1f(prog.u("uPad"), pad);
  gl.uniform1i(prog.u("uCapCount"), capCount);
  gl.uniform4fv(prog.u("uCaps"), capsBuf);
  gl.uniform1fv(prog.u("uCapRadii"), radiiBuf);
  gl.uniform4f(prog.u("uGeom"), 0, 0, k, effBezel);
  gl.uniform4f(prog.u("uProfileCfg"), profileId, effOptics.thickness, sigma, rimFloor);
  gl.uniform4f(
    prog.u("uBody"),
    params.bodyRgb.r / 255,
    params.bodyRgb.g / 255,
    params.bodyRgb.b / 255,
    params.borderWidth,
  );
  gl.uniform4f(
    prog.u("uScrim"),
    params.scrimRgb.r / 255,
    params.scrimRgb.g / 255,
    params.scrimRgb.b / 255,
    params.scrimAlpha,
  );
  gl.uniform4f(
    prog.u("uHiColor"),
    params.lighting.highlight.r / 255,
    params.lighting.highlight.g / 255,
    params.lighting.highlight.b / 255,
    0,
  );
  gl.uniform4f(
    prog.u("uShColor"),
    params.lighting.shade.r / 255,
    params.lighting.shade.g / 255,
    params.lighting.shade.b / 255,
    0,
  );
  gl.uniform4f(
    prog.u("uEdge"),
    params.edgeRgb.r / 255,
    params.edgeRgb.g / 255,
    params.edgeRgb.b / 255,
    params.edgeAlpha,
  );
  gl.uniform4f(prog.u("uLutMeta"), lut.cosA, lut.sinA, lut.bins, params.shadowAlpha ?? 0);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return { pw, ph };
}

/* Direct: the container canvas's own context, as before. */
function createDirectRenderer(canvas: HTMLCanvasElement): UnionWebGLRenderer | null {
  const gl = canvas.getContext("webgl2", CONTEXT_ATTRS);
  if (!gl) return null;
  let u = createUnionGl(gl);
  if (!u) return null;
  const scratch = newScratch();
  const fit = (pw: number, ph: number) => {
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    return ph;
  };
  return {
    render(widthCss, heightCss, a, b, k, params) {
      return this.renderCapsules(widthCss, heightCss, [a, b], k, params);
    },
    renderCapsules(widthCss, heightCss, capsules, k, params) {
      const capCount = Math.min(MAX_UNION_CAPSULES, capsules.length);
      if (!u || gl.isContextLost() || capCount === 0) return false;
      drawUnion(u, scratch, widthCss, heightCss, capsules, capCount, k, params, fit, false);
      return true;
    },
    destroy() {
      if (u) deleteUnionGl(u);
      u = null;
    },
  };
}

/* Shared: one context for every container canvas. */
interface SharedUnionGl {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  /** The program and buffers; null while the context is lost. */
  u: UnionGl | null;
}

let shared: SharedUnionGl | null = null;
/** WebGL2 (or this shader) is not available here: every container uses the CPU path. */
let sharedUnavailable = false;
/** Live renderers, each able to redraw its last frame. With none, the shared drawing buffer
 *  shrinks to 1x1 (the context stays). */
const liveRenderers = new Set<() => void>();

/** The program and buffers, warmed (AGENTS.md W8: no dithering, and one draw now, as WebKit
 *  stalls ~50 ms on a program's first draw). Every frame clears its corner first, so this draw
 *  never shows. */
function initSharedGl(gl: WebGL2RenderingContext): UnionGl | null {
  const u = createUnionGl(gl);
  if (!u) return null;
  gl.disable(gl.DITHER);
  gl.enable(gl.SCISSOR_TEST);
  gl.viewport(0, 0, 1, 1);
  gl.scissor(0, 0, 1, 1);
  gl.useProgram(u.prog.p);
  gl.bindVertexArray(u.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return u;
}

function createShared(): SharedUnionGl | null {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const gl = canvas.getContext("webgl2", CONTEXT_ATTRS);
  if (!gl) return null;
  const u = initSharedGl(gl);
  if (!u) return null;
  const s: SharedUnionGl = { canvas, gl, u };
  // As the lens context (lensWebgl.ts): keep the lost context restorable (one context, so no
  // WebKit slot is at stake), and on restore rebuild and redraw every live container. Meanwhile
  // renders return false and the container paints with its CPU path into the same 2D canvas.
  canvas.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    s.u = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    s.u = initSharedGl(gl);
    if (s.u) for (const redraw of [...liveRenderers]) redraw();
  });
  return s;
}

/** The shared context, made on first use; null where WebGL2 (or this shader) isn't available. */
function ensureShared(): SharedUnionGl | null {
  if (shared || sharedUnavailable || typeof document === "undefined") return shared;
  shared = createShared();
  if (!shared) sharedUnavailable = true;
  return shared;
}

/** The shared drawing buffer only grows (a resize reallocates it, and containers of other sizes
 *  take turns in it every frame); each frame draws in its top-left corner. */
function fitShared(s: SharedUnionGl, pw: number, ph: number): number {
  if (s.canvas.width < pw || s.canvas.height < ph) {
    s.canvas.width = Math.max(s.canvas.width, pw);
    s.canvas.height = Math.max(s.canvas.height, ph);
  }
  return s.canvas.height;
}

function createSharedRenderer(canvas: HTMLCanvasElement): UnionWebGLRenderer | null {
  if (!ensureShared()) return null;
  const out = canvas.getContext("2d");
  if (!out) return null;
  let destroyed = false;
  const scratch = newScratch();
  let last: Parameters<UnionWebGLRenderer["renderCapsules"]> | null = null;
  const renderer: UnionWebGLRenderer = {
    render(widthCss, heightCss, a, b, k, params) {
      return this.renderCapsules(widthCss, heightCss, [a, b], k, params);
    },
    renderCapsules(widthCss, heightCss, capsules, k, params) {
      const capCount = Math.min(MAX_UNION_CAPSULES, capsules.length);
      if (destroyed || capCount === 0) return false;
      last = [widthCss, heightCss, capsules, k, params];
      const s = shared;
      const u = s?.u;
      if (!s || !u || s.gl.isContextLost()) return false;
      const { pw, ph } = drawUnion(
        u,
        scratch,
        widthCss,
        heightCss,
        capsules,
        capCount,
        k,
        params,
        (w, h) => fitShared(s, w, h),
        true,
      );
      // Show the frame on the container's canvas: the same pixels, replaced, not blended.
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      out.globalCompositeOperation = "copy";
      out.imageSmoothingEnabled = false;
      out.drawImage(s.canvas, 0, 0, pw, ph, 0, 0, pw, ph);
      return true;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      liveRenderers.delete(redraw);
      if (liveRenderers.size === 0 && shared?.u && !shared.gl.isContextLost()) {
        // Nothing shows the union now: give the drawing buffer's memory back, keep the context.
        shared.canvas.width = 1;
        shared.canvas.height = 1;
      }
    },
  };
  const redraw = () => {
    if (last) renderer.renderCapsules(...last);
  };
  liveRenderers.add(redraw);
  return renderer;
}

export function createUnionWebGLRenderer(canvas: HTMLCanvasElement): UnionWebGLRenderer | null {
  const ua = typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "";
  return unionPresentsDirect(ua) ? createDirectRenderer(canvas) : createSharedRenderer(canvas);
}

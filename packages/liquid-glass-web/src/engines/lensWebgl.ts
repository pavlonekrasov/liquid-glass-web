/* ===========================================================================
   Shared Single-Context Hardware WebGL2 Lens Renderer for Tier 2 (Safari,
   every iOS browser, and Firefox).

   Why a single shared offscreen WebGL2 context?
   - iOS Safari caps active WebGL contexts at ~8-16 per page; sharing 1 context
     and blitting into each glass surface's lightweight 2D canvas supports
     dozens of glass controls with zero context-loss eviction.
   - Replaces WebKit's ~105ms/frame CPU SVG `feDisplacementMap` pipeline with
     a ~0.5ms/frame GPU Float32 Snell + Cauchy + optical-frost shader.
   - Supports both single rounded-box capsules and `GlassContainer` polySmin
     fused meniscus shapes on Safari, iOS Chrome, and Firefox.
   =========================================================================== */

import { VERT_FULL } from "../core/hicShaders.ts";
import { SPECTRAL_BANDS, spectralDelta, type GlassShapeProfile } from "../core/optics.ts";
import type { UnionCapsule } from "../core/union.ts";
import { createProgram, type WebGLProgramHandle } from "./webgl.ts";

export interface LensRenderParams {
  readonly widthCss: number;
  readonly heightCss: number;
  readonly radiusCss: number;
  readonly bezelCss: number;
  readonly thickness: number;
  readonly ior: number;
  readonly profile: GlassShapeProfile;
  readonly minJacobian: number;
  readonly strength: number;
  readonly dispersion: number;
  readonly blurCss: number;
  readonly saturate: number;
  readonly brightness: number;
  readonly contrast: number;
  readonly dpr: number;
  readonly padCss: number;
  readonly cropWidthCss: number;
  readonly cropHeightCss: number;
}

export type LensRenderOutcome = "ok" | "tainted" | "unavailable";

const BAND_OFFSETS = SPECTRAL_BANDS.map((b) => b.offset.toFixed(4)).join(", ");
const BAND_RGB = SPECTRAL_BANDS.map(
  (b) => `vec3(${b.r.toFixed(4)}, ${b.g.toFixed(4)}, ${b.b.toFixed(4)})`,
).join(", ");

const GLSL_LENS_COMMON = /* glsl */ `
const float BAND_OFF[5] = float[5](${BAND_OFFSETS});
const vec3 BAND_COL[5] = vec3[5](${BAND_RGB});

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

float profileH(int mode, float x) {
  float t = clamp(x, 0.0, 1.0);
  if (mode == 0) return sqrt(max(0.0, 1.0 - (1.0 - t) * (1.0 - t)));
  if (mode == 1) {
    float sm = t * t * (3.0 - 2.0 * t);
    t = mix(t, sm, 0.55);
  }
  float om = 1.0 - t;
  return pow(max(0.0, 1.0 - om * om * om * om), 0.25);
}

float profileSlope(int mode, float s, float bezel, float thickness) {
  float x = clamp(s / max(0.001, bezel), 0.0, 1.0);
  float dx = 0.0005;
  float a = min(1.0, x + dx);
  float b = max(0.0, x - dx);
  float df = (profileH(mode, a) - profileH(mode, b)) / max(1e-5, a - b);
  return (thickness / max(0.001, bezel)) * df;
}

float snellDisp(int mode, float s, float bezel, float thickness, float ior, float strength, float minJ) {
  if (s <= 0.0 || s >= bezel || strength <= 0.0001) return 0.0;
  float h = thickness * profileH(mode, s / bezel);
  float m = profileSlope(mode, s, bezel, thickness);
  float t1 = atan(m);
  float sinT2 = clamp(sin(t1) / max(1.01, ior), -0.9995, 0.9995);
  float t2 = asin(sinT2);
  float d = h * tan(t1 - t2) * strength;
  float maxSafe = (1.0 - clamp(minJ, 0.20, 0.55)) * (bezel - s);
  return min(d, maxSafe);
}

vec3 sampleFrost(sampler2D tex, vec2 posCss, vec2 cropSizeCss, float padCss, float blurCss) {
  vec2 invCrop = 1.0 / max(cropSizeCss, vec2(1.0));
  vec2 baseUv = clamp((posCss + vec2(padCss)) * invCrop, vec2(0.001), vec2(0.999));
  if (blurCss <= 0.08) return texture(tex, baseUv).rgb;

  vec3 acc = texture(tex, baseUv).rgb * 0.22;
  float wSum = 0.22;
  const float GOLDEN = 2.39996323;
  for (int i = 1; i <= 12; i++) {
    float fi = float(i);
    float frac = sqrt(fi / 12.0);
    float ang = fi * GOLDEN;
    vec2 offs = vec2(cos(ang), sin(ang)) * (blurCss * frac * 1.45);
    vec2 suv = clamp((posCss + offs + vec2(padCss)) * invCrop, vec2(0.001), vec2(0.999));
    float w = exp(-2.2 * frac * frac);
    acc += texture(tex, suv).rgb * w;
    wSum += w;
  }
  return acc / wSum;
}

vec3 applyTone(vec3 col, float sat, float bright, float cont) {
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 c = mix(vec3(lum), col, sat);
  c *= bright;
  c = (c - 0.5) * cont + 0.5;
  return clamp(c, 0.0, 1.0);
}
`;

const FRAG_SINGLE_LENS = /* glsl */ `#version 300 es
precision highp float;

out vec4 fragColor;

uniform sampler2D uBackdrop;
uniform vec2 uCanvasPx;
uniform float uScale;
uniform vec2 uSizeCss;
uniform vec4 uCropMeta; // padCss, cropW, cropH, radiusCss
uniform vec4 uOptics;   // bezelCss, thickness, ior, minJacobian
uniform vec4 uDisp;     // profileId, strength, spectralDelta, blurCss
uniform vec4 uTone;     // saturate, brightness, contrast, 0

${GLSL_LENS_COMMON}

void main() {
  vec2 glassPos = vec2(
    gl_FragCoord.x / uScale,
    (uCanvasPx.y - gl_FragCoord.y) / uScale
  );
  vec2 halfSize = uSizeCss * 0.5;
  vec3 sg = sdRoundedBoxGrad(glassPos - halfSize, halfSize, uCropMeta.w);
  float pixel = 1.0 / uScale;
  float cov = clamp(0.5 - sg.x / pixel, 0.0, 1.0);
  if (cov <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float s = -sg.x;
  int pid = int(uDisp.x + 0.5);
  float baseD = snellDisp(pid, s, uOptics.x, uOptics.y, uOptics.z, uDisp.y, uOptics.w);
  float delta = uDisp.z;
  vec2 grad = sg.yz;

  vec3 rgb;
  if (delta <= 0.002 || baseD <= 0.01) {
    rgb = sampleFrost(uBackdrop, glassPos - grad * baseD, uCropMeta.yz, uCropMeta.x, uDisp.w);
  } else {
    rgb = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float dBand = baseD * (1.0 + BAND_OFF[k] * delta);
      vec3 tap = sampleFrost(uBackdrop, glassPos - grad * dBand, uCropMeta.yz, uCropMeta.x, uDisp.w);
      rgb += tap * BAND_COL[k];
    }
  }

  rgb = applyTone(rgb, uTone.x, uTone.y, uTone.z);
  fragColor = vec4(rgb * cov, cov);
}
`;

const FRAG_UNION_LENS = /* glsl */ `#version 300 es
precision highp float;

out vec4 fragColor;

uniform sampler2D uBackdrop;
uniform vec2 uCanvasPx;
uniform float uScale;
uniform vec4 uCapA;     // cx, cy, hw, hh
uniform vec4 uCapB;     // cx, cy, hw, hh
uniform vec4 uUnion;    // rA, rB, mergeK, 0
uniform vec4 uCropMeta; // padCss, cropW, cropH, 0
uniform vec4 uOptics;   // bezelCss, thickness, ior, minJacobian
uniform vec4 uDisp;     // profileId, strength, spectralDelta, blurCss
uniform vec4 uTone;     // saturate, brightness, contrast, 0

${GLSL_LENS_COMMON}

vec3 sminPolyGrad(vec2 pos) {
  vec3 a = sdRoundedBoxGrad(pos - uCapA.xy, uCapA.zw, uUnion.x);
  vec3 b = sdRoundedBoxGrad(pos - uCapB.xy, uCapB.zw, uUnion.y);
  float k = uUnion.z;
  if (k <= 0.001) return a.x <= b.x ? a : b;
  float h = max(k - abs(a.x - b.x), 0.0) / k;
  float dist = min(a.x, b.x) - h * h * k * 0.25;
  float wA = a.x <= b.x ? (1.0 - 0.5 * h) : (0.5 * h);
  vec2 g = wA * a.yz + (1.0 - wA) * b.yz;
  return vec3(dist, g);
}

void main() {
  vec2 glassPos = vec2(
    gl_FragCoord.x / uScale,
    (uCanvasPx.y - gl_FragCoord.y) / uScale
  );
  vec3 sg = sminPolyGrad(glassPos);
  float pixel = 1.0 / uScale;
  float cov = clamp(0.5 - sg.x / pixel, 0.0, 1.0);
  if (cov <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float gLen = length(sg.yz);
  vec2 grad = gLen > 1e-4 ? sg.yz / gLen : vec2(0.0, -1.0);
  float saddleDamp = clamp((gLen - 0.15) / 0.6, 0.0, 1.0);

  float s = -sg.x;
  int pid = int(uDisp.x + 0.5);
  float baseD = snellDisp(pid, s, uOptics.x, uOptics.y, uOptics.z, uDisp.y, uOptics.w) * saddleDamp;
  float delta = uDisp.z;

  vec3 rgb;
  if (delta <= 0.002 || baseD <= 0.01) {
    rgb = sampleFrost(uBackdrop, glassPos - grad * baseD, uCropMeta.yz, uCropMeta.x, uDisp.w);
  } else {
    rgb = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float dBand = baseD * (1.0 + BAND_OFF[k] * delta);
      vec3 tap = sampleFrost(uBackdrop, glassPos - grad * dBand, uCropMeta.yz, uCropMeta.x, uDisp.w);
      rgb += tap * BAND_COL[k];
    }
  }

  rgb = applyTone(rgb, uTone.x, uTone.y, uTone.z);
  fragColor = vec4(rgb * cov, cov);
}
`;

interface SharedLensRenderer {
  renderSingle: (
    backdrop: HTMLCanvasElement,
    destCanvas: HTMLCanvasElement,
    destCtx: CanvasRenderingContext2D,
    params: LensRenderParams,
  ) => LensRenderOutcome;
  renderUnion: (
    backdrop: HTMLCanvasElement,
    destCanvas: HTMLCanvasElement,
    destCtx: CanvasRenderingContext2D,
    a: UnionCapsule,
    b: UnionCapsule,
    mergeK: number,
    params: LensRenderParams,
  ) => LensRenderOutcome;
}

let shared: SharedLensRenderer | null | undefined;

function profileToId(profile: GlassShapeProfile): number {
  return profile === "circle" ? 0 : profile === "c2squircle" ? 1 : 2;
}

function createSharedLensRenderer(): SharedLensRenderer | null {
  if (typeof document === "undefined") return null;
  const glCanvas = document.createElement("canvas");
  glCanvas.width = 2;
  glCanvas.height = 2;
  const gl = glCanvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  if (!gl) return null;
  gl.disable(gl.DITHER);

  let singleProg: WebGLProgramHandle | null = null;
  let unionProg: WebGLProgramHandle | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let tex: WebGLTexture | null = null;

  try {
    singleProg = createProgram(gl, VERT_FULL, FRAG_SINGLE_LENS);
    unionProg = createProgram(gl, VERT_FULL, FRAG_UNION_LENS);
    vao = gl.createVertexArray();
    tex = gl.createTexture();
    if (!vao || !tex) throw new Error("Failed to allocate WebGL2 lens resources");

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([128, 128, 128, 255]),
    );

    // Warm both shaders once at init (AGENTS.md Rule W8: avoids first-draw WebKit stall).
    gl.viewport(0, 0, 2, 2);
    gl.bindVertexArray(vao);
    for (const p of [singleProg, unionProg]) {
      gl.useProgram(p.p);
      gl.uniform1i(p.u("uBackdrop"), 0);
      gl.uniform2f(p.u("uCanvasPx"), 2, 2);
      gl.uniform1f(p.u("uScale"), 1);
      gl.uniform4f(p.u("uCropMeta"), 0, 2, 2, 1);
      gl.uniform4f(p.u("uOptics"), 1, 1, 1.5, 0.25);
      gl.uniform4f(p.u("uDisp"), 0, 0, 0, 0);
      gl.uniform4f(p.u("uTone"), 1, 1, 1, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  } catch {
    if (tex) gl.deleteTexture(tex);
    if (vao) gl.deleteVertexArray(vao);
    if (singleProg) gl.deleteProgram(singleProg.p);
    if (unionProg) gl.deleteProgram(unionProg.p);
    return null;
  }

  glCanvas.addEventListener("webglcontextlost", () => {
    shared = undefined;
  });

  const uploadBackdrop = (backdrop: HTMLCanvasElement): LensRenderOutcome => {
    if (gl.isContextLost() || !tex) return "unavailable";
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
    } catch {
      return "tainted";
    }
    return "ok";
  };

  const prepareTarget = (
    destCanvas: HTMLCanvasElement,
    widthCss: number,
    heightCss: number,
    dpr: number,
  ): { pw: number; ph: number; effScale: number } => {
    const pw = Math.max(2, Math.round(widthCss * dpr));
    const ph = Math.max(2, Math.round(heightCss * dpr));
    if (glCanvas.width !== pw || glCanvas.height !== ph) {
      glCanvas.width = pw;
      glCanvas.height = ph;
    }
    if (destCanvas.width !== pw || destCanvas.height !== ph) {
      destCanvas.width = pw;
      destCanvas.height = ph;
    }
    return { pw, ph, effScale: pw / Math.max(1, widthCss) };
  };

  return {
    renderSingle(backdrop, destCanvas, destCtx, params) {
      if (!singleProg || !vao || gl.isContextLost()) return "unavailable";
      const up = uploadBackdrop(backdrop);
      if (up !== "ok") return up;

      const { pw, ph, effScale } = prepareTarget(
        destCanvas,
        params.widthCss,
        params.heightCss,
        params.dpr,
      );
      const radius = Math.min(params.radiusCss, params.widthCss / 2, params.heightCss / 2);
      const bezel = Math.max(1, Math.min(params.bezelCss, radius));

      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(singleProg.p);
      gl.bindVertexArray(vao);
      gl.uniform1i(singleProg.u("uBackdrop"), 0);
      gl.uniform2f(singleProg.u("uCanvasPx"), pw, ph);
      gl.uniform1f(singleProg.u("uScale"), effScale);
      gl.uniform2f(singleProg.u("uSizeCss"), params.widthCss, params.heightCss);
      gl.uniform4f(
        singleProg.u("uCropMeta"),
        params.padCss,
        params.cropWidthCss,
        params.cropHeightCss,
        radius,
      );
      gl.uniform4f(
        singleProg.u("uOptics"),
        bezel,
        params.thickness,
        params.ior,
        params.minJacobian,
      );
      gl.uniform4f(
        singleProg.u("uDisp"),
        profileToId(params.profile),
        Math.max(0, params.strength),
        params.dispersion > 0.01 ? spectralDelta(params.dispersion) : 0,
        Math.max(0, params.blurCss),
      );
      gl.uniform4f(
        singleProg.u("uTone"),
        params.saturate,
        params.brightness,
        params.contrast,
        0,
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      destCtx.clearRect(0, 0, pw, ph);
      destCtx.drawImage(glCanvas, 0, 0);
      return "ok";
    },

    renderUnion(backdrop, destCanvas, destCtx, a, b, mergeK, params) {
      if (!unionProg || !vao || gl.isContextLost()) return "unavailable";
      const up = uploadBackdrop(backdrop);
      if (up !== "ok") return up;

      const { pw, ph, effScale } = prepareTarget(
        destCanvas,
        params.widthCss,
        params.heightCss,
        params.dpr,
      );
      const rA = Math.min(a.r, a.hw, a.hh);
      const rB = Math.min(b.r, b.hw, b.hh);
      const bezel = Math.max(1, Math.min(params.bezelCss, Math.min(rA, rB)));

      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(unionProg.p);
      gl.bindVertexArray(vao);
      gl.uniform1i(unionProg.u("uBackdrop"), 0);
      gl.uniform2f(unionProg.u("uCanvasPx"), pw, ph);
      gl.uniform1f(unionProg.u("uScale"), effScale);
      gl.uniform4f(unionProg.u("uCapA"), a.cx, a.cy, a.hw, a.hh);
      gl.uniform4f(unionProg.u("uCapB"), b.cx, b.cy, b.hw, b.hh);
      gl.uniform4f(unionProg.u("uUnion"), rA, rB, mergeK, 0);
      gl.uniform4f(
        unionProg.u("uCropMeta"),
        params.padCss,
        params.cropWidthCss,
        params.cropHeightCss,
        0,
      );
      gl.uniform4f(
        unionProg.u("uOptics"),
        bezel,
        params.thickness,
        params.ior,
        params.minJacobian,
      );
      gl.uniform4f(
        unionProg.u("uDisp"),
        profileToId(params.profile),
        Math.max(0, params.strength),
        params.dispersion > 0.01 ? spectralDelta(params.dispersion) : 0,
        Math.max(0, params.blurCss),
      );
      gl.uniform4f(
        unionProg.u("uTone"),
        params.saturate,
        params.brightness,
        params.contrast,
        0,
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      destCtx.clearRect(0, 0, pw, ph);
      destCtx.drawImage(glCanvas, 0, 0);
      return "ok";
    },
  };
}

export function getSharedLensRenderer(): SharedLensRenderer | null {
  if (shared === undefined) {
    shared = createSharedLensRenderer();
  }
  return shared;
}

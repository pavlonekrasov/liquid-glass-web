/* ===========================================================================
   Shared Zero-Resize Packed-Pass Hardware WebGL2 Lens Renderer for Tier 2
   (Safari, every iOS browser, and Firefox).

   - Packs all dirty surfaces in a frame into ONE 128 px-quantized shared WebGL2
     canvas (with 60-frame shrink hysteresis), eliminating per-surface backbuffer
     reallocations (`glCanvas.width = pw`) and mid-frame GPU pipeline stalls.
   - Runs cached separable Gaussian `FrostCache` FBO passes BEFORE binding the
     default framebuffer, slashing frosted 5-band Cauchy dispersion from 65
     texture fetches/pixel down to 5 bilinear fetches/pixel (13x reduction).
   - Pools per-mirror WebGL2 textures (`texSubImage2D` in-place updates) and
     blits each job's packed sub-rect cleanly after all WebGL draws finish.
   - Preserves our exact physical optics: `h(0) = 0` Snell's law, 5-band Cauchy
     spectral integration, `minJacobian` anti-fold clamping, and `polySmin` union.
   =========================================================================== */

import {
  GPU_CANVAS_STEP,
  packRects,
  quantizeCanvasDim,
  type PackedSlot,
} from "../core/gpuLayout.ts";
import { VERT_FULL } from "../core/hicShaders.ts";
import { SPECTRAL_BANDS, spectralDelta, type GlassShapeProfile } from "../core/optics.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";
import { MAX_UNION_CAPSULES, type UnionCapsule } from "../core/union.ts";
import { FrostCache } from "./frostCache.ts";
import type { GpuBackdropTexture } from "./gpuScene.ts";
import { createProgram, type WebGLProgramHandle } from "./webgl.ts";

/** A slot copy slower than this (ms, averaged over a batch) means the engine reads the GL canvas back per copy. */
const SLOW_SLOT_COPY_MS = 1;
/** Batches in a row that must be slow before switching to one staging readback per batch. */
const SLOW_COPY_BATCHES = 1;

export interface LensRenderParams {
  readonly widthCss: number;
  readonly heightCss: number;
  /** Rendered viewport box size (differs from widthCss/heightCss when CSS-scaled, e.g. lifted/stretched loupes). */
  readonly boxWidthCss?: number;
  readonly boxHeightCss?: number;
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

/** A 2D canvas the renderer copies into: a mirror canvas on the main thread, or a transferred one in a worker. */
export type LensSurfaceCanvas = HTMLCanvasElement | OffscreenCanvas;
export type LensSurfaceContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type LensBitmapContext = ImageBitmapRenderingContext;
/** A Canvas 2D backdrop crop the renderer uploads. */
export type LensBackdropSource = HTMLCanvasElement | OffscreenCanvas | ImageBitmap;

/** A canvas in this realm: a DOM canvas on the main thread, an `OffscreenCanvas` in a worker. */
function newCanvas(width: number, height: number): LensSurfaceCanvas | null {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : null;
}

export interface BatchLensJob {
  readonly key: string;
  /**
   * The padded crop behind the glass: a Canvas 2D backdrop (uploaded here), or a texture the
   * Tier 2 GPU scene already painted in this context (sampled as is, row 0 = CSS top).
   */
  readonly backdrop: LensBackdropSource | GpuBackdropTexture;
  readonly destCanvas: LensSurfaceCanvas;
  readonly destCtx: LensSurfaceContext | null;
  readonly destBitmapCtx?: LensBitmapContext | null;
  readonly canCommit?: () => boolean;
  readonly params: LensRenderParams;
  readonly sourceSignature: string;
}

const SHRINK_HYSTERESIS_FRAMES = 60;
// Sub-pixel frost (<= 0.45 px, monochrome) stays below Nyquist in a 9-tap inline 3x3
// Gaussian (0 FBO switches). Every visible frost preset ("clear" 0.8 px, "regular" 1.4 px,
// "tinted" 6.0 px+) and any dispersed frosted glass runs through the cached separable
// Gaussian FrostCache — eliminating 3x3 double-edge ghosting on sharp grids/bars while
// keeping the final refraction pass at 1 bilinear fetch per spectral band.
const INLINE_BLUR_MAX_CSS = 0.45;

function shouldUseFrostCache(blurCss: number, dispersion: number): boolean {
  if (blurCss <= 0.08) return false;
  return blurCss > INLINE_BLUR_MAX_CSS || dispersion > 0.01;
}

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

vec3 sampleBackdropFast(
  sampler2D sharpTex,
  sampler2D frostTex,
  int hasFrost,
  vec2 posCss,
  vec2 cropSizeCss,
  float padCss,
  float inlineBlurCss
) {
  vec2 invCrop = 1.0 / max(cropSizeCss, vec2(1.0));
  vec2 uv = clamp((posCss + vec2(padCss)) * invCrop, vec2(0.001), vec2(0.999));
  if (hasFrost == 1) return texture(frostTex, uv).rgb;
  if (inlineBlurCss <= 0.08) return texture(sharpTex, uv).rgb;

  // Compact 9-tap 3x3 Gaussian for fine monochrome frost (0 FBO switches).
  vec2 stepUv = vec2(inlineBlurCss * 1.15) * invCrop;
  vec3 sum = texture(sharpTex, uv).rgb * 0.25;
  sum += texture(sharpTex, clamp(uv + vec2(stepUv.x, 0.0), vec2(0.001), vec2(0.999))).rgb * 0.125;
  sum += texture(sharpTex, clamp(uv - vec2(stepUv.x, 0.0), vec2(0.001), vec2(0.999))).rgb * 0.125;
  sum += texture(sharpTex, clamp(uv + vec2(0.0, stepUv.y), vec2(0.001), vec2(0.999))).rgb * 0.125;
  sum += texture(sharpTex, clamp(uv - vec2(0.0, stepUv.y), vec2(0.001), vec2(0.999))).rgb * 0.125;
  sum += texture(sharpTex, clamp(uv + stepUv, vec2(0.001), vec2(0.999))).rgb * 0.0625;
  sum += texture(sharpTex, clamp(uv - stepUv, vec2(0.001), vec2(0.999))).rgb * 0.0625;
  sum += texture(sharpTex, clamp(uv + vec2(stepUv.x, -stepUv.y), vec2(0.001), vec2(0.999))).rgb * 0.0625;
  sum += texture(sharpTex, clamp(uv + vec2(-stepUv.x, stepUv.y), vec2(0.001), vec2(0.999))).rgb * 0.0625;
  return sum;
}

vec3 applyTone(vec3 col, float sat, float bright, float cont) {
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 c = mix(vec3(lum), col, sat);
  c *= bright;
  c = (c - 0.5) * cont + 0.5;
  return clamp(c, 0.0, 1.0);
}

// Curved-bevel environmental rim mirroring: the outer curved bevel reflects surrounding scene
// colors (seen - under) into a soft crescent facing colourful neighbours, while leaving
// flat uniform backgrounds strictly untouched (delta = 0).
vec3 applyBevelRimMirror(
  vec3 rgb,
  sampler2D sharpTex,
  sampler2D frostTex,
  int hasFrost,
  vec2 screenPos,
  vec2 grad,
  float s,
  float bezel,
  float padCss,
  vec2 cropSizeCss,
  float strength,
  float blurCss,
  float delta
) {
  float bandW = min(5.5, max(2.0, bezel * 0.38));
  if (s <= 0.0 || s >= bandW || padCss < 4.0 || strength <= 0.01) return rgb;
  float into = clamp(s / bandW, 0.0, 1.0);
  float look = min(padCss * 0.85, 13.0) * (1.0 - into);
  vec2 rimAt = screenPos + grad * s;

  vec3 seen;
  if (hasFrost == 1) {
    // uFrost is already Gaussian-blurred: 1 outward fetch compared directly against refracted
    // rgb keeps 12-surface Gecko scroll readbacks fast while catching vivid neighbour crescents.
    seen = sampleBackdropFast(sharpTex, frostTex, 1, rimAt + grad * (look * 0.65), cropSizeCss, padCss, 0.0);
  } else {
    vec2 tang = vec2(-grad.y, grad.x) * 2.5;
    vec2 outMid = rimAt + grad * (look * 0.58);
    seen =
      sampleBackdropFast(sharpTex, frostTex, 0, outMid, cropSizeCss, padCss, 0.0) * 0.4 +
      sampleBackdropFast(sharpTex, frostTex, 0, outMid + tang, cropSizeCss, padCss, 0.0) * 0.3 +
      sampleBackdropFast(sharpTex, frostTex, 0, outMid - tang, cropSizeCss, padCss, 0.0) * 0.3;
  }

  vec3 differs = (seen - rgb) * 1.45;
  float much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
  vec3 hue = differs / max(much, 1e-4);
  much = min(much, 1.0);
  float clarity = 1.0 - smoothstep(2.2, 7.5, blurCss) * 0.65;
  float rimProfile = pow(1.0 - into, 1.8) * smoothstep(0.0, 1.4, s);
  float mirror = clamp(rimProfile * (0.48 + min(delta, 0.25) * 0.65) * clarity, 0.0, 0.72) * much;
  vec3 outCol = rgb * (1.0 - max(-hue, 0.0) * mirror * 0.30);
  outCol += max(clamp(rgb + hue, 0.0, 1.0) - outCol, 0.0) * mirror;
  return outCol;
}
`;

const FRAG_SINGLE_LENS = /* glsl */ `#version 300 es
precision highp float;

out vec4 fragColor;

uniform sampler2D uBackdrop;
uniform sampler2D uFrost;
uniform int uHasFrost;
uniform vec2 uOriginPx;
uniform vec2 uSizePx;
uniform float uScale;
uniform vec2 uSizeCss;
uniform vec2 uBoxSizeCss;
uniform vec4 uCropMeta; // padCss, cropW, cropH, radiusCss
uniform vec4 uOptics;   // bezelCss, thickness, ior, minJacobian
uniform vec4 uDisp;     // profileId, strength, spectralDelta, inlineBlurCss
uniform vec4 uTone;     // saturate, brightness, contrast, blurCss

${GLSL_LENS_COMMON}

void main() {
  vec2 localPx = gl_FragCoord.xy - uOriginPx;
  vec2 glassPos = vec2(
    localPx.x / uScale,
    (uSizePx.y - localPx.y) / uScale
  );
  vec2 halfSize = uSizeCss * 0.5;
  vec3 sg = sdRoundedBoxGrad(glassPos - halfSize, halfSize, uCropMeta.w);
  float pixel = 1.0 / uScale;
  float cov = clamp(0.5 - sg.x / pixel, 0.0, 1.0);
  if (cov <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  // Project local unscaled glass coords into the rendered box coords so CSS-scaled loupes
  // stay 1:1 locked to the underlying backdrop without sub-pixel drift or stretch shift.
  vec2 boxScale = uBoxSizeCss / max(uSizeCss, vec2(1.0));
  vec2 screenPos = glassPos * boxScale;

  float s = -sg.x;
  int pid = int(uDisp.x + 0.5);
  float baseD = snellDisp(pid, s, uOptics.x, uOptics.y, uOptics.z, uDisp.y, uOptics.w);
  float delta = uDisp.z;
  vec2 grad = sg.yz;

  vec3 rgb;
  if (delta <= 0.002 || baseD <= 0.01) {
    rgb = sampleBackdropFast(uBackdrop, uFrost, uHasFrost, screenPos - grad * baseD, uCropMeta.yz, uCropMeta.x, uDisp.w);
  } else {
    rgb = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float dBand = baseD * (1.0 + BAND_OFF[k] * delta);
      vec3 tap = sampleBackdropFast(uBackdrop, uFrost, uHasFrost, screenPos - grad * dBand, uCropMeta.yz, uCropMeta.x, 0.0);
      rgb += tap * BAND_COL[k];
    }
  }

  rgb = applyBevelRimMirror(
    rgb,
    uBackdrop,
    uFrost,
    uHasFrost,
    screenPos,
    grad,
    s,
    uOptics.x,
    uCropMeta.x,
    uCropMeta.yz,
    uDisp.y,
    uTone.w,
    delta
  );
  rgb = applyTone(rgb, uTone.x, uTone.y, uTone.z);
  fragColor = vec4(rgb * cov, cov);
}
`;

const FRAG_UNION_LENS = /* glsl */ `#version 300 es
precision highp float;

const int MAX_CAPS = ${MAX_UNION_CAPSULES};

out vec4 fragColor;

uniform sampler2D uBackdrop;
uniform sampler2D uFrost;
uniform int uHasFrost;
uniform vec2 uOriginPx;
uniform vec2 uSizePx;
uniform float uScale;
uniform int uCapCount;
uniform vec4 uCaps[MAX_CAPS];     // cx, cy, hw, hh
uniform float uCapRadii[MAX_CAPS];
uniform float uMergeK;
uniform vec4 uCropMeta; // padCss, cropW, cropH, 0
uniform vec4 uOptics;   // bezelCss, thickness, ior, minJacobian
uniform vec4 uDisp;     // profileId, strength, spectralDelta, 0
uniform vec4 uTone;     // saturate, brightness, contrast, 0

${GLSL_LENS_COMMON}

vec3 sminPolyGrad(vec2 pos) {
  vec3 acc = sdRoundedBoxGrad(pos - uCaps[0].xy, uCaps[0].zw, uCapRadii[0]);
  float k = uMergeK;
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

void main() {
  vec2 localPx = gl_FragCoord.xy - uOriginPx;
  vec2 glassPos = vec2(
    localPx.x / uScale,
    (uSizePx.y - localPx.y) / uScale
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
    rgb = sampleBackdropFast(uBackdrop, uFrost, uHasFrost, glassPos - grad * baseD, uCropMeta.yz, uCropMeta.x, uDisp.w);
  } else {
    rgb = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float dBand = baseD * (1.0 + BAND_OFF[k] * delta);
      vec3 tap = sampleBackdropFast(uBackdrop, uFrost, uHasFrost, glassPos - grad * dBand, uCropMeta.yz, uCropMeta.x, 0.0);
      rgb += tap * BAND_COL[k];
    }
  }

  rgb = applyBevelRimMirror(
    rgb,
    uBackdrop,
    uFrost,
    uHasFrost,
    glassPos,
    grad,
    s,
    uOptics.x,
    uCropMeta.x,
    uCropMeta.yz,
    uDisp.y * saddleDamp,
    uTone.w,
    delta
  );
  rgb = applyTone(rgb, uTone.x, uTone.y, uTone.z);
  fragColor = vec4(rgb * cov, cov);
}
`;

export interface SharedLensRenderer {
  /** The shared context: the Tier 2 GPU scene paints mirror backdrops into it. */
  readonly gl: WebGL2RenderingContext;
  renderBatch: (jobs: readonly BatchLensJob[]) => LensRenderOutcome[];
  renderBatchAsync: (
    jobs: readonly BatchLensJob[],
    onComplete: (outcomes: readonly LensRenderOutcome[]) => void,
  ) => void;
  renderSingle: (
    backdrop: LensBackdropSource,
    destCanvas: LensSurfaceCanvas,
    destCtx: LensSurfaceContext,
    params: LensRenderParams,
    cacheKey?: string,
    sourceSignature?: string,
  ) => LensRenderOutcome;
  renderUnion: (
    backdrop: LensBackdropSource | GpuBackdropTexture,
    destCanvas: LensSurfaceCanvas,
    destCtx: LensSurfaceContext,
    a: UnionCapsule,
    b: UnionCapsule,
    mergeK: number,
    params: LensRenderParams,
    cacheKey?: string,
    sourceSignature?: string,
  ) => LensRenderOutcome;
  renderUnionCapsules: (
    backdrop: LensBackdropSource | GpuBackdropTexture,
    destCanvas: LensSurfaceCanvas,
    destCtx: LensSurfaceContext,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    cacheKey?: string,
    sourceSignature?: string,
  ) => LensRenderOutcome;
  renderUnionCapsulesAsync: (
    backdrop: LensBackdropSource | GpuBackdropTexture,
    destCanvas: LensSurfaceCanvas,
    destCtx: LensSurfaceContext | null,
    destBitmapCtx: LensBitmapContext | null,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    cacheKey: string,
    sourceSignature: string,
    canCommit: (() => boolean) | undefined,
    onComplete: (outcome: LensRenderOutcome) => void,
  ) => void;
  releaseKey: (key: string) => void;
}

interface PooledTex {
  readonly tex: WebGLTexture;
  w: number;
  h: number;
}

let shared: SharedLensRenderer | null | undefined;
const contextRestoreListeners = new Set<() => void>();

/** Registers a listener invoked if the shared WebGL2 lens context is restored after context loss. */
export function onSharedLensContextRestored(listener: () => void): () => void {
  contextRestoreListeners.add(listener);
  return () => contextRestoreListeners.delete(listener);
}

function profileToId(profile: GlassShapeProfile): number {
  return profile === "circle" ? 0 : profile === "c2squircle" ? 1 : 2;
}

function createSharedLensRenderer(): SharedLensRenderer | null {
  const glCanvas = newCanvas(GPU_CANVAS_STEP, GPU_CANVAS_STEP);
  if (!glCanvas) return null;
  const gl = (glCanvas as HTMLCanvasElement).getContext("webgl2", {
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

  const maxTex = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096;
  const maxVp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
  const maxCanvasDim = Math.min(maxTex, maxVp?.[0] ?? 4096, maxVp?.[1] ?? 4096, 4096);

  let singleProg: WebGLProgramHandle | null = null;
  let unionProg: WebGLProgramHandle | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let fallbackTex: WebGLTexture | null = null;
  let frostCache: FrostCache | null = null;
  const texPool = new Map<string, PooledTex>();

  // 60-frame shrink hysteresis history so the GL canvas never reallocates during motion.
  const recentW: number[] = [];
  const recentH: number[] = [];

  try {
    singleProg = createProgram(gl, VERT_FULL, FRAG_SINGLE_LENS);
    vao = gl.createVertexArray();
    fallbackTex = gl.createTexture();
    if (!vao || !fallbackTex) throw new Error("Failed to allocate WebGL2 lens resources");

    gl.bindTexture(gl.TEXTURE_2D, fallbackTex);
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

    // Warm the primary lens shader once at init (AGENTS.md Rule W8: avoids ~50 ms first-draw WebKit stall).
    // `unionProg` and `FrostCache` are compiled and warmed lazily on first use so standard non-fused
    // Regular/Clear pages skip ~200 ms+ of unused startup shader compilation on Firefox SWGL / mobile GPUs.
    gl.viewport(0, 0, 2, 2);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fallbackTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fallbackTex);
    gl.useProgram(singleProg.p);
    gl.uniform1i(singleProg.u("uBackdrop"), 0);
    gl.uniform1i(singleProg.u("uFrost"), 1);
    gl.uniform1i(singleProg.u("uHasFrost"), 0);
    gl.uniform2f(singleProg.u("uOriginPx"), 0, 0);
    gl.uniform2f(singleProg.u("uSizePx"), 2, 2);
    gl.uniform1f(singleProg.u("uScale"), 1);
    gl.uniform2f(singleProg.u("uSizeCss"), 2, 2);
    gl.uniform2f(singleProg.u("uBoxSizeCss"), 2, 2);
    gl.uniform4f(singleProg.u("uCropMeta"), 0, 2, 2, 1);
    gl.uniform4f(singleProg.u("uOptics"), 1, 1, 1.5, 0.25);
    gl.uniform4f(singleProg.u("uDisp"), 0, 0, 0, 0);
    gl.uniform4f(singleProg.u("uTone"), 1, 1, 1, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  } catch {
    if (fallbackTex) gl.deleteTexture(fallbackTex);
    if (vao) gl.deleteVertexArray(vao);
    if (singleProg) gl.deleteProgram(singleProg.p);
    return null;
  }

  const unionCapsBuf = new Float32Array(MAX_UNION_CAPSULES * 4);
  const unionRadiiBuf = new Float32Array(MAX_UNION_CAPSULES);

  const getUnionProg = (): WebGLProgramHandle | null => {
    if (!unionProg && vao && fallbackTex && !gl.isContextLost()) {
      try {
        unionProg = createProgram(gl, VERT_FULL, FRAG_UNION_LENS);
        gl.viewport(0, 0, 2, 2);
        gl.disable(gl.SCISSOR_TEST);
        gl.bindVertexArray(vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fallbackTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, fallbackTex);
        gl.useProgram(unionProg.p);
        gl.uniform1i(unionProg.u("uBackdrop"), 0);
        gl.uniform1i(unionProg.u("uFrost"), 1);
        gl.uniform1i(unionProg.u("uHasFrost"), 0);
        gl.uniform2f(unionProg.u("uOriginPx"), 0, 0);
        gl.uniform2f(unionProg.u("uSizePx"), 2, 2);
        gl.uniform1f(unionProg.u("uScale"), 1);
        unionCapsBuf.fill(0);
        unionCapsBuf[0] = 1;
        unionCapsBuf[1] = 1;
        unionCapsBuf[2] = 1;
        unionCapsBuf[3] = 1;
        unionRadiiBuf.fill(1);
        gl.uniform1i(unionProg.u("uCapCount"), 1);
        gl.uniform4fv(unionProg.u("uCaps"), unionCapsBuf);
        gl.uniform1fv(unionProg.u("uCapRadii"), unionRadiiBuf);
        gl.uniform1f(unionProg.u("uMergeK"), 0);
        gl.uniform4f(unionProg.u("uCropMeta"), 0, 2, 2, 1);
        gl.uniform4f(unionProg.u("uOptics"), 1, 1, 1.5, 0.25);
        gl.uniform4f(unionProg.u("uDisp"), 0, 0, 0, 0);
        gl.uniform4f(unionProg.u("uTone"), 1, 1, 1, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } catch {
        unionProg = null;
      }
    }
    return unionProg;
  };

  // Firefox re-reads the whole GL canvas on every drawImage from it (~3.9 ms per slot copy,
  // ~65 ms for 12 surfaces); WebKit copies on the GPU (~0.01 ms). After a few batches that
  // average over SLOW_SLOT_COPY_MS per copy, read the canvas back once per batch into a 2D
  // staging canvas and copy the slots from there (~5 ms for 12 surfaces).
  let stagingCanvas: LensSurfaceCanvas | null = null;
  let stagingCtx: LensSurfaceContext | null = null;
  let slowCopyBatches = 0;

  const getFrostCache = (): FrostCache | null => {
    if (!frostCache && vao && fallbackTex && !gl.isContextLost()) {
      try {
        frostCache = new FrostCache(gl, vao, fallbackTex);
      } catch {
        frostCache = null;
      }
    }
    return frostCache;
  };

  glCanvas.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    shared = undefined;
  });
  glCanvas.addEventListener("webglcontextrestored", () => {
    shared = undefined;
    for (const listener of contextRestoreListeners) listener();
  });

  const ensureCanvasSize = (needW: number, needH: number) => {
    const qW = quantizeCanvasDim(needW, maxCanvasDim);
    const qH = quantizeCanvasDim(needH, maxCanvasDim);
    recentW.push(qW);
    recentH.push(qH);
    if (recentW.length > SHRINK_HYSTERESIS_FRAMES) recentW.shift();
    if (recentH.length > SHRINK_HYSTERESIS_FRAMES) recentH.shift();

    let nextW = glCanvas.width;
    let nextH = glCanvas.height;
    if (qW > nextW) {
      nextW = qW;
    } else if (recentW.length >= SHRINK_HYSTERESIS_FRAMES) {
      const peakW = Math.max(...recentW);
      if (peakW < nextW) nextW = peakW;
    }
    if (qH > nextH) {
      nextH = qH;
    } else if (recentH.length >= SHRINK_HYSTERESIS_FRAMES) {
      const peakH = Math.max(...recentH);
      if (peakH < nextH) nextH = peakH;
    }
    if (glCanvas.width !== nextW || glCanvas.height !== nextH) {
      glCanvas.width = nextW;
      glCanvas.height = nextH;
      getGlassTelemetry().tick(GLASS_TELEMETRY_COUNTER.tier2GlResize);
    }
  };

  const uploadBackdrop = (
    key: string,
    backdrop: LensBackdropSource,
  ): { readonly outcome: LensRenderOutcome; readonly tex: WebGLTexture | null } => {
    if (gl.isContextLost()) return { outcome: "unavailable", tex: null };
    let entry = texPool.get(key);
    if (!entry) {
      const tex = gl.createTexture();
      if (!tex) return { outcome: "unavailable", tex: null };
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      entry = { tex, w: 0, h: 0 };
      texPool.set(key, entry);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    try {
      if (entry.w === backdrop.width && entry.h === backdrop.height && entry.w > 0) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
        entry.w = backdrop.width;
        entry.h = backdrop.height;
      }
    } catch {
      return { outcome: "tainted", tex: null };
    }
    return { outcome: "ok", tex: entry.tex };
  };

  const drawSingleIntoSlot = (
    slot: PackedSlot,
    glH: number,
    sharpTex: WebGLTexture,
    frostTex: WebGLTexture | null,
    params: LensRenderParams,
  ) => {
    if (!singleProg || !vao || !fallbackTex) return;
    const glX = slot.x;
    const glY = glH - slot.y - slot.h;
    const effScale = slot.w / Math.max(1, params.widthCss);
    const radius = Math.min(params.radiusCss, params.widthCss / 2, params.heightCss / 2);
    const bezel = Math.max(1, Math.min(params.bezelCss, radius));

    gl.viewport(glX, glY, slot.w, slot.h);
    gl.scissor(glX, glY, slot.w, slot.h);
    gl.useProgram(singleProg.p);
    gl.bindVertexArray(vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sharpTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, frostTex ?? fallbackTex);

    gl.uniform1i(singleProg.u("uBackdrop"), 0);
    gl.uniform1i(singleProg.u("uFrost"), 1);
    gl.uniform1i(singleProg.u("uHasFrost"), frostTex ? 1 : 0);
    gl.uniform2f(singleProg.u("uOriginPx"), glX, glY);
    gl.uniform2f(singleProg.u("uSizePx"), slot.w, slot.h);
    gl.uniform1f(singleProg.u("uScale"), effScale);
    gl.uniform2f(singleProg.u("uSizeCss"), params.widthCss, params.heightCss);
    gl.uniform2f(
      singleProg.u("uBoxSizeCss"),
      params.boxWidthCss ?? params.widthCss,
      params.boxHeightCss ?? params.heightCss,
    );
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
      frostTex ? 0 : Math.max(0, params.blurCss),
    );
    gl.uniform4f(
      singleProg.u("uTone"),
      params.saturate,
      params.brightness,
      params.contrast,
      Math.max(0, params.blurCss),
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const runBatch = (
    jobs: readonly BatchLensJob[],
    onComplete?: (outcomes: readonly LensRenderOutcome[]) => void,
  ): LensRenderOutcome[] => {
    const outcomes: LensRenderOutcome[] = jobs.map(() => "unavailable");
    if (!singleProg || !vao || gl.isContextLost() || jobs.length === 0) {
      onComplete?.(outcomes);
      return outcomes;
    }

    const telemetry = getGlassTelemetry();
    frostCache?.beginFrame();

    interface PreparedJob {
      readonly jobIndex: number;
      readonly job: BatchLensJob;
      readonly pw: number;
      readonly ph: number;
      readonly sharpTex: WebGLTexture;
      readonly frostTex: WebGLTexture | null;
    }

    // Stage 1: Upload backdrops & compute all separable frost FBOs BEFORE touching the default FB.
    const prepared: PreparedJob[] = [];
    const frostT0 = telemetry.enabled ? performance.now() : 0;
    let frostRuns = 0;

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const backdrop = job.backdrop;
      const up =
        "texture" in backdrop
          ? { outcome: "ok" as const, tex: backdrop.texture }
          : uploadBackdrop(job.key, backdrop);
      if (up.outcome !== "ok" || !up.tex) {
        outcomes[i] = up.outcome;
        continue;
      }
      const pw = Math.max(2, Math.round(job.params.widthCss * job.params.dpr));
      const ph = Math.max(2, Math.round(job.params.heightCss * job.params.dpr));
      let frostTex: WebGLTexture | null = null;
      if (shouldUseFrostCache(job.params.blurCss, job.params.dispersion)) {
        const fr = getFrostCache()?.ensure(
          job.key,
          up.tex,
          backdrop.width,
          backdrop.height,
          job.params.cropWidthCss,
          job.params.cropHeightCss,
          job.params.blurCss,
          job.sourceSignature,
        );
        if (fr) {
          frostTex = fr.texture;
          if (fr.cacheHit) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2FrostHit);
          else frostRuns += 1;
        }
      }
      prepared.push({ jobIndex: i, job, pw, ph, sharpTex: up.tex, frostTex });
    }
    if (telemetry.enabled && frostRuns > 0) {
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Frost, performance.now() - frostT0, frostRuns);
    }
    if (prepared.length === 0) {
      frostCache?.sweep();
      onComplete?.(outcomes);
      return outcomes;
    }

    // Stage 2: Shelf-pack all dirty surfaces into ONE quantized GL canvas & draw in one pass.
    const packed = packRects(
      prepared.map((p) => ({ w: p.pw, h: p.ph })),
      maxCanvasDim,
    );
    ensureCanvasSize(packed.width, packed.height);
    const glH = glCanvas.height;

    const glassT0 = telemetry.enabled ? performance.now() : 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);

    let totalPixels = 0;
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      const slot = packed.slots[i];
      if (!slot) continue;
      drawSingleIntoSlot(slot, glH, p.sharpTex, p.frostTex, p.job.params);
      totalPixels += slot.w * slot.h;
    }
    gl.disable(gl.SCISSOR_TEST);
    if (telemetry.enabled) {
      telemetry.tick(
        GLASS_TELEMETRY_COUNTER.tier2Glass,
        performance.now() - glassT0,
        prepared.length,
      );
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Kpx, 0, Math.round(totalPixels / 1000));
    }

    // Stage 3: Copy each packed surface out to its destination canvas.
    // On Gecko workers, destination canvases use ImageBitmapRenderingContext (`destBitmapCtx`):
    // one `glCanvas.transferToImageBitmap()` + parallel `createImageBitmap(glBmp, slot)` slices
    // bypasses Gecko's 30-70 ms per-canvas OffscreenCanvas 2D promotion stalls (~7.2 ms vs ~14 ms).
    const copyT0 = telemetry.enabled ? performance.now() : 0;
    const hasBitmapTarget =
      Boolean(onComplete) &&
      typeof OffscreenCanvas !== "undefined" &&
      glCanvas instanceof OffscreenCanvas &&
      typeof glCanvas.transferToImageBitmap === "function" &&
      typeof createImageBitmap === "function" &&
      prepared.some((p) => Boolean(p.job.destBitmapCtx));

    if (hasBitmapTarget) {
      const glBmp = (glCanvas as OffscreenCanvas).transferToImageBitmap();
      const tasks: Promise<void>[] = [];
      for (let i = 0; i < prepared.length; i++) {
        const p = prepared[i];
        const slot = packed.slots[i];
        if (!slot) continue;
        const { destCanvas, destCtx, destBitmapCtx, canCommit } = p.job;
        if (destBitmapCtx) {
          // Gecko's ImageBitmapRenderingContext.transferFromImageBitmap ignores the lazy
          // sub-rect crop on ImageBitmaps unless resizeWidth/resizeHeight forces a cropped surface.
          const cropOpts: ImageBitmapOptions = {
            resizeWidth: slot.w,
            resizeHeight: slot.h,
            resizeQuality: "pixelated",
          };
          tasks.push(
            createImageBitmap(glBmp, slot.x, slot.y, slot.w, slot.h, cropOpts).then(
              (bmp) => {
                try {
                  if (!canCommit || canCommit()) {
                    if (destCanvas.width !== slot.w || destCanvas.height !== slot.h) {
                      destCanvas.width = slot.w;
                      destCanvas.height = slot.h;
                    }
                    destBitmapCtx.transferFromImageBitmap(bmp);
                  }
                  outcomes[p.jobIndex] = "ok";
                } finally {
                  bmp.close();
                }
              },
              () => {
                outcomes[p.jobIndex] = "unavailable";
              },
            ),
          );
        } else if (destCtx) {
          if (destCanvas.width !== slot.w || destCanvas.height !== slot.h) {
            destCanvas.width = slot.w;
            destCanvas.height = slot.h;
          }
          destCtx.clearRect(0, 0, slot.w, slot.h);
          destCtx.drawImage(glBmp, slot.x, slot.y, slot.w, slot.h, 0, 0, slot.w, slot.h);
          outcomes[p.jobIndex] = "ok";
        }
      }
      Promise.all(tasks).finally(() => {
        glBmp.close();
        if (telemetry.enabled) {
          telemetry.tick(
            GLASS_TELEMETRY_COUNTER.tier2Copy,
            performance.now() - copyT0,
            prepared.length,
          );
        }
        frostCache?.sweep();
        onComplete?.(outcomes);
      });
      return outcomes;
    }

    // Synchronous 2D copy path (WebKit GPU-to-GPU ~0.12 ms/frame, Chromium, main-thread Firefox).
    // When direct `drawImage(glCanvas)` does a full GL readback per slot (Firefox main thread:
    // ~4-5 ms/slot), the first slow multi-slot batch enables a single reused 2D staging canvas.
    let copySource: LensSurfaceCanvas = glCanvas;
    if (stagingCanvas && stagingCtx) {
      if (stagingCanvas.width !== glCanvas.width || stagingCanvas.height !== glCanvas.height) {
        stagingCanvas.width = glCanvas.width;
        stagingCanvas.height = glCanvas.height;
      }
      stagingCtx.clearRect(0, 0, packed.width, packed.height);
      stagingCtx.drawImage(glCanvas, 0, 0, packed.width, packed.height, 0, 0, packed.width, packed.height);
      copySource = stagingCanvas;
    }
    const judgeCopies = !stagingCtx && prepared.length >= 2;
    const judgeT0 = judgeCopies ? performance.now() : 0;
    let copies = 0;
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      const slot = packed.slots[i];
      if (!slot) continue;
      const { destCanvas, destCtx } = p.job;
      if (!destCtx) continue;
      if (destCanvas.width !== slot.w || destCanvas.height !== slot.h) {
        destCanvas.width = slot.w;
        destCanvas.height = slot.h;
      }
      destCtx.clearRect(0, 0, slot.w, slot.h);
      destCtx.drawImage(copySource, slot.x, slot.y, slot.w, slot.h, 0, 0, slot.w, slot.h);
      copies += 1;
      outcomes[p.jobIndex] = "ok";
    }
    if (judgeCopies && copies >= 2) {
      const perCopyMs = (performance.now() - judgeT0) / copies;
      slowCopyBatches = perCopyMs > SLOW_SLOT_COPY_MS ? slowCopyBatches + 1 : 0;
      if (slowCopyBatches >= SLOW_COPY_BATCHES) {
        stagingCanvas = newCanvas(1, 1);
        stagingCtx =
          (stagingCanvas?.getContext("2d", { willReadFrequently: true }) as
            | LensSurfaceContext
            | null
            | undefined) ?? null;
        if (!stagingCtx) stagingCanvas = null;
      }
    }
    if (telemetry.enabled) {
      telemetry.tick(
        GLASS_TELEMETRY_COUNTER.tier2Copy,
        performance.now() - copyT0,
        prepared.length,
      );
    }

    frostCache?.sweep();
    onComplete?.(outcomes);
    return outcomes;
  };

  const runUnionCapsules = (
    backdrop: LensBackdropSource | GpuBackdropTexture,
    destCanvas: LensSurfaceCanvas,
    destCtx: LensSurfaceContext | null,
    destBitmapCtx: LensBitmapContext | null,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    cacheKey = "__union__",
    sourceSignature = "",
    canCommit?: () => boolean,
    onComplete?: (outcome: LensRenderOutcome) => void,
  ): LensRenderOutcome => {
    const activeUnionProg = getUnionProg();
    const capCount = Math.min(MAX_UNION_CAPSULES, capsules.length);
    if (!activeUnionProg || !vao || !fallbackTex || gl.isContextLost() || capCount === 0) {
      onComplete?.("unavailable");
      return "unavailable";
    }
    frostCache?.beginFrame();
    let sharpTex: WebGLTexture | null = null;
    if ("texture" in backdrop) {
      sharpTex = backdrop.texture;
    } else {
      const up = uploadBackdrop(cacheKey, backdrop);
      if (up.outcome !== "ok" || !up.tex) {
        onComplete?.(up.outcome);
        return up.outcome;
      }
      sharpTex = up.tex;
    }

    const pw = Math.max(2, Math.round(params.widthCss * params.dpr));
    const ph = Math.max(2, Math.round(params.heightCss * params.dpr));

    let frostTex: WebGLTexture | null = null;
    if (shouldUseFrostCache(params.blurCss, params.dispersion)) {
      const fr = getFrostCache()?.ensure(
        cacheKey,
        sharpTex,
        backdrop.width,
        backdrop.height,
        params.cropWidthCss,
        params.cropHeightCss,
        params.blurCss,
        sourceSignature,
      );
      if (fr) frostTex = fr.texture;
    }

    ensureCanvasSize(pw, ph);
    const glH = glCanvas.height;
    const glY = glH - ph;
    const effScale = pw / Math.max(1, params.widthCss);

    let minR = Infinity;
    for (let i = 0; i < capCount; i++) {
      const c = capsules[i];
      const r = Math.min(c.r, c.hw, c.hh);
      minR = Math.min(minR, r);
      const o = i * 4;
      unionCapsBuf[o] = c.cx;
      unionCapsBuf[o + 1] = c.cy;
      unionCapsBuf[o + 2] = c.hw;
      unionCapsBuf[o + 3] = c.hh;
      unionRadiiBuf[i] = r;
    }
    const bezel = Math.max(1, Math.min(params.bezelCss, minR));

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.viewport(0, glY, pw, ph);
    gl.scissor(0, glY, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(activeUnionProg.p);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sharpTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, frostTex ?? fallbackTex);

    gl.uniform1i(activeUnionProg.u("uBackdrop"), 0);
    gl.uniform1i(activeUnionProg.u("uFrost"), 1);
    gl.uniform1i(activeUnionProg.u("uHasFrost"), frostTex ? 1 : 0);
    gl.uniform2f(activeUnionProg.u("uOriginPx"), 0, glY);
    gl.uniform2f(activeUnionProg.u("uSizePx"), pw, ph);
    gl.uniform1f(activeUnionProg.u("uScale"), effScale);
    gl.uniform1i(activeUnionProg.u("uCapCount"), capCount);
    gl.uniform4fv(activeUnionProg.u("uCaps"), unionCapsBuf);
    gl.uniform1fv(activeUnionProg.u("uCapRadii"), unionRadiiBuf);
    gl.uniform1f(activeUnionProg.u("uMergeK"), mergeK);
    gl.uniform4f(
      activeUnionProg.u("uCropMeta"),
      params.padCss,
      params.cropWidthCss,
      params.cropHeightCss,
      0,
    );
    gl.uniform4f(
      activeUnionProg.u("uOptics"),
      bezel,
      params.thickness,
      params.ior,
      params.minJacobian,
    );
    gl.uniform4f(
      activeUnionProg.u("uDisp"),
      profileToId(params.profile),
      Math.max(0, params.strength),
      params.dispersion > 0.01 ? spectralDelta(params.dispersion) : 0,
      frostTex ? 0 : Math.max(0, params.blurCss),
    );
    gl.uniform4f(
      activeUnionProg.u("uTone"),
      params.saturate,
      params.brightness,
      params.contrast,
      Math.max(0, params.blurCss),
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);

    if (
      destBitmapCtx &&
      typeof OffscreenCanvas !== "undefined" &&
      glCanvas instanceof OffscreenCanvas &&
      typeof glCanvas.transferToImageBitmap === "function"
    ) {
      const glBmp = glCanvas.transferToImageBitmap();
      if (pw === glBmp.width && ph === glBmp.height) {
        try {
          if (!canCommit || canCommit()) {
            if (destCanvas.width !== pw || destCanvas.height !== ph) {
              destCanvas.width = pw;
              destCanvas.height = ph;
            }
            destBitmapCtx.transferFromImageBitmap(glBmp);
          }
        } finally {
          glBmp.close();
        }
        frostCache?.sweep();
        onComplete?.("ok");
        return "ok";
      }
      if (onComplete && typeof createImageBitmap === "function") {
        createImageBitmap(glBmp, 0, 0, pw, ph, {
          resizeWidth: pw,
          resizeHeight: ph,
          resizeQuality: "pixelated",
        }).then(
          (bmp) => {
            try {
              if (!canCommit || canCommit()) {
                if (destCanvas.width !== pw || destCanvas.height !== ph) {
                  destCanvas.width = pw;
                  destCanvas.height = ph;
                }
                destBitmapCtx.transferFromImageBitmap(bmp);
              }
            } finally {
              bmp.close();
              glBmp.close();
            }
            frostCache?.sweep();
            onComplete("ok");
          },
          () => {
            glBmp.close();
            frostCache?.sweep();
            onComplete("unavailable");
          },
        );
        return "ok";
      }
      glBmp.close();
      frostCache?.sweep();
      onComplete?.("unavailable");
      return "unavailable";
    }

    if (!destCtx) {
      frostCache?.sweep();
      onComplete?.("unavailable");
      return "unavailable";
    }
    if (destCanvas.width !== pw || destCanvas.height !== ph) {
      destCanvas.width = pw;
      destCanvas.height = ph;
    }
    destCtx.clearRect(0, 0, pw, ph);
    destCtx.drawImage(glCanvas, 0, 0, pw, ph, 0, 0, pw, ph);
    frostCache?.sweep();
    onComplete?.("ok");
    return "ok";
  };

  return {
    gl,
    renderBatch(jobs) {
      return runBatch(jobs);
    },
    renderBatchAsync(jobs, onComplete) {
      runBatch(jobs, onComplete);
    },

    renderSingle(
      backdrop,
      destCanvas,
      destCtx,
      params,
      cacheKey = "__single__",
      sourceSignature = "",
    ) {
      const [outcome] = runBatch([
        { key: cacheKey, backdrop, destCanvas, destCtx, params, sourceSignature },
      ]);
      return outcome ?? "unavailable";
    },

    renderUnion(
      backdrop,
      destCanvas,
      destCtx,
      a,
      b,
      mergeK,
      params,
      cacheKey = "__union__",
      sourceSignature = "",
    ) {
      return runUnionCapsules(
        backdrop,
        destCanvas,
        destCtx,
        null,
        [a, b],
        mergeK,
        params,
        cacheKey,
        sourceSignature,
      );
    },

    renderUnionCapsules(
      backdrop,
      destCanvas,
      destCtx,
      capsules,
      mergeK,
      params,
      cacheKey = "__union__",
      sourceSignature = "",
    ) {
      return runUnionCapsules(
        backdrop,
        destCanvas,
        destCtx,
        null,
        capsules,
        mergeK,
        params,
        cacheKey,
        sourceSignature,
      );
    },

    renderUnionCapsulesAsync(
      backdrop,
      destCanvas,
      destCtx,
      destBitmapCtx,
      capsules,
      mergeK,
      params,
      cacheKey,
      sourceSignature,
      canCommit,
      onComplete,
    ) {
      runUnionCapsules(
        backdrop,
        destCanvas,
        destCtx,
        destBitmapCtx,
        capsules,
        mergeK,
        params,
        cacheKey,
        sourceSignature,
        canCommit,
        onComplete,
      );
    },

    releaseKey(key) {
      frostCache?.evict(key);
      const pooled = texPool.get(key);
      if (pooled) {
        if (!gl.isContextLost()) gl.deleteTexture(pooled.tex);
        texPool.delete(key);
      }
    },
  };
}

export function getSharedLensRenderer(): SharedLensRenderer | null {
  if (shared === undefined) {
    shared = createSharedLensRenderer();
  }
  return shared;
}

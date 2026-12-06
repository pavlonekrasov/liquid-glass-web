/* ===========================================================================
   Cached Cell-Downsampled Separable Gaussian Frost Pyramid for WebGL2.

   Architecture adapted from Glass-HQ/liquid-glass (MIT)
   `packages/liquid-glass/src/render/frost.ts`,
   `packages/liquid-glass/src/render/shaders/frost-down.frag.glsl`, and
   `packages/liquid-glass/src/render/shaders/frost-blur.frag.glsl`.

   Why a 3-pass separable frost cache instead of inline Poisson taps?
   - Replaces 13 Poisson taps x 5 Cauchy bands = 65 texture fetches/pixel inside
     the refraction shader with 1 bilinear fetch/band = 5 fetches/pixel (13x less
     fragment texture bandwidth).
   - Produces true artifact-free Gaussian frost even at large `frost` radii (6-16 px)
     where 13 Poisson taps ring and alias.
   - Caches the blurred FBO per mirror key + source signature so static backdrops
     and optics tweaks reuse the blurred texture in 0.00 ms.
   =========================================================================== */

import { frostCellCss } from "../core/gpuLayout.ts";
import { VERT_FULL } from "../core/hicShaders.ts";
import { createProgram, type WebGLProgramHandle } from "./webgl.ts";

const MAX_BLUR_TAPS = 16;
const SWEEP_IDLE_FRAMES = 180;

const FRAG_FROST_DOWN = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform vec2 uSourceSize;
uniform vec2 uCellPx;
uniform int uTaps;

out vec4 fragColor;

void main() {
  vec2 origin = (gl_FragCoord.xy - 0.5) * uCellPx;
  vec4 sum = vec4(0.0);
  float count = 0.0;
  for (int y = 0; y < 8; y += 1) {
    if (y >= uTaps) break;
    for (int x = 0; x < 8; x += 1) {
      if (x >= uTaps) break;
      vec2 at = origin + (vec2(float(x), float(y)) + 0.5) / float(uTaps) * uCellPx;
      vec2 uv = clamp(at / max(uSourceSize, vec2(1.0)), vec2(0.0005), vec2(0.9995));
      sum += texture(uSource, uv);
      count += 1.0;
    }
  }
  fragColor = sum / max(count, 1.0);
}
`;

const FRAG_FROST_BLUR = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform ivec2 uAxis;
uniform float uSigma;
uniform int uTaps;

out vec4 fragColor;

void main() {
  ivec2 size = textureSize(uSource, 0);
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 sum = texelFetch(uSource, clamp(at, ivec2(0), size - 1), 0);
  float total = 1.0;
  float invTwoSigmaSq = 0.5 / max(uSigma * uSigma, 0.0001);
  for (int tap = 1; tap <= 16; tap += 1) {
    if (tap > uTaps) break;
    float ft = float(tap);
    float w = exp(-ft * ft * invTwoSigmaSq);
    ivec2 ahead = clamp(at + uAxis * tap, ivec2(0), size - 1);
    ivec2 behind = clamp(at - uAxis * tap, ivec2(0), size - 1);
    sum += (texelFetch(uSource, ahead, 0) + texelFetch(uSource, behind, 0)) * w;
    total += 2.0 * w;
  }
  fragColor = sum / total;
}
`;

interface FboTarget {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;
}

interface FrostEntry {
  width: number;
  height: number;
  down: FboTarget;
  across: FboTarget;
  blurred: FboTarget;
  signature: string;
  usedAt: number;
}

export interface FrostResult {
  readonly texture: WebGLTexture;
  readonly cacheHit: boolean;
}

function createFboTarget(gl: WebGL2RenderingContext, width: number, height: number): FboTarget | null {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!texture || !framebuffer) {
    if (texture) gl.deleteTexture(texture);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { texture, framebuffer, width, height };
}

function deleteFboTarget(gl: WebGL2RenderingContext, target: FboTarget) {
  gl.deleteFramebuffer(target.framebuffer);
  gl.deleteTexture(target.texture);
}

export class FrostCache {
  private readonly gl: WebGL2RenderingContext;
  private readonly downProg: WebGLProgramHandle;
  private readonly blurProg: WebGLProgramHandle;
  private readonly vao: WebGLVertexArrayObject;
  private readonly entries = new Map<string, FrostEntry>();
  private frame = 0;

  constructor(
    gl: WebGL2RenderingContext,
    sharedVao: WebGLVertexArrayObject,
    dummySourceTex: WebGLTexture,
  ) {
    this.gl = gl;
    this.vao = sharedVao;
    this.downProg = createProgram(gl, VERT_FULL, FRAG_FROST_DOWN);
    this.blurProg = createProgram(gl, VERT_FULL, FRAG_FROST_BLUR);

    // Warm both frost programs at init (AGENTS.md Rule W8: avoids ~50 ms first-draw stall in WebKit).
    // Bind `dummySourceTex` (never `dummy.texture`) so WebKit never sees a texture/FBO feedback loop.
    const dummy = createFboTarget(gl, 2, 2);
    if (dummy) {
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(this.vao);
      gl.viewport(0, 0, 2, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, dummySourceTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dummy.framebuffer);
      gl.useProgram(this.downProg.p);
      gl.uniform1i(this.downProg.u("uSource"), 0);
      gl.uniform2f(this.downProg.u("uSourceSize"), 2, 2);
      gl.uniform2f(this.downProg.u("uCellPx"), 1, 1);
      gl.uniform1i(this.downProg.u("uTaps"), 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.useProgram(this.blurProg.p);
      gl.uniform1i(this.blurProg.u("uSource"), 0);
      gl.uniform2i(this.blurProg.u("uAxis"), 1, 0);
      gl.uniform1f(this.blurProg.u("uSigma"), 1);
      gl.uniform1i(this.blurProg.u("uTaps"), 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      deleteFboTarget(gl, dummy);
    }
  }

  beginFrame(): void {
    this.frame += 1;
  }

  /**
   * Returns a cached separable Gaussian blur of `sourceTex` matching `(blurCss, sourceSignature)`.
   * Recomputes only when the backdrop signature or blur radius changes.
   */
  ensure(
    key: string,
    sourceTex: WebGLTexture,
    srcW: number,
    srcH: number,
    cropWidthCss: number,
    cropHeightCss: number,
    blurCss: number,
    sourceSignature: string,
  ): FrostResult | null {
    const gl = this.gl;
    if (gl.isContextLost() || srcW < 1 || srcH < 1 || cropWidthCss <= 0 || cropHeightCss <= 0) {
      return null;
    }

    const sigma = Math.max(0.1, blurCss);
    const cell = frostCellCss(sigma);
    const width = Math.max(2, Math.ceil(cropWidthCss / cell));
    const height = Math.max(2, Math.ceil(cropHeightCss / cell));
    const sig = `${sourceSignature}|${sigma.toFixed(2)}|${srcW}x${srcH}|${width}x${height}`;

    let entry = this.entries.get(key);
    if (entry && (entry.width !== width || entry.height !== height)) {
      this.deleteEntry(key, entry);
      entry = undefined;
    }

    if (!entry) {
      const down = createFboTarget(gl, width, height);
      const across = createFboTarget(gl, width, height);
      const blurred = createFboTarget(gl, width, height);
      if (!down || !across || !blurred) {
        if (down) deleteFboTarget(gl, down);
        if (across) deleteFboTarget(gl, across);
        if (blurred) deleteFboTarget(gl, blurred);
        return null;
      }
      entry = { width, height, down, across, blurred, signature: "", usedAt: this.frame };
      this.entries.set(key, entry);
    }

    entry.usedAt = this.frame;
    if (sourceSignature !== "" && entry.signature === sig) {
      return { texture: entry.blurred.texture, cacheHit: true };
    }

    // Map `frostTex` [0..1] UV range 1:1 onto `sourceTex` [0..srcW, 0..srcH] with 0.00 px
    // fractional-crop drift, and convert CSS sigma directly into frost-texel units per axis.
    const cellPxX = srcW / width;
    const cellPxY = srcH / height;
    const downTaps = Math.min(8, Math.max(1, Math.ceil(Math.max(cellPxX, cellPxY) / 2)));
    const sigmaX = Math.max(0.05, (sigma * width) / cropWidthCss);
    const sigmaY = Math.max(0.05, (sigma * height) / cropHeightCss);
    const tapsX = Math.min(MAX_BLUR_TAPS, Math.max(1, Math.ceil(2.5 * sigmaX)));
    const tapsY = Math.min(MAX_BLUR_TAPS, Math.max(1, Math.ceil(2.5 * sigmaY)));

    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, width, height);
    // Unbind TEXTURE1 before writing FBO targets so previous frame's `uFrost` never forms a WebGL2 feedback loop.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    // Pass 1: cell downsample
    gl.bindFramebuffer(gl.FRAMEBUFFER, entry.down.framebuffer);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.useProgram(this.downProg.p);
    gl.uniform1i(this.downProg.u("uSource"), 0);
    gl.uniform2f(this.downProg.u("uSourceSize"), srcW, srcH);
    gl.uniform2f(this.downProg.u("uCellPx"), cellPxX, cellPxY);
    gl.uniform1i(this.downProg.u("uTaps"), downTaps);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: horizontal separable Gaussian
    gl.useProgram(this.blurProg.p);
    gl.uniform1i(this.blurProg.u("uSource"), 0);
    gl.uniform1f(this.blurProg.u("uSigma"), sigmaX);
    gl.uniform1i(this.blurProg.u("uTaps"), tapsX);

    gl.bindFramebuffer(gl.FRAMEBUFFER, entry.across.framebuffer);
    gl.bindTexture(gl.TEXTURE_2D, entry.down.texture);
    gl.uniform2i(this.blurProg.u("uAxis"), 1, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 3: vertical separable Gaussian
    gl.bindFramebuffer(gl.FRAMEBUFFER, entry.blurred.framebuffer);
    gl.bindTexture(gl.TEXTURE_2D, entry.across.texture);
    gl.uniform1f(this.blurProg.u("uSigma"), sigmaY);
    gl.uniform1i(this.blurProg.u("uTaps"), tapsY);
    gl.uniform2i(this.blurProg.u("uAxis"), 0, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    entry.signature = sig;
    return { texture: entry.blurred.texture, cacheHit: false };
  }

  evict(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.deleteEntry(key, entry);
  }

  sweep(): void {
    for (const [key, entry] of this.entries) {
      if (this.frame - entry.usedAt > SWEEP_IDLE_FRAMES) {
        this.deleteEntry(key, entry);
      }
    }
  }

  dispose(): void {
    for (const [key, entry] of this.entries) this.deleteEntry(key, entry);
    this.gl.deleteProgram(this.downProg.p);
    this.gl.deleteProgram(this.blurProg.p);
  }

  private deleteEntry(key: string, entry: FrostEntry): void {
    deleteFboTarget(this.gl, entry.down);
    deleteFboTarget(this.gl, entry.across);
    deleteFboTarget(this.gl, entry.blurred);
    this.entries.delete(key);
  }
}

/**
 * Draws the Tier 2 GPU scene's display list (boxes, outer box-shadows, bitmaps) with instanced
 * quads into a mirror's backdrop texture. Scrolling never touches the instance buffer: each
 * frame uploads one small table of per-scroller offsets (`uScroll`) and every item shifts by
 * its scroller's entry on the GPU. Clips nest up to 8 deep (`uClips`), and they scroll too.
 *
 * Adapted from Glass-HQ/liquid-glass (MIT): `packages/liquid-glass/src/render/painter.ts` and
 * `render/shaders/items.vert.glsl` / `items.frag.glsl`. Differences: no glass-owned items (no
 * owner table or anchors), a CSS origin + per-axis scale instead of label space, and six
 * attributes per instance instead of eight.
 */

import { type DisplayList, INSTANCE_FLOATS, type Run } from "../../core/displayList.ts";
import { startProgram, type WebGLProgramHandle } from "../webgl.ts";
import type { GpuAtlas } from "./atlas.ts";
import { DataTexture, type GL, type Target } from "./gl.ts";

const ITEMS_VERTEX = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aRadii;
// box: fill; bitmap: uv rect in its atlas page (colors premultiplied)
layout(location = 2) in vec4 aPaint;
// box: border widths (top, right, bottom, left); shadow: sigma, spread, x, y; bitmap: 1 / page size
layout(location = 3) in vec4 aExtra;
// box: border color; shadow: color
layout(location = 4) in vec4 aInk;
// kind, clip index (-1 none), scroller index, opacity
layout(location = 5) in vec4 aMeta;

uniform highp sampler2D uScroll;
// target CSS px = item CSS px + uOrigin
uniform vec2 uOrigin;
// target device px per CSS px
uniform vec2 uScale;
// target size in device px
uniform vec2 uTarget;

out vec2 vPoint;
flat out vec4 vRect;
flat out vec4 vRadii;
flat out vec4 vPaint;
flat out vec4 vExtra;
flat out vec4 vInk;
flat out int vKind;
flat out int vClip;
flat out float vOpacity;
flat out float vPixel;

vec2 scrollerAt(int index) {
  return texelFetch(uScroll, ivec2(index % 1024, index / 1024), 0).xy;
}

void main() {
  int kind = int(aMeta.x + 0.5);
  vec4 rect = vec4(aRect.xy + scrollerAt(int(aMeta.z + 0.5)), aRect.zw);
  float pixel = 1.0 / min(uScale.x, uScale.y);

  float grow = 0.0;
  if (kind == 0) grow = pixel;
  if (kind == 2) grow = aExtra.y + 3.0 * aExtra.x + max(abs(aExtra.z), abs(aExtra.w)) + pixel;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 origin = rect.xy - grow;
  vec2 span = rect.zw + 2.0 * grow;
  vec2 point = origin + corner * span;

  vec2 low = (origin + uOrigin) * uScale;
  vec2 high = (origin + span + uOrigin) * uScale;
  bool outside = high.x <= 0.0 || high.y <= 0.0 || low.x >= uTarget.x || low.y >= uTarget.y || aMeta.w <= 0.0;
  vec2 target = (point + uOrigin) * uScale;
  // Targets are stored top row first, so CSS y grows with clip-space y.
  gl_Position = outside ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(target / uTarget * 2.0 - 1.0, 0.0, 1.0);

  vPoint = point;
  vRect = rect;
  vRadii = aRadii;
  vPaint = aPaint;
  vExtra = aExtra;
  vInk = aInk;
  vKind = kind;
  vClip = int(aMeta.y + (aMeta.y < 0.0 ? -0.5 : 0.5));
  vOpacity = aMeta.w;
  vPixel = pixel;
}
`;

const ITEMS_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPoint;
flat in vec4 vRect;
flat in vec4 vRadii;
flat in vec4 vPaint;
flat in vec4 vExtra;
flat in vec4 vInk;
flat in int vKind;
flat in int vClip;
flat in float vOpacity;
flat in float vPixel;

uniform highp sampler2D uScroll;
uniform highp sampler2D uClips;
uniform sampler2D uPage;

out vec4 outColor;

// Signed distance to a rounded box centred at the origin, radii clockwise from the top left
// (y grows downwards).
float roundedBox(vec2 p, vec2 halfSize, vec4 radii) {
  float radius = p.x < 0.0 ? (p.y < 0.0 ? radii.x : radii.w) : (p.y < 0.0 ? radii.y : radii.z);
  radius = min(radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

float cover(float d) {
  return clamp(0.5 - d / vPixel, 0.0, 1.0);
}

// Abramowitz-Stegun erf: the share of a Gaussian blob past a straight edge.
float gaussianEdge(float x) {
  float a = abs(x) * 0.70710678;
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  float e = 1.0 - 1.0 / (t * t * t * t);
  return 0.5 * (1.0 + sign(x) * e);
}

vec2 scrollOffset(int index) {
  return texelFetch(uScroll, ivec2(index % 1024, index / 1024), 0).xy;
}

float clipCoverage(vec2 p) {
  float amount = 1.0;
  int index = vClip;
  for (int depth = 0; depth < 8; depth += 1) {
    if (index < 0) break;
    ivec2 at = ivec2((index % 256) * 3, index / 256);
    vec4 rect = texelFetch(uClips, at, 0);
    vec4 radii = texelFetch(uClips, at + ivec2(1, 0), 0);
    vec4 link = texelFetch(uClips, at + ivec2(2, 0), 0);
    vec2 shift = scrollOffset(int(link.x + 0.5));
    amount *= cover(roundedBox(p - rect.xy - shift - rect.zw * 0.5, rect.zw * 0.5, radii));
    if (amount <= 0.0) return 0.0;
    index = int(link.y + (link.y < 0.0 ? -0.5 : 0.5));
  }
  return amount;
}

void main() {
  vec2 halfSize = vRect.zw * 0.5;
  vec2 p = vPoint - vRect.xy - halfSize;
  float outer = cover(roundedBox(p, halfSize, vRadii));
  vec4 color;
  if (vKind == 1) {
    vec2 along = clamp((vPoint - vRect.xy) / max(vRect.zw, vec2(1e-4)), 0.0, 1.0);
    // Stay half a texel inside the source rect so filtering never reads a neighbour.
    vec2 low = min(vPaint.xy, vPaint.zw) + vExtra.xy * 0.5;
    vec2 high = max(vPaint.xy, vPaint.zw) - vExtra.xy * 0.5;
    vec2 uv = clamp(mix(vPaint.xy, vPaint.zw, along), low, high);
    bool rounded = max(max(vRadii.x, vRadii.y), max(vRadii.z, vRadii.w)) > 0.0;
    color = texture(uPage, uv) * (rounded ? outer : 1.0);
  } else if (vKind == 2) {
    float spread = vExtra.y;
    vec4 radii = vec4(
      vRadii.x > 0.0 ? max(vRadii.x + spread, 0.0) : 0.0,
      vRadii.y > 0.0 ? max(vRadii.y + spread, 0.0) : 0.0,
      vRadii.z > 0.0 ? max(vRadii.z + spread, 0.0) : 0.0,
      vRadii.w > 0.0 ? max(vRadii.w + spread, 0.0) : 0.0);
    float d = roundedBox(p - vExtra.zw, max(halfSize + spread, vec2(0.0)), radii);
    float shade = vExtra.x > 0.0 ? 1.0 - gaussianEdge(d / vExtra.x) : cover(d);
    // An outer shadow only shows outside the border box it belongs to.
    color = vInk * shade * (1.0 - outer);
  } else {
    vec4 border = vExtra;
    vec4 fill = vPaint * outer;
    if (max(max(border.x, border.y), max(border.z, border.w)) > 0.0) {
      vec2 innerLow = vec2(border.w, border.x);
      vec2 innerSize = max(vRect.zw - vec2(border.y + border.w, border.x + border.z), vec2(0.0));
      vec4 innerRadii = max(vRadii - vec4(max(border.w, border.x), max(border.x, border.y), max(border.y, border.z), max(border.z, border.w)), vec4(0.0));
      float inner = innerSize.x > 0.0 && innerSize.y > 0.0
        ? cover(roundedBox(vPoint - vRect.xy - innerLow - innerSize * 0.5, innerSize * 0.5, innerRadii))
        : 0.0;
      vec4 ring = vInk * max(outer - inner, 0.0);
      color = ring + fill * (1.0 - ring.a);
    } else {
      color = fill;
    }
  }
  float clipped = vClip >= 0 ? clipCoverage(vPoint) : 1.0;
  outColor = color * (vOpacity * clipped);
}
`;

const ATTRIBUTES = INSTANCE_FLOATS / 4;
/** Texture units the painter binds; the lens and frost passes use 0 and 1. */
const UNIT_SCROLL = 4;
const UNIT_CLIPS = 5;
const UNIT_PAGE = 6;

export interface PaintView {
  /** Target CSS px = item CSS px + origin (minus the crop's viewport origin). */
  readonly originX: number;
  readonly originY: number;
  /** Target device px per CSS px, per axis. */
  readonly scaleX: number;
  readonly scaleY: number;
  /** Premultiplied color the target is cleared to first (the page's floor). */
  readonly clear: readonly [number, number, number, number];
}

/** One item program per context, shared by every stage's painter. */
const programs = new WeakMap<GL, { finish: () => WebGLProgramHandle }>();

function pendingItemProgram(gl: GL): { finish: () => WebGLProgramHandle } {
  let pending = programs.get(gl);
  if (!pending) {
    pending = startProgram(gl, ITEMS_VERTEX, ITEMS_FRAGMENT);
    programs.set(gl, pending);
  }
  return pending;
}

/** Start compiling the item program for this context without waiting for it. */
export function startItemProgram(gl: GL): void {
  pendingItemProgram(gl);
}

function itemProgram(gl: GL): WebGLProgramHandle {
  return pendingItemProgram(gl).finish();
}

export class ItemPainter {
  private readonly gl: GL;
  private readonly program: WebGLProgramHandle;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly scroll: DataTexture;
  private readonly clips: DataTexture;
  private readonly empty: WebGLTexture;
  private runs: readonly Run[] = [];
  private clipVersion = -1;
  private bufferBytes = 0;

  constructor(gl: GL) {
    this.gl = gl;
    this.program = itemProgram(gl);
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    const empty = gl.createTexture();
    if (!vao || !buffer || !empty) throw new Error("Could not allocate the GPU scene painter");
    this.vao = vao;
    this.buffer = buffer;
    this.empty = empty;
    this.scroll = new DataTexture(gl, 1024);
    this.clips = new DataTexture(gl, 768);
    gl.bindTexture(gl.TEXTURE_2D, empty);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let attribute = 0; attribute < ATTRIBUTES; attribute += 1) {
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribDivisor(attribute, 1);
    }
    gl.bindVertexArray(null);
    // Empty tables still need storage so texelFetch has something to read.
    this.scroll.upload(new Float32Array(4), 1);
    this.clips.upload(new Float32Array(12), 3);
  }

  /** Bring instance data and the clip table up to date with the display list. */
  sync(list: DisplayList, atlas: GpuAtlas): void {
    const gl = this.gl;
    const { data, runs, rebuilt } = list.instances(atlas);
    if (rebuilt) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      const payload = data.byteLength ? data : new Float32Array(INSTANCE_FLOATS);
      if (payload.byteLength <= this.bufferBytes) {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, payload);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, payload, gl.DYNAMIC_DRAW);
        this.bufferBytes = payload.byteLength;
      }
      this.runs = runs;
    }
    if (rebuilt || list.clipVersion !== this.clipVersion) {
      const clips = list.clipData();
      this.clips.upload(clips.data, Math.max(1, clips.count) * 3);
      this.clipVersion = list.clipVersion;
    }
  }

  /** This frame's scroll offsets (see `DisplayList.scrollOffsets`). */
  setScroll(offsets: Float32Array): void {
    this.scroll.upload(offsets, Math.max(1, offsets.length / 4));
  }

  get instanceCount(): number {
    let count = 0;
    for (const run of this.runs) count += run.count;
    return count;
  }

  /** Clear `target` to the floor and paint every item over it. */
  paint(target: Target, view: PaintView, atlas: GpuAtlas | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(view.clear[0], view.clear[1], view.clear[2], view.clear[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.runs.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const program = this.program;
      gl.useProgram(program.p);
      gl.uniform2f(program.u("uOrigin"), view.originX, view.originY);
      gl.uniform2f(program.u("uScale"), view.scaleX, view.scaleY);
      gl.uniform2f(program.u("uTarget"), target.width, target.height);
      this.bind(UNIT_SCROLL, this.scroll.texture, program.u("uScroll"));
      this.bind(UNIT_CLIPS, this.clips.texture, program.u("uClips"));
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      const stride = INSTANCE_FLOATS * 4;
      for (const run of this.runs) {
        this.bind(UNIT_PAGE, (run.page >= 0 ? atlas?.texture(run.page) : null) ?? this.empty, program.u("uPage"));
        // No base-instance in WebGL2, so each run points the attributes at its first instance.
        for (let attribute = 0; attribute < ATTRIBUTES; attribute += 1) {
          gl.vertexAttribPointer(attribute, 4, gl.FLOAT, false, stride, run.start * stride + attribute * 16);
        }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, run.count);
      }
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Draw one tiny box so WebKit translates the shaders now, not on the first visible frame
   * (AGENTS.md W8: the first draw of a program stalls ~50 ms).
   */
  warm(target: Target): void {
    const gl = this.gl;
    const data = new Float32Array(INSTANCE_FLOATS);
    data.set([0, 0, 1, 1], 0);
    data.set([0, 0, 0, 0.01], 8);
    data[23] = 1;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    this.bufferBytes = data.byteLength;
    this.runs = [{ start: 0, count: 1, page: -1 }];
    this.paint(target, { originX: 0, originY: 0, scaleX: 1, scaleY: 1, clear: [0, 0, 0, 0] }, null);
    this.runs = [];
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.buffer);
    gl.deleteTexture(this.empty);
    this.scroll.dispose();
    this.clips.dispose();
  }

  private bind(unit: number, texture: WebGLTexture, location: WebGLUniformLocation | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(location, unit);
  }
}

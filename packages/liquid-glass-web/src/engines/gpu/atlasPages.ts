/**
 * The GL side of the Tier 2 GPU scene's atlas: one WebGL2 texture per page the `AtlasPlanner`
 * holds, bitmap uploads into their placements, and compactions (page-to-page texel copies).
 * Placement itself is the planner's (`GpuAtlas` on the main thread); this class only executes,
 * so it can run wherever the renderer's context lives (the main thread or a render worker).
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/atlas.ts`
 * (pages, straight-alpha probe, GPU premultiply). Compaction copies texels page to page with
 * `blitFramebuffer` instead of re-uploading retained sources.
 *
 * Alpha: every page holds premultiplied color (the item painter blends ONE, 1 - SRC_ALPHA).
 * Sources are uploaded with UNPACK_PREMULTIPLY_ALPHA_WEBGL. Glass-HQ found WebKit uploading
 * some canvas sources with straight alpha regardless, which leaves a dark fringe around
 * anti-aliased text; the first upload probes for that (10% white reads back 26 premultiplied,
 * 255 straight) and, if so, premultiplies on the GPU as each bitmap is placed.
 */

import { createProgram, type WebGLProgramHandle } from "../webgl.ts";
import type { CompactionPlan, Placement } from "./atlasPlanner.ts";
import { type GL, setSampling } from "./gl.ts";

const PREMULTIPLY_VERTEX = /* glsl */ `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;
const PREMULTIPLY_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uImage;
uniform vec2 uOrigin;
out vec4 color;
void main() {
  vec4 c = texelFetch(uImage, ivec2(gl_FragCoord.xy - uOrigin), 0);
  color = vec4(c.rgb * c.a, c.a);
}`;

export type AtlasSource = HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | OffscreenCanvas | ImageBitmap;

/** A page's size, or null for an index the planner no longer uses. */
export type AtlasPageSize = { readonly width: number; readonly height: number } | null;

/** A 1 px 2D canvas for the straight-alpha probe: a DOM canvas on the main thread, else offscreen. */
function probeCanvas(): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    return canvas;
  }
  return typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : null;
}

export class AtlasPages {
  private readonly gl: GL;
  private textures: (WebGLTexture | null)[] = [];
  /** Compactions run so far (telemetry and the G3 gate read it). */
  compactions = 0;
  /** Whether this engine uploads canvas sources with straight alpha; probed on first upload. */
  private straightUploads: boolean | null = null;
  private premultiplier: {
    program: WebGLProgramHandle;
    scratch: WebGLTexture;
    framebuffer: WebGLFramebuffer;
  } | null = null;
  private readFramebuffer: WebGLFramebuffer | null = null;
  private drawFramebuffer: WebGLFramebuffer | null = null;

  constructor(gl: GL) {
    this.gl = gl;
  }

  texture(page: number): WebGLTexture | null {
    return this.textures[page] ?? null;
  }

  get straightAlpha(): boolean | null {
    return this.straightUploads;
  }

  /** Make textures for pages the planner added; delete those it dropped. */
  sync(pages: readonly AtlasPageSize[]): void {
    const gl = this.gl;
    const count = Math.max(this.textures.length, pages.length);
    for (let index = 0; index < count; index += 1) {
      const page = pages[index] ?? null;
      const texture = this.textures[index] ?? null;
      if (!page) {
        if (texture) gl.deleteTexture(texture);
        this.textures[index] = null;
        continue;
      }
      if (!texture) this.textures[index] = this.makePage(page.width, page.height);
    }
    this.textures.length = pages.length;
  }

  /** Copy every live bitmap to its spot in fresh pages, then swap the pages in. */
  execute(plan: CompactionPlan): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const fresh = plan.pages.map((page) => this.makePage(page.width, page.height));
    if (fresh.some((texture) => !texture)) {
      for (const texture of fresh) if (texture) gl.deleteTexture(texture);
      return false;
    }
    this.readFramebuffer ??= gl.createFramebuffer();
    this.drawFramebuffer ??= gl.createFramebuffer();
    const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFramebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.drawFramebuffer);
    let boundFrom = -1;
    let boundTo = -1;
    for (const move of plan.moves) {
      const from = this.textures[move.from.page];
      const to = fresh[move.to.page];
      if (!from || !to) continue;
      if (move.from.page !== boundFrom) {
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, from, 0);
        boundFrom = move.from.page;
      }
      if (move.to.page !== boundTo) {
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
        boundTo = move.to.page;
      }
      const { x: fx, y: fy, width, height } = move.from;
      const { x: tx, y: ty } = move.to;
      gl.blitFramebuffer(fx, fy, fx + width, fy + height, tx, ty, tx + width, ty + height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousDraw);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    for (const texture of this.textures) if (texture) gl.deleteTexture(texture);
    this.textures = fresh;
    this.compactions += 1;
    return true;
  }

  upload(place: Placement, source: AtlasSource): void {
    const gl = this.gl;
    const page = this.textures[place.page];
    if (!page) return;
    // WebGL2 ignores `UNPACK_PREMULTIPLY_ALPHA_WEBGL` for `ImageBitmap` (spec §6.10).
    // Worker uploads arrive as straight-alpha `ImageBitmap`s (`premultiplyAlpha: "none"`),
    // so always premultiply them on the GPU for deterministic fringe-free blending on all engines.
    const isBitmap = typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap;
    if (isBitmap || this.straight()) {
      this.premultiplied(page, place, source);
      return;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, page);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, place.x, place.y, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  dispose(): void {
    const gl = this.gl;
    for (const texture of this.textures) if (texture) gl.deleteTexture(texture);
    this.textures = [];
    if (this.premultiplier) {
      gl.deleteProgram(this.premultiplier.program.p);
      gl.deleteTexture(this.premultiplier.scratch);
      gl.deleteFramebuffer(this.premultiplier.framebuffer);
      this.premultiplier = null;
    }
    if (this.readFramebuffer) gl.deleteFramebuffer(this.readFramebuffer);
    if (this.drawFramebuffer) gl.deleteFramebuffer(this.drawFramebuffer);
    this.readFramebuffer = null;
    this.drawFramebuffer = null;
  }

  private makePage(width: number, height: number): WebGLTexture | null {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    setSampling(gl, gl.LINEAR);
    return texture;
  }

  /** Upload a 1 px canvas of 10% white and read it back: 26 is premultiplied, 255 straight. */
  private straight(): boolean {
    if (this.straightUploads !== null) return this.straightUploads;
    const gl = this.gl;
    let straight = false;
    const canvas = probeCanvas();
    const context = canvas?.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (canvas && context && texture && framebuffer) {
      context.fillStyle = "rgba(255, 255, 255, 0.1)";
      context.fillRect(0, 0, 1, 1);
      const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      setSampling(gl, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      straight = pixel[0] > 128;
      gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
    }
    if (texture) gl.deleteTexture(texture);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    this.straightUploads = straight;
    return straight;
  }

  /** Upload `source` straight to a scratch texture and draw it, premultiplied, into its place. */
  private premultiplied(target: WebGLTexture, place: Placement, source: AtlasSource): void {
    const gl = this.gl;
    if (!this.premultiplier) {
      const scratch = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (!scratch || !framebuffer) return;
      this.premultiplier = {
        program: createProgram(gl, PREMULTIPLY_VERTEX, PREMULTIPLY_FRAGMENT),
        scratch,
        framebuffer,
      };
    }
    const { program, scratch, framebuffer } = this.premultiplier;
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousArray = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    const blend = gl.isEnabled(gl.BLEND);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scratch);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    // No mipmaps: without this the texture is incomplete and reads as transparent.
    setSampling(gl, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(place.x, place.y, place.width, place.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(program.p);
    gl.bindVertexArray(null);
    gl.uniform1i(program.u("uImage"), 0);
    gl.uniform2f(program.u("uOrigin"), place.x, place.y);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.bindVertexArray(previousArray);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    if (blend) gl.enable(gl.BLEND);
  }
}

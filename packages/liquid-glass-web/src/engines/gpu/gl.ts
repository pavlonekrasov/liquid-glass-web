/**
 * Small WebGL2 helpers for the Tier 2 GPU scene. Every offscreen texture here is stored "y down":
 * row 0 is the top of what it holds, so CSS coordinates map to texel rows without flipping, the
 * same convention the lens renderer's backdrop uploads use (UNPACK_FLIP_Y false).
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/gl.ts`.
 */

export type GL = WebGL2RenderingContext;

export interface Target {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;
}

export function setSampling(gl: GL, filter: number): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** An RGBA8 texture with a framebuffer, linear filtering and clamped edges. */
export function createTarget(gl: GL, width: number, height: number): Target | null {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!texture || !framebuffer) {
    if (texture) gl.deleteTexture(texture);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  setSampling(gl, gl.LINEAR);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { texture, framebuffer, width, height };
}

export function deleteTarget(gl: GL, target: Target | null | undefined): void {
  if (!target) return;
  gl.deleteTexture(target.texture);
  gl.deleteFramebuffer(target.framebuffer);
}

/**
 * A float texture used as a table the shaders read with texelFetch: scroll offsets and clips.
 * Grown by reallocation in powers of two, so a list that keeps growing reallocates rarely.
 */
export class DataTexture {
  readonly texture: WebGLTexture;
  readonly width: number;
  height = 0;
  private readonly gl: GL;

  constructor(gl: GL, width: number) {
    const texture = gl.createTexture();
    if (!texture) throw new Error("Could not create a WebGL2 data texture");
    this.gl = gl;
    this.width = width;
    this.texture = texture;
  }

  /** Upload `data` (RGBA float texels, row-major at `width` texels per row). */
  upload(data: Float32Array, texels: number): void {
    const gl = this.gl;
    const rows = Math.max(1, Math.ceil(texels / this.width));
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (rows > this.height) {
      let height = Math.max(1, this.height);
      while (height < rows) height *= 2;
      this.height = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.width, height, 0, gl.RGBA, gl.FLOAT, null);
      setSampling(gl, gl.NEAREST);
    }
    // These flags would otherwise rescale the table by its fourth component.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const needed = rows * this.width * 4;
    let padded = data;
    if (data.length < needed) {
      padded = new Float32Array(needed);
      padded.set(data);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, rows, gl.RGBA, gl.FLOAT, padded, 0);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
  }
}

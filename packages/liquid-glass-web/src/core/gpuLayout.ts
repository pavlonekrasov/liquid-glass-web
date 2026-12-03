/**
 * Pure geometry and sizing helpers for the GPU scene/lens renderer:
 * - `frostCellCss`: cell size and tap count for the separable Gaussian frost pyramid.
 * - `packRects`: shelf-packing multiple dirty glass surfaces into one quantized GL canvas.
 * - `quantizeCanvasDim`: 128 px canvas step quantization for zero-resize motion frames.
 *
 * Packing & frost cell sizing adapted from Glass-HQ/liquid-glass (MIT)
 * `packages/liquid-glass/src/render/frost.ts` and `render/renderer.ts`.
 */

export const GPU_CANVAS_STEP = 128;
export const GPU_PACK_GUTTER = 2;

const MAX_FROST_CELL_CSS = 4;
const FROST_CELLS_PER_SIGMA = 2.5;
const MAX_FROST_BLUR_TAPS = 16;

export interface PackedSlot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Computes the downsampled cell size (CSS px) for a Gaussian frost of `sigmaCss`.
 * Keeps `cell = 1 px` for fine frost (`<= 2.5 px`) and scales up above `25.6 px`
 * so the separable Gaussian loop never exceeds 16 taps per side.
 */
export function frostCellCss(sigmaCss: number): number {
  const s = Math.max(0.1, sigmaCss);
  const base = Math.min(MAX_FROST_CELL_CSS, Math.max(1, s / FROST_CELLS_PER_SIGMA));
  return Math.max(base, (2.5 * s) / MAX_FROST_BLUR_TAPS);
}

/** Rounds a required pixel dimension up to the nearest `GPU_CANVAS_STEP` (128 px) ceiling. */
export function quantizeCanvasDim(px: number, maxDim: number): number {
  return Math.min(maxDim, Math.max(GPU_CANVAS_STEP, Math.ceil(px / GPU_CANVAS_STEP) * GPU_CANVAS_STEP));
}

/** Shelf-packs a list of pixel rects into a compact bounding width/height without overlap. */
export function packRects(
  sizes: readonly { readonly w: number; readonly h: number }[],
  maxDim: number,
): { readonly slots: PackedSlot[]; readonly width: number; readonly height: number } {
  if (sizes.length === 0) return { slots: [], width: 0, height: 0 };

  let totalArea = 0;
  let maxW = 0;
  for (const s of sizes) {
    totalArea += (s.w + GPU_PACK_GUTTER) * (s.h + GPU_PACK_GUTTER);
    if (s.w > maxW) maxW = s.w;
  }
  const targetWidth = Math.min(
    maxDim,
    Math.max(maxW, Math.ceil(Math.sqrt(totalArea * 1.25) / GPU_CANVAS_STEP) * GPU_CANVAS_STEP),
  );

  // Place tallest first for tighter shelves, then restore original indices.
  const order = sizes.map((s, index) => ({ ...s, index })).sort((a, b) => b.h - a.h || b.w - a.w);
  const slots = new Array<PackedSlot>(sizes.length);
  let cursorX = 0;
  let cursorY = 0;
  let shelfH = 0;
  let usedW = 0;

  for (const item of order) {
    if (cursorX > 0 && cursorX + item.w > targetWidth) {
      cursorY += shelfH + GPU_PACK_GUTTER;
      cursorX = 0;
      shelfH = 0;
    }
    slots[item.index] = { x: cursorX, y: cursorY, w: item.w, h: item.h };
    cursorX += item.w + GPU_PACK_GUTTER;
    if (cursorX > usedW) usedW = cursorX;
    if (item.h > shelfH) shelfH = item.h;
  }
  const usedH = cursorY + shelfH;
  return { slots, width: usedW, height: usedH };
}

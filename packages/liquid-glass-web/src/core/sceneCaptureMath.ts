/**
 * Pure helpers for the Tier 2 GPU scene capture (`engines/sceneCapture.ts`): reading computed
 * box shadows and corner radii, the floor color, and how large backgrounds are cut into atlas
 * bitmaps. No DOM, so they are unit-tested in Node.
 */

import { splitCssTopLevel } from "./backdrop.ts";
import { type ParsedCssColor, parseCssColor } from "./cssColor.ts";
import type { BoxShadow, Radii, Rect, Rgba } from "./displayList.ts";

const LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:px)?$/;

/** Outer shadows from a computed `box-shadow` value, first (topmost) first. Inset ones are skipped. */
export function parseBoxShadows(value: string): BoxShadow[] {
  if (!value || value === "none") return [];
  const out: BoxShadow[] = [];
  for (const part of splitCssTopLevel(value)) {
    const fn = part.match(/[a-z-]+\([^)]*\)/i);
    const rest = (fn ? part.replace(fn[0], " ") : part).trim().split(/\s+/).filter(Boolean);
    if (rest.includes("inset")) continue;
    const lengths: number[] = [];
    let named = "";
    for (const token of rest) {
      if (LENGTH.test(token)) lengths.push(Number.parseFloat(token));
      else named = token;
    }
    const color = parseCssColor(fn ? fn[0] : named || "currentcolor");
    if (!color || color.alpha <= 0 || lengths.length < 2) continue;
    out.push({
      x: lengths[0],
      y: lengths[1],
      blur: Math.max(0, lengths[2] ?? 0),
      spread: lengths[3] ?? 0,
      color: [color.r / 255, color.g / 255, color.b / 255, color.alpha],
    });
  }
  return out;
}

function radiusLength(token: string, base: number): number {
  if (token.endsWith("%")) return (Number.parseFloat(token) / 100) * base;
  return Number.parseFloat(token) || 0;
}

/**
 * Circular corner radii from computed `border-*-radius` values (top-left, top-right,
 * bottom-right, bottom-left) for a `width` x `height` box. Elliptical corners use their smaller
 * radius. Radii that overlap are scaled down together, as CSS does.
 */
export function cornerRadii(values: readonly string[], width: number, height: number): Radii {
  const r = values.map((value) => {
    const [h = "0", v = h] = value.trim().split(/\s+/);
    return Math.max(0, Math.min(radiusLength(h, width), radiusLength(v, height)));
  });
  const [tl, tr, br, bl] = r;
  // Smallest side / (adjacent radii) ratio, kept as a fraction so exact cases stay exact.
  let side = 1;
  let sum = 1;
  for (const [s, a, b] of [
    [width, tl, tr],
    [height, tr, br],
    [width, br, bl],
    [height, bl, tl],
  ]) {
    if (a + b > 0 && s * sum < side * (a + b)) {
      side = s;
      sum = a + b;
    }
  }
  if (side >= sum) return [tl, tr, br, bl];
  return [(tl * side) / sum, (tr * side) / sum, (br * side) / sum, (bl * side) / sum];
}

/**
 * The page's floor: `<html>`, `<body>` and the stage backgrounds painted over each other,
 * premultiplied, as the scene painter fills them before anything else.
 */
export function composeFloor(layers: readonly (ParsedCssColor | null)[]): Rgba {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (const c of layers) {
    if (!c || c.alpha <= 0.01) continue;
    const k = 1 - c.alpha;
    r = (c.r / 255) * c.alpha + r * k;
    g = (c.g / 255) * c.alpha + g * k;
    b = (c.b / 255) * c.alpha + b * k;
    a = c.alpha + a * k;
  }
  return [r, g, b, a];
}

/**
 * Chunks of `chunk` CSS px (element-local rects) that cover the part of an element's border box
 * inside `window`, so a page-sized background is rasterised at full resolution as several
 * bitmaps instead of one scaled-down one.
 */
export function backgroundChunks(box: Rect, window: Rect, chunk: number): Rect[] {
  const x0 = Math.max(box.x, window.x) - box.x;
  const y0 = Math.max(box.y, window.y) - box.y;
  const x1 = Math.min(box.x + box.width, window.x + window.width) - box.x;
  const y1 = Math.min(box.y + box.height, window.y + window.height) - box.y;
  if (!(x1 > x0 && y1 > y0)) return [];
  const out: Rect[] = [];
  for (let row = Math.floor(y0 / chunk); row * chunk < y1; row += 1) {
    for (let col = Math.floor(x0 / chunk); col * chunk < x1; col += 1) {
      const x = col * chunk;
      const y = row * chunk;
      out.push({ x, y, width: Math.min(chunk, box.width - x), height: Math.min(chunk, box.height - y) });
    }
  }
  return out;
}

/**
 * Where a repeating background tile lands in device pixels, snapped to whole pixels the way a
 * browser places background tiles. `m` is the canvas context's transform; `x`, `y`, `w`, `h` are
 * the tile's origin and size in CSS px. Snapping keeps a tile 1:1 with the device grid, so pattern
 * sampling never blends a hard gradient edge with transparency (the seams a lab checker drew where
 * two half squares meet). Returns null for a rotated or skewed context.
 */
export function snapTileToDevice(
  m: { readonly a: number; readonly b: number; readonly c: number; readonly d: number; readonly e: number; readonly f: number },
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number; width: number; height: number } | null {
  if (Math.abs(m.b) > 1e-9 || Math.abs(m.c) > 1e-9 || !(m.a > 0) || !(m.d > 0)) return null;
  return {
    x: Math.round(m.e + m.a * x),
    y: Math.round(m.f + m.d * y),
    width: Math.max(1, Math.round(w * m.a)),
    height: Math.max(1, Math.round(h * m.d)),
  };
}

/** A CSS px rect whose edges sit on whole device pixels, with its device px position and size. */
export interface DeviceRect extends Rect {
  readonly deviceX: number;
  readonly deviceY: number;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
}

/**
 * `rect` (CSS px) with each edge rounded to the nearest device pixel at `scale` device px per CSS
 * px, the way browsers snap a box before they paint its background. Rounding the edges, not the
 * size, keeps neighbours that share an edge flush. A scene bitmap drawn at the snapped rect maps
 * 1:1 onto the device grid, so a hard edge in it stays one sharp step instead of a blended row.
 * A rect under half a device pixel can snap to zero size, as it paints nothing in a browser.
 * Without a usable `scale` the rect comes back as it is.
 */
export function snapRectToDevice(rect: Rect, scale: number): DeviceRect {
  if (!(scale > 0) || !Number.isFinite(scale)) {
    return { ...rect, deviceX: rect.x, deviceY: rect.y, deviceWidth: rect.width, deviceHeight: rect.height };
  }
  const x0 = Math.round(rect.x * scale);
  const y0 = Math.round(rect.y * scale);
  const x1 = Math.max(x0, Math.round((rect.x + rect.width) * scale));
  const y1 = Math.max(y0, Math.round((rect.y + rect.height) * scale));
  return {
    x: x0 / scale,
    y: y0 / scale,
    width: x1 / scale - x0 / scale,
    height: y1 / scale - y0 / scale,
    deviceX: x0,
    deviceY: y0,
    deviceWidth: x1 - x0,
    deviceHeight: y1 - y0,
  };
}

/** Device px per CSS px for a `width` x `height` bitmap, at most `scale`, fitting `max` texels. */
export function bitmapScale(width: number, height: number, scale: number, max: number): number {
  return Math.min(scale, max / Math.max(1e-6, width), max / Math.max(1e-6, height));
}

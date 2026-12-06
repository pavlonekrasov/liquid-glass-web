/* Overlay sheets are cut into opaque pieces, painted so each piece's inner edge lands
   on a matching value. That keeps seams invisible at any DPR. Order: face, top and
   bottom bands, side bands (ending SEAM_MARGIN inside the corners), corners. */

import type { RgbColor } from "./color.ts";

export type Corner = "tl" | "tr" | "bl" | "br";
export type Side = "top" | "right" | "bottom" | "left";
export type Piece = Side | Corner;

export interface Tile {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Alpha field on a nine-slice grid: bytes 0..255 with AA coverage included. */
export interface AlphaSheet {
  readonly size: number;
  readonly slice: number;
  readonly radius: number;
  readonly dpr: number;
  readonly alpha: Uint8ClampedArray;
}

/** Straight sRGB color field on a nine-slice grid (r, g, b per pixel). */
export interface ColorSheet {
  readonly size: number;
  readonly slice: number;
  readonly radius: number;
  readonly dpr: number;
  readonly rgb: Uint8ClampedArray;
}

/** Paint order (after face): bands first, corners last. */
export const PIECE_ORDER: readonly Piece[] = [
  "top",
  "bottom",
  "left",
  "right",
  "tl",
  "tr",
  "bl",
  "br",
];

/** CSS px between a side band's inner edge and the corners' inner edge (>= 1 device px at DPR >= 1). */
export const SEAM_MARGIN = 1;

export interface OverlayPieces {
  readonly radius: number;
  readonly band: number;
  readonly face: RgbColor;
  readonly cut: number;
  readonly inset: number;
  readonly pad: number;
  readonly tiles: Record<Piece, Tile | null>;
}

type Pads = { top?: number; right?: number; bottom?: number; left?: number };

function reader(sheet: AlphaSheet | ColorSheet): (x: number, y: number) => RgbColor {
  if ("alpha" in sheet) {
    return (x, y) => {
      const v = sheet.alpha[y * sheet.size + x];
      return { r: v, g: v, b: v };
    };
  }
  return (x, y) => {
    const k = (y * sheet.size + x) * 3;
    return { r: sheet.rgb[k], g: sheet.rgb[k + 1], b: sheet.rgb[k + 2] };
  };
}

function copier(
  sheet: AlphaSheet | ColorSheet,
): (x: number, y: number, data: Uint8ClampedArray, k: number) => void {
  if ("alpha" in sheet) {
    return (x, y, data, k) => {
      const v = sheet.alpha[y * sheet.size + x];
      data[k] = v;
      data[k + 1] = v;
      data[k + 2] = v;
    };
  }
  return (x, y, data, k) => {
    const s = (y * sheet.size + x) * 3;
    data[k] = sheet.rgb[s];
    data[k + 1] = sheet.rgb[s + 1];
    data[k + 2] = sheet.rgb[s + 2];
  };
}

function opaqueTile(
  copy: ReturnType<typeof copier>,
  x0: number,
  y0: number,
  width: number,
  height: number,
  pads: Pads,
  clamp: boolean,
): Tile {
  const { top = 0, right = 0, bottom = 0, left = 0 } = pads;
  const w = left + width + right;
  const h = top + height + bottom;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const fi = i - left;
      const fj = j - top;
      const k = (j * w + i) * 4;
      if (clamp || (fi >= 0 && fi < width && fj >= 0 && fj < height)) {
        copy(
          x0 + Math.min(width - 1, Math.max(0, fi)),
          y0 + Math.min(height - 1, Math.max(0, fj)),
          data,
          k,
        );
      }
      data[k + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/**
 * Cut a nine-slice sheet into seam-free opaque SVG pieces.
 * `inset` is the CSS px between the border box and the field (usually host border width).
 */
export function overlayPieces(
  sheet: AlphaSheet | ColorSheet,
  margin = SEAM_MARGIN,
  inset = 0,
): OverlayPieces {
  const { size, slice: rp, radius } = sheet;
  const cssPerPx = radius / rp;
  const at = reader(sheet);
  const clamp = !("alpha" in sheet);
  const step = (a: RgbColor, b: RgbColor) =>
    Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));

  const nv = Math.max(0, Math.min(rp, Math.floor((radius - margin) / cssPerPx + 1e-9)));
  const face = at(rp, rp);
  let cut = 0;
  for (let i = nv; i < rp; i++) {
    cut = Math.max(cut, step(at(i, rp), face), step(at(size - 1 - i, rp), face));
  }

  const k = Math.ceil(inset / cssPerPx - 1e-9) + 1;
  const copy = copier(sheet);
  const tile = (x0: number, y0: number, w: number, h: number, pads: Pads) =>
    opaqueTile(copy, x0, y0, w, h, pads, clamp);

  return {
    radius,
    band: nv * cssPerPx,
    face,
    cut,
    inset,
    pad: k * cssPerPx,
    tiles: {
      top: tile(rp, 0, 1, rp, { top: k }),
      bottom: tile(rp, rp + 1, 1, rp, { bottom: k }),
      left: nv > 0 ? tile(0, rp, nv, 1, { left: k }) : null,
      right: nv > 0 ? tile(size - nv, rp, nv, 1, { right: k }) : null,
      tl: tile(0, 0, rp, rp, { top: k, left: k }),
      tr: tile(rp + 1, 0, rp, rp, { top: k, right: k }),
      bl: tile(0, rp + 1, rp, rp, { bottom: k, left: k }),
      br: tile(rp + 1, rp + 1, rp, rp, { bottom: k, right: k }),
    },
  };
}

const num = (n: number) => String(+n.toFixed(4));
const BEYOND = `x="-50%" y="-50%" width="200%" height="200%"`;

type Placed = Pick<OverlayPieces, "radius" | "band" | "inset" | "pad">;

function placement(piece: Piece, { radius, band, inset, pad }: Placed): string {
  const size = num(radius + pad);
  const side = num(band + pad);
  const out = num(inset - pad);
  const back = num(radius + inset);
  const backSide = num(band + inset);
  switch (piece) {
    case "top":
      return `x="-50%" y="${out}" width="200%" height="${size}"`;
    case "bottom":
      return `x="-50%" y="100%" width="200%" height="${size}" transform="translate(0 -${back})"`;
    case "left":
      return `x="${out}" y="-50%" width="${side}" height="200%"`;
    case "right":
      return `x="100%" y="-50%" width="${side}" height="200%" transform="translate(-${backSide} 0)"`;
    case "tl":
      return `x="${out}" y="${out}" width="${size}" height="${size}"`;
    case "tr":
      return `x="100%" y="${out}" width="${size}" height="${size}" transform="translate(-${back} 0)"`;
    case "bl":
      return `x="${out}" y="100%" width="${size}" height="${size}" transform="translate(0 -${back})"`;
    case "br":
      return `x="100%" y="100%" width="${size}" height="${size}" transform="translate(-${back} -${back})"`;
  }
}

/**
 * Generates seam-free SVG markup placing opaque PNG tiles in PIECE_ORDER.
 * When `asAlpha` is true, wraps the grey luminance field inside an SVG <mask>
 * so the image carries real alpha (never relies on CSS `mask-mode: luminance`,
 * which older WebKit ignores).
 */
export function fieldSvg(
  pieces: Placed & Pick<OverlayPieces, "face">,
  urls: Partial<Record<Piece, string>>,
  asAlpha = false,
): string {
  const { r, g, b } = pieces.face;
  const images = PIECE_ORDER.filter(
    (p) => urls[p] && (pieces.band > 0 || (p !== "left" && p !== "right")),
  )
    .map((p) => `<image preserveAspectRatio="none" ${placement(p, pieces)} href="${urls[p]}"/>`)
    .join("");
  const field = `<rect ${BEYOND} fill="rgb(${r},${g},${b})"/>${images}`;
  const body = asAlpha
    ? `<mask id="f" maskUnits="userSpaceOnUse" ${BEYOND}>${field}</mask><rect ${BEYOND} mask="url(#f)"/>`
    : field;
  return `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
}

/** Encodes SVG markup as a CSS url("...") data URI. */
export function fieldDataUrl(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Rasterizes a nine-slice AlphaSheet directly into a full-DPR RGBA alpha tile
 * (`rgb(255,255,255)` with real alpha). Used on WebKit, which downscales inline
 * SVG `<mask>` elements to coarse 1x buffers even on 2x/3x Retina displays.
 */
/**
 * Cache-key part for a direct-alpha mask box. `rasterizeAlphaSheetTile` bakes at the
 * exact CSS size, so the key must too.
 */
export function directAlphaBoxKey(box?: { readonly width: number; readonly height: number }): string {
  return box ? `${box.width}x${box.height}` : "9";
}

export function rasterizeAlphaSheetTile(
  sheet: AlphaSheet,
  widthCss: number,
  heightCss: number,
  insetCss = 0,
): Tile {
  const { size, slice: rp, radius, dpr, alpha } = sheet;
  const pw = Math.max(2, Math.round(widthCss * dpr));
  const ph = Math.max(2, Math.round(heightCss * dpr));
  const data = new Uint8ClampedArray(pw * ph * 4);
  const cssPerPx = radius / rp;
  const innerW = widthCss - insetCss * 2;
  const innerH = heightCss - insetCss * 2;
  if (!(innerW > 0 && innerH > 0)) return { width: pw, height: ph, data };

  const sampleCoord = (coordCss: number, extentCss: number): number => {
    const local = coordCss - insetCss;
    if (local < 0 || local > extentCss) return -1;
    if (local < radius) return Math.min(rp, local / cssPerPx);
    const fromEnd = extentCss - local;
    if (fromEnd < radius) return Math.max(rp, size - 1 - fromEnd / cssPerPx);
    return rp;
  };

  const bilerp = (fx: number, fy: number): number => {
    const x0 = Math.max(0, Math.min(size - 1, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(size - 1, Math.floor(fy)));
    const x1 = Math.min(size - 1, x0 + 1);
    const y1 = Math.min(size - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const a00 = alpha[y0 * size + x0];
    const a10 = alpha[y0 * size + x1];
    const a01 = alpha[y1 * size + x0];
    const a11 = alpha[y1 * size + x1];
    const top = a00 + (a10 - a00) * tx;
    const bot = a01 + (a11 - a01) * tx;
    return Math.round(top + (bot - top) * ty);
  };

  const sxTable = new Float32Array(pw);
  for (let px = 0; px < pw; px++) {
    sxTable[px] = sampleCoord(((px + 0.5) / pw) * widthCss, innerW);
  }

  for (let py = 0; py < ph; py++) {
    const fy = sampleCoord(((py + 0.5) / ph) * heightCss, innerH);
    if (fy < 0) continue;
    const rowOff = py * pw * 4;
    for (let px = 0; px < pw; px++) {
      const fx = sxTable[px];
      if (fx < 0) continue;
      const a = bilerp(fx, fy);
      if (a <= 0) continue;
      const k = rowOff + px * 4;
      data[k] = 255;
      data[k + 1] = 255;
      data[k + 2] = 255;
      data[k + 3] = a;
    }
  }

  return { width: pw, height: ph, data };
}

/**
 * Track mask that hides the content under the lifted loupe so the loupe's
 * refracted copy is the only one visible. Uses a real transparent hole inside
 * an SVG `<mask>` instead of CSS `mask-mode: luminance`.
 */
export function loupeCutoutMaskSvg(
  width: number,
  height: number,
  holeWidth: number,
  holeHeight: number,
): string {
  const x = num((width - holeWidth) / 2);
  const y = num((height - holeHeight) / 2);
  const rx = num(Math.min(holeWidth, holeHeight) / 2);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<mask id="c" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">` +
    `<rect width="100%" height="100%" fill="#fff"/>` +
    `<rect x="${x}" y="${y}" width="${num(holeWidth)}" height="${num(holeHeight)}" rx="${rx}" fill="#000"/>` +
    `</mask><rect width="100%" height="100%" fill="#fff" mask="url(#c)"/></svg>`
  );
}

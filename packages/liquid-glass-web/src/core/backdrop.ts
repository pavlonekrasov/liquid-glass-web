/**
 * Pure backdrop geometry & CSS background parser for cross-browser refraction
 * on Tier 2 (`svg-content`: Safari, every iOS browser, and Firefox).
 */

import { parseCssColor } from "./cssColor.ts";

/** Mark an `<img>`, `<video>`, or `<canvas>` with this to bend it behind standalone glass. */
export const BACKDROP_ATTRIBUTE = "data-lgw-backdrop";

/**
 * Area budget (CSS px^2) for per-surface backdrop mirroring so giant full-screen panels
 * don't allocate massive textures. Controls, tab bars, orbs, buttons, and floating cards fit well within this.
 */
export const MAX_BACKDROP_MIRROR_AREA = 120_000;

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PaddedBox extends Box {
  readonly pad: number;
}

export interface BackdropCrop {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

const KEYWORD_SHARE: Record<string, number> = {
  left: 0,
  top: 0,
  center: 0.5,
  right: 1,
  bottom: 1,
};

const HORIZONTAL = new Set(["left", "right"]);
const VERTICAL = new Set(["top", "bottom"]);

function lengthAgainst(token: string, free: number): number {
  const m = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)(px|%)$/i.exec(token);
  if (!m) return Number.NaN;
  const value = Number(m[1]);
  return m[2] === "%" ? (value / 100) * free : value;
}

/** Resolves computed `object-position` into pixel offsets `[x, y]` inside free space. */
export function parseObjectPosition(value: string, freeX: number, freeY: number): [number, number] {
  const fallback: [number, number] = [freeX / 2, freeY / 2];
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) return fallback;

  if (tokens.length === 4 || tokens.length === 3) {
    let x = Number.NaN;
    let y = Number.NaN;
    for (let i = 0; i < tokens.length; i++) {
      const edge = tokens[i];
      const next = tokens[i + 1];
      const offset = next !== undefined && !(next in KEYWORD_SHARE) ? next : undefined;
      if (offset !== undefined) i++;
      if (HORIZONTAL.has(edge)) {
        const off = offset === undefined ? 0 : lengthAgainst(offset, freeX);
        x = edge === "left" ? off : freeX - off;
      } else if (VERTICAL.has(edge)) {
        const off = offset === undefined ? 0 : lengthAgainst(offset, freeY);
        y = edge === "top" ? off : freeY - off;
      } else if (edge === "center") {
        if (Number.isNaN(x)) x = freeX / 2;
        else y = freeY / 2;
      } else {
        return fallback;
      }
    }
    if (Number.isNaN(x)) x = freeX / 2;
    if (Number.isNaN(y)) y = freeY / 2;
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : fallback;
  }

  let [first, second] = tokens;
  if (second === undefined) {
    if (VERTICAL.has(first)) {
      second = first;
      first = "center";
    } else {
      second = "center";
    }
  } else if (VERTICAL.has(first) || HORIZONTAL.has(second)) {
    if (first in KEYWORD_SHARE && second in KEYWORD_SHARE) [first, second] = [second, first];
  }

  const resolve = (token: string, free: number, axis: Set<string>) => {
    if (token === "center") return free / 2;
    if (axis.has(token)) return KEYWORD_SHARE[token] * free;
    return lengthAgainst(token, free);
  };
  const x = resolve(first, freeX, HORIZONTAL);
  const y = resolve(second, freeY, VERTICAL);
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : fallback;
}

/** Computes where CSS draws `mediaW`x`mediaH` inside `boxW`x`boxH` under `object-fit` + `object-position`. */
export function objectFitRect(
  fit: string,
  position: string,
  mediaW: number,
  mediaH: number,
  boxW: number,
  boxH: number,
): Box | null {
  if (!(mediaW > 0 && mediaH > 0 && boxW > 0 && boxH > 0)) return null;
  let width: number;
  let height: number;
  const contain = Math.min(boxW / mediaW, boxH / mediaH);
  switch (fit.trim().toLowerCase()) {
    case "contain":
      width = mediaW * contain;
      height = mediaH * contain;
      break;
    case "cover": {
      const s = Math.max(boxW / mediaW, boxH / mediaH);
      width = mediaW * s;
      height = mediaH * s;
      break;
    }
    case "none":
      width = mediaW;
      height = mediaH;
      break;
    case "scale-down": {
      const s = Math.min(1, contain);
      width = mediaW * s;
      height = mediaH * s;
      break;
    }
    default:
      return { x: 0, y: 0, width: boxW, height: boxH };
  }
  const [x, y] = parseObjectPosition(position, boxW - width, boxH - height);
  return { x, y, width, height };
}

/** True when `inner` lies completely within `outer` (with fractional-layout slack). */
export function containsBox(outer: Box, inner: Box, tolerance = 1): boolean {
  if (!(inner.width > 0 && inner.height > 0)) return false;
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

/** Maps the overlap of `glass` and `drawn` (in viewport px) onto `drawImage` source/dest rects. */
export function backdropCrop(
  glass: Box,
  drawn: Box,
  mediaW: number,
  mediaH: number,
  canvasW: number,
  canvasH: number,
): BackdropCrop | null {
  if (!(glass.width > 0 && glass.height > 0 && drawn.width > 0 && drawn.height > 0)) return null;
  if (!(mediaW > 0 && mediaH > 0 && canvasW > 0 && canvasH > 0)) return null;
  const left = Math.max(glass.x, drawn.x);
  const top = Math.max(glass.y, drawn.y);
  const right = Math.min(glass.x + glass.width, drawn.x + drawn.width);
  const bottom = Math.min(glass.y + glass.height, drawn.y + drawn.height);
  if (right - left <= 0 || bottom - top <= 0) return null;

  const toMediaX = mediaW / drawn.width;
  const toMediaY = mediaH / drawn.height;
  const toCanvasX = canvasW / glass.width;
  const toCanvasY = canvasH / glass.height;
  return {
    sx: (left - drawn.x) * toMediaX,
    sy: (top - drawn.y) * toMediaY,
    sw: (right - left) * toMediaX,
    sh: (bottom - top) * toMediaY,
    dx: (left - glass.x) * toCanvasX,
    dy: (top - glass.y) * toCanvasY,
    dw: (right - left) * toCanvasX,
    dh: (bottom - top) * toCanvasY,
  };
}

/** Expands a viewport box symmetrically by `pad` CSS px so edge rays sample real exterior pixels. */
export function paddedMirrorBox(glass: Box, pad: number): PaddedBox {
  const p = Math.max(0, Math.round(pad));
  return {
    x: glass.x - p,
    y: glass.y - p,
    width: glass.width + p * 2,
    height: glass.height + p * 2,
    pad: p,
  };
}

/** Whether a surface of `width` x `height` CSS px fits within the mirror area budget. */
export function canMirrorBackdrop(width: number, height: number): boolean {
  return width > 0 && height > 0 && width * height <= MAX_BACKDROP_MIRROR_AREA;
}

export interface AncestorStyle {
  readonly position: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly transform?: string;
  readonly filter?: string;
  readonly backdropFilter?: string;
  readonly perspective?: string;
  readonly contain?: string;
  readonly willChange?: string;
  readonly clipPath?: string;
}

const isSet = (v: string | undefined) => v !== undefined && v !== "" && v !== "none";

function holdsFixed(s: AncestorStyle): boolean {
  return (
    isSet(s.transform) ||
    isSet(s.filter) ||
    isSet(s.backdropFilter) ||
    isSet(s.perspective) ||
    /\b(?:paint|layout|strict|content)\b/.test(s.contain ?? "") ||
    /\b(?:transform|filter|perspective)\b/.test(s.willChange ?? "")
  );
}

/** Indices (nearest first) of ancestors that actually clip a backdrop with the given `position`. */
export function clippingAncestors(position: string, ancestors: readonly AncestorStyle[]): number[] {
  const out: number[] = [];
  let mode = position;
  ancestors.forEach((s, i) => {
    const contains =
      mode === "fixed"
        ? holdsFixed(s)
        : mode === "absolute"
          ? s.position !== "static" || holdsFixed(s)
          : true;
    const overflowClips = s.overflowX !== "visible" || s.overflowY !== "visible";
    if ((contains && overflowClips) || isSet(s.clipPath)) out.push(i);
    if (contains) mode = s.position;
  });
  return out;
}

/* ============================================================================
   Pure CSS Background Layer Parser (linear/radial gradients & url images)
   ============================================================================ */

export interface CssGradientStop {
  readonly color: string;
  readonly posValue: number | null;
  readonly posUnit: "px" | "%" | null;
}

export type ParsedBackgroundLayer =
  | {
      readonly kind: "linear-gradient";
      readonly repeating: boolean;
      readonly angleDeg: number;
      readonly stops: readonly CssGradientStop[];
      readonly sizeX: number | null;
      readonly sizeY: number | null;
      readonly sizeMode: "auto" | "cover" | "contain" | "explicit";
      readonly posX: string;
      readonly posY: string;
      readonly repeatX: boolean;
      readonly repeatY: boolean;
    }
  | {
      readonly kind: "radial-gradient";
      readonly repeating: boolean;
      readonly cx: string;
      readonly cy: string;
      readonly stops: readonly CssGradientStop[];
      readonly sizeX: number | null;
      readonly sizeY: number | null;
      readonly sizeMode: "auto" | "cover" | "contain" | "explicit";
      readonly posX: string;
      readonly posY: string;
      readonly repeatX: boolean;
      readonly repeatY: boolean;
    }
  | {
      readonly kind: "url";
      readonly url: string;
      readonly sizeX: number | null;
      readonly sizeY: number | null;
      readonly sizeMode: "auto" | "cover" | "contain" | "explicit";
      readonly posX: string;
      readonly posY: string;
      readonly repeatX: boolean;
      readonly repeatY: boolean;
    };

/** Splits a comma-separated CSS value at top-level parentheses and quotes. */
export function splitCssTopLevel(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote && input[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const part = input.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function parseAngleDeg(token: string): number | null {
  const t = token.trim().toLowerCase();
  const deg = /^(-?\d*\.?\d+)deg$/.exec(t);
  if (deg) return Number(deg[1]);
  const rad = /^(-?\d*\.?\d+)rad$/.exec(t);
  if (rad) return (Number(rad[1]) * 180) / Math.PI;
  const turn = /^(-?\d*\.?\d+)turn$/.exec(t);
  if (turn) return Number(turn[1]) * 360;
  if (t.startsWith("to ")) {
    const dirs = new Set(t.slice(3).trim().split(/\s+/));
    if (dirs.size === 1) {
      if (dirs.has("top")) return 0;
      if (dirs.has("right")) return 90;
      if (dirs.has("bottom")) return 180;
      if (dirs.has("left")) return 270;
    }
    if (dirs.has("top") && dirs.has("right")) return 45;
    if (dirs.has("bottom") && dirs.has("right")) return 135;
    if (dirs.has("bottom") && dirs.has("left")) return 225;
    if (dirs.has("top") && dirs.has("left")) return 315;
  }
  return null;
}

function parseGradientStops(rawStops: readonly string[]): CssGradientStop[] {
  const stops: CssGradientStop[] = [];
  for (const raw of rawStops) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Match color token (possibly function like rgba(...) / oklch(...)) + optional trailing 1-2 positions
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (/\s/.test(ch) && depth === 0) {
        const tok = trimmed.slice(start, i).trim();
        if (tok) parts.push(tok);
        start = i + 1;
      }
    }
    const tail = trimmed.slice(start).trim();
    if (tail) parts.push(tail);
    if (parts.length === 0) continue;

    const colorRaw = parts[0];
    const parsed = parseCssColor(colorRaw);
    // CSS Color 3 comma-separated rgba() requires integer 0..255 channels (iOS 16 Safari
    // throws SyntaxError in CanvasGradient.addColorStop on floats like rgba(18.98, ...)).
    const color = parsed
      ? `rgba(${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}, ${+parsed.alpha.toFixed(4)})`
      : colorRaw === "transparent"
        ? "rgba(0, 0, 0, 0)"
        : colorRaw;

    const posTokens = parts.slice(1);
    if (posTokens.length === 0) {
      stops.push({ color, posValue: null, posUnit: null });
    } else {
      for (const pt of posTokens) {
        const m = /^(-?\d*\.?\d+)(px|%)?$/i.exec(pt);
        if (m && (m[2] || Number(m[1]) === 0)) {
          stops.push({
            color,
            posValue: Number(m[1]),
            posUnit: (m[2]?.toLowerCase() as "px" | "%") || "px",
          });
        }
      }
    }
  }
  return stops;
}

function parseSizeEntry(raw: string): {
  sizeX: number | null;
  sizeY: number | null;
  sizeMode: "auto" | "cover" | "contain" | "explicit";
} {
  const t = raw.trim().toLowerCase();
  if (!t || t === "auto" || t === "auto auto") {
    return { sizeX: null, sizeY: null, sizeMode: "auto" };
  }
  if (t === "cover" || t === "contain") {
    return { sizeX: null, sizeY: null, sizeMode: t };
  }
  const tokens = t.split(/\s+/);
  const parsePx = (tok: string | undefined) => {
    if (!tok || tok === "auto") return null;
    const m = /^(\d*\.?\d+)px$/.exec(tok);
    return m ? Number(m[1]) : null;
  };
  const sx = parsePx(tokens[0]);
  const sy = tokens.length > 1 ? parsePx(tokens[1]) : sx;
  return {
    sizeX: sx,
    sizeY: sy,
    sizeMode: sx !== null || sy !== null ? "explicit" : "auto",
  };
}

function parsePositionEntry(raw: string): [string, string] {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return ["0%", "0%"];
  if (tokens.length === 1) return [tokens[0], "50%"];
  return [tokens[0], tokens[1]];
}

function parseRepeatEntry(raw: string): [boolean, boolean] {
  const t = raw.trim().toLowerCase();
  if (t === "no-repeat" || t === "no-repeat no-repeat") return [false, false];
  if (t === "repeat-x") return [true, false];
  if (t === "repeat-y") return [false, true];
  const parts = t.split(/\s+/);
  if (parts.length === 2) {
    return [parts[0] !== "no-repeat", parts[1] !== "no-repeat"];
  }
  return [true, true];
}

/**
 * Parses computed CSS `background-image`, `background-size`, `background-position`, and
 * `background-repeat` into paintable layers (topmost CSS layer first, matching CSS order).
 */
export function parseCssBackgroundLayers(
  bgImage: string,
  bgSize = "auto",
  bgPosition = "0% 0%",
  bgRepeat = "repeat",
): ParsedBackgroundLayer[] {
  if (!bgImage || bgImage === "none") return [];
  const images = splitCssTopLevel(bgImage);
  const sizes = splitCssTopLevel(bgSize);
  const positions = splitCssTopLevel(bgPosition);
  const repeats = splitCssTopLevel(bgRepeat);

  const layers: ParsedBackgroundLayer[] = [];
  for (let i = 0; i < images.length; i++) {
    const expr = images[i].trim();
    if (!expr || expr === "none") continue;
    const size = parseSizeEntry(sizes[i % Math.max(1, sizes.length)] ?? "auto");
    const [posX, posY] = parsePositionEntry(positions[i % Math.max(1, positions.length)] ?? "0% 0%");
    const [repeatX, repeatY] = parseRepeatEntry(repeats[i % Math.max(1, repeats.length)] ?? "repeat");

    const linMatch = /^(repeating-)?linear-gradient\(([\s\S]+)\)$/i.exec(expr);
    if (linMatch) {
      const repeating = Boolean(linMatch[1]);
      const args = splitCssTopLevel(linMatch[2]);
      let angleDeg = 180;
      let stopStart = 0;
      if (args.length > 0) {
        const parsedAngle = parseAngleDeg(args[0]);
        if (parsedAngle !== null) {
          angleDeg = parsedAngle;
          stopStart = 1;
        }
      }
      const stops = parseGradientStops(args.slice(stopStart));
      if (stops.length >= 2) {
        layers.push({
          kind: "linear-gradient",
          repeating,
          angleDeg,
          stops,
          ...size,
          posX,
          posY,
          repeatX,
          repeatY,
        });
      }
      continue;
    }

    const radMatch = /^(repeating-)?radial-gradient\(([\s\S]+)\)$/i.exec(expr);
    if (radMatch) {
      const repeating = Boolean(radMatch[1]);
      const args = splitCssTopLevel(radMatch[2]);
      let cx = "50%";
      let cy = "50%";
      let stopStart = 0;
      if (args.length > 0 && (/\bat\b/i.test(args[0]) || /^(circle|ellipse|closest-|farthest-)/i.test(args[0]))) {
        const atMatch = /\bat\s+([^\s]+)(?:\s+([^\s]+))?/i.exec(args[0]);
        if (atMatch) {
          cx = atMatch[1];
          cy = atMatch[2] ?? "50%";
        }
        stopStart = 1;
      }
      const stops = parseGradientStops(args.slice(stopStart));
      if (stops.length >= 2) {
        layers.push({
          kind: "radial-gradient",
          repeating,
          cx,
          cy,
          stops,
          ...size,
          posX,
          posY,
          repeatX,
          repeatY,
        });
      }
      continue;
    }

    const urlMatch = /^url\(["']?([^"')]+)["']?\)$/i.exec(expr);
    if (urlMatch) {
      layers.push({
        kind: "url",
        url: urlMatch[1],
        ...size,
        posX,
        posY,
        repeatX,
        repeatY,
      });
    }
  }
  return layers;
}

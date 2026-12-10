/* ===========================================================================
   Untainted Scene & Backdrop Painter for Tier 2 (Safari, iOS, Firefox).

   Captures whatever is actually behind a glass control into a padded 2D
   backing canvas:
   1. Explicit `data-lgw-backdrop` media (`<img>`, `<video>`, `<canvas>`),
      respecting `object-fit`, `object-position`, CSS transforms, and clipping
      ancestors (even outside `<GlassStage>`).
   2. Automatic `.lgw-scene` DOM + CSS + SVG + media + text capture inside
      `<GlassStage>`: solid fills, multi-layer CSS linear/repeating/radial
      gradients & tiled grids, `<img>`/`<video>`/`<canvas>` with opacity &
      `mix-blend-mode`, inline `<svg>`, rounded borders, and text runs.
   3. Stacking-aware: checks `document.elementsFromPoint` at the glass center
      so any opaque overlay positioned above `.lgw-scene` and below the glass
      (for instance a modal backdrop or test sheet) paints accurately on top.
   =========================================================================== */

import {
  BACKDROP_ATTRIBUTE,
  backdropCrop,
  clippingAncestors,
  containsBox,
  objectFitRect,
  parseCssBackgroundLayers,
  type Box,
  type CssGradientStop,
  type ParsedBackgroundLayer,
} from "../core/backdrop.ts";
import { parseCssColor } from "../core/cssColor.ts";
import { snapTileToDevice } from "../core/sceneCaptureMath.ts";

export type MirrorSource = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;

export interface ScenePaintResult {
  readonly painted: boolean;
  readonly sourceKind: "img" | "video" | "canvas" | "scene" | null;
  readonly isLive: boolean;
  readonly hasPendingAsync: boolean;
  readonly sourceKey: string;
}

const cssUrlImageCache = new Map<string, { img: HTMLImageElement; ready: boolean; failed: boolean }>();
const pendingImgListeners = new WeakSet<HTMLImageElement>();
const inlineSvgCache = new WeakMap<
  SVGSVGElement,
  { key: string; img: HTMLImageElement; ready: boolean; failed: boolean }
>();

/** Formats a parsed CSS color as CSS Color 3 integer `rgba(r, g, b, a)` safe on iOS 16+ Canvas 2D. */
function toCanvasRgba(c: { readonly r: number; readonly g: number; readonly b: number; readonly alpha: number }): string {
  const r = Math.max(0, Math.min(255, Math.round(c.r)));
  const g = Math.max(0, Math.min(255, Math.round(c.g)));
  const b = Math.max(0, Math.min(255, Math.round(c.b)));
  const a = Math.max(0, Math.min(1, +c.alpha.toFixed(4)));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

const px = (v: string) => Number.parseFloat(v) || 0;
const toBox = (r: DOMRect): Box => ({ x: r.left, y: r.top, width: r.width, height: r.height });

function boxesIntersect(a: Box, b: Box): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function isMirrorSource(el: Element): el is MirrorSource {
  return (
    el instanceof HTMLImageElement ||
    el instanceof HTMLVideoElement ||
    el instanceof HTMLCanvasElement
  );
}

export function mediaSize(source: MirrorSource): [number, number] {
  if (source instanceof HTMLImageElement) {
    return source.complete ? [source.naturalWidth, source.naturalHeight] : [0, 0];
  }
  if (source instanceof HTMLVideoElement) {
    return source.readyState >= 2 ? [source.videoWidth, source.videoHeight] : [0, 0];
  }
  return [source.width, source.height];
}

export function isMediaLive(source: MirrorSource): boolean {
  return (
    source instanceof HTMLCanvasElement ||
    (source instanceof HTMLVideoElement && !source.paused && !source.ended)
  );
}

function readClipRect(el: Element, cs: CSSStyleDeclaration): Box {
  const r = el.getBoundingClientRect();
  let left = r.left;
  let top = r.top;
  let right = r.right;
  let bottom = r.bottom;
  const chain: Element[] = [];
  const styles: CSSStyleDeclaration[] = [];
  for (
    let n = el.parentElement;
    n && n !== document.body && n !== document.documentElement;
    n = n.parentElement
  ) {
    chain.push(n);
    styles.push(getComputedStyle(n));
  }
  const clipIndices = clippingAncestors(cs.position, styles);
  for (const idx of clipIndices) {
    const c = chain[idx].getBoundingClientRect();
    left = Math.max(left, c.left);
    top = Math.max(top, c.top);
    right = Math.min(right, c.right);
    bottom = Math.min(bottom, c.bottom);
  }
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export function drawnMediaBox(
  source: MirrorSource,
  cs: CSSStyleDeclaration,
  mw: number,
  mh: number,
): Box | null {
  const r = source.getBoundingClientRect();
  const lw = source.offsetWidth || r.width;
  const lh = source.offsetHeight || r.height;
  if (!(lw > 0 && lh > 0)) return null;
  const kx = r.width / lw;
  const ky = r.height / lh;
  const bl = px(cs.borderLeftWidth);
  const bt = px(cs.borderTopWidth);
  const br = px(cs.borderRightWidth);
  const bb = px(cs.borderBottomWidth);
  const pl = px(cs.paddingLeft);
  const pt = px(cs.paddingTop);
  const pr = px(cs.paddingRight);
  const pb = px(cs.paddingBottom);
  const cw = lw - bl - br - pl - pr;
  const ch = lh - bt - bb - pt - pb;
  const fitted = objectFitRect(cs.objectFit || "fill", cs.objectPosition || "50% 50%", mw, mh, cw, ch);
  if (!fitted) return null;
  return {
    x: r.left + (bl + pl + fitted.x) * kx,
    y: r.top + (bt + pt + fitted.y) * ky,
    width: fitted.width * kx,
    height: fitted.height * ky,
  };
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const cr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (cr <= 0.25) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.arcTo(x + w, y, x + w, y + cr, cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.arcTo(x + w, y + h, x + w - cr, y + h, cr);
  ctx.lineTo(x + cr, y + h);
  ctx.arcTo(x, y + h, x, y + h - cr, cr);
  ctx.lineTo(x, y + cr);
  ctx.arcTo(x, y, x + cr, y, cr);
  ctx.closePath();
}

function resolvePosOffset(token: string, free: number): number {
  const t = token.trim().toLowerCase();
  if (t === "left" || t === "top") return 0;
  if (t === "center") return free / 2;
  if (t === "right" || t === "bottom") return free;
  const m = /^(-?\d*\.?\d+)(px|%)$/.exec(t);
  if (!m) return 0;
  return m[2] === "%" ? (Number(m[1]) / 100) * free : Number(m[1]);
}

function resolveLinearStops(
  stops: readonly CssGradientStop[],
  axisLen: number,
  repeating: boolean,
): { offset: number; color: string }[] {
  if (stops.length === 0 || axisLen <= 0) return [];
  const raw: { posPx: number | null; color: string }[] = stops.map((s) => ({
    color: s.color,
    posPx:
      s.posValue === null
        ? null
        : s.posUnit === "%"
          ? (s.posValue / 100) * axisLen
          : s.posValue,
  }));
  if (raw[0].posPx === null) raw[0].posPx = 0;
  if (raw[raw.length - 1].posPx === null) raw[raw.length - 1].posPx = axisLen;

  // Fill any intermediate null stops linearly
  let i = 0;
  while (i < raw.length) {
    if (raw[i].posPx === null) {
      let j = i + 1;
      while (j < raw.length && raw[j].posPx === null) j++;
      const startPx = raw[i - 1].posPx ?? 0;
      const endPx = raw[j]?.posPx ?? axisLen;
      const span = j - (i - 1);
      for (let k = i; k < j; k++) {
        raw[k].posPx = startPx + ((endPx - startPx) * (k - (i - 1))) / span;
      }
      i = j;
    } else {
      i++;
    }
  }

  const base = raw.map((s) => ({ posPx: s.posPx ?? 0, color: s.color }));
  if (!repeating) {
    return base.map((s) => ({
      offset: Math.max(0, Math.min(1, s.posPx / axisLen)),
      color: s.color,
    }));
  }

  const first = base[0].posPx;
  const last = base[base.length - 1].posPx;
  const period = last - first;
  if (!(period > 0.5)) {
    return base.map((s) => ({ offset: Math.max(0, Math.min(1, s.posPx / axisLen)), color: s.color }));
  }

  const out: { offset: number; color: string }[] = [];
  const startCycle = Math.floor(-first / period) - 1;
  const endCycle = Math.ceil((axisLen - first) / period) + 1;
  for (let c = startCycle; c <= endCycle; c++) {
    const shift = c * period;
    for (const s of base) {
      const t = (s.posPx + shift) / axisLen;
      if (t >= -0.02 && t <= 1.02) {
        out.push({ offset: Math.max(0, Math.min(1, t)), color: s.color });
      }
    }
  }
  return out;
}

let tileScratchCanvas: HTMLCanvasElement | null = null;
let tileScratchCtx: CanvasRenderingContext2D | null = null;

function paintLinearGradientOnCtx(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleDeg: number,
  stops: readonly CssGradientStop[],
  repeating: boolean,
) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const halfLen = (Math.abs(w * dx) + Math.abs(h * dy)) * 0.5;
  if (!(halfLen > 0.01)) return;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const grad = ctx.createLinearGradient(
    cx - dx * halfLen,
    cy - dy * halfLen,
    cx + dx * halfLen,
    cy + dy * halfLen,
  );
  const resolved = resolveLinearStops(stops, halfLen * 2, repeating);
  for (const s of resolved) {
    try {
      grad.addColorStop(s.offset, s.color);
    } catch {
      // Ignore unsupported CSS color tokens rather than aborting the mirror frame
    }
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
}

function paintRadialGradientOnCtx(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cxTok: string,
  cyTok: string,
  stops: readonly CssGradientStop[],
  repeating: boolean,
) {
  const cx = x + resolvePosOffset(cxTok, w);
  const cy = y + resolvePosOffset(cyTok, h);
  const r = Math.hypot(Math.max(cx - x, x + w - cx), Math.max(cy - y, y + h - cy));
  if (!(r > 0.01)) return;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  const resolved = resolveLinearStops(stops, r, repeating);
  for (const s of resolved) {
    try {
      grad.addColorStop(s.offset, s.color);
    } catch {
      // Ignore unsupported CSS color tokens rather than aborting the mirror frame
    }
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
}

export function paintBackgroundLayer(
  ctx: CanvasRenderingContext2D,
  layer: ParsedBackgroundLayer,
  elX: number,
  elY: number,
  elW: number,
  elH: number,
  dpr: number,
  onAsyncLoad: () => void,
): boolean {
  if (layer.kind === "url") {
    let entry = cssUrlImageCache.get(layer.url);
    if (!entry) {
      const img = new Image();
      entry = { img, ready: false, failed: false };
      cssUrlImageCache.set(layer.url, entry);
      img.onload = () => {
        if (entry) entry.ready = true;
        onAsyncLoad();
      };
      img.onerror = () => {
        if (entry) entry.failed = true;
      };
      img.src = layer.url;
    }
    if (!entry.ready || entry.failed || !(entry.img.naturalWidth > 0)) {
      return !entry.failed;
    }
    const fit = layer.sizeMode === "cover" || layer.sizeMode === "contain" ? layer.sizeMode : "fill";
    const fitted = objectFitRect(
      fit,
      `${layer.posX} ${layer.posY}`,
      entry.img.naturalWidth,
      entry.img.naturalHeight,
      elW,
      elH,
    );
    if (fitted) {
      ctx.drawImage(entry.img, elX + fitted.x, elY + fitted.y, fitted.width, fitted.height);
    }
    return false;
  }

  const tileW = layer.sizeX ?? elW;
  const tileH = layer.sizeY ?? elH;
  const tiled =
    layer.sizeMode === "explicit" &&
    tileW > 0 &&
    tileH > 0 &&
    tileW <= 512 &&
    tileH <= 512 &&
    (layer.repeatX || layer.repeatY);

  if (tiled) {
    tileScratchCanvas ??= document.createElement("canvas");
    tileScratchCtx ??= tileScratchCanvas.getContext("2d");
    const tCtx = tileScratchCtx;
    if (!tCtx) return false;
    const offX = resolvePosOffset(layer.posX, elW - tileW);
    const offY = resolvePosOffset(layer.posY, elH - tileH);
    // Snap the tile to whole device pixels, as browsers do, so hard gradient stops stay seamless.
    const m = typeof ctx.getTransform === "function" ? ctx.getTransform() : null;
    const snap = m ? snapTileToDevice(m, elX + offX, elY + offY, tileW, tileH) : null;
    const pw = snap ? snap.width : Math.max(1, Math.round(tileW * dpr));
    const ph = snap ? snap.height : Math.max(1, Math.round(tileH * dpr));
    tileScratchCanvas.width = pw;
    tileScratchCanvas.height = ph;
    tCtx.setTransform(pw / tileW, 0, 0, ph / tileH, 0, 0);
    tCtx.clearRect(0, 0, tileW, tileH);

    if (layer.kind === "linear-gradient") {
      paintLinearGradientOnCtx(tCtx, 0, 0, tileW, tileH, layer.angleDeg, layer.stops, layer.repeating);
    } else {
      paintRadialGradientOnCtx(tCtx, 0, 0, tileW, tileH, layer.cx, layer.cy, layer.stops, layer.repeating);
    }

    const repeatStr =
      layer.repeatX && layer.repeatY
        ? "repeat"
        : layer.repeatX
          ? "repeat-x"
          : layer.repeatY
            ? "repeat-y"
            : "no-repeat";
    const pat = ctx.createPattern(tileScratchCanvas, repeatStr);
    if (pat && snap && m) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(elX, elY, elW, elH);
      ctx.clip();
      ctx.setTransform(1, 0, 0, 1, snap.x, snap.y);
      ctx.fillStyle = pat;
      ctx.fillRect(
        Math.floor(m.e + m.a * elX - snap.x) - 1,
        Math.floor(m.f + m.d * elY - snap.y) - 1,
        Math.ceil(elW * m.a) + 2,
        Math.ceil(elH * m.d) + 2,
      );
      ctx.restore();
    } else if (pat) {
      const sx = pw / tileW;
      const sy = ph / tileH;
      ctx.save();
      ctx.beginPath();
      ctx.rect(elX, elY, elW, elH);
      ctx.clip();
      ctx.translate(elX + offX, elY + offY);
      ctx.scale(tileW / pw, tileH / ph);
      ctx.fillStyle = pat;
      ctx.fillRect(-offX * sx, -offY * sy, elW * sx, elH * sy);
      ctx.restore();
    }
    return false;
  }

  if (layer.kind === "linear-gradient") {
    paintLinearGradientOnCtx(ctx, elX, elY, elW, elH, layer.angleDeg, layer.stops, layer.repeating);
  } else {
    paintRadialGradientOnCtx(ctx, elX, elY, elW, elH, layer.cx, layer.cy, layer.stops, layer.repeating);
  }
  return false;
}

export function getInlineSvgImage(
  svg: SVGSVGElement,
  onAsyncLoad: () => void,
): { img: HTMLImageElement; ready: boolean; pending: boolean } {
  const rect = svg.getBoundingClientRect();
  const key = `${Math.round(rect.width)}x${Math.round(rect.height)}|${svg.getAttribute("viewBox") ?? ""}|${svg.childElementCount}`;
  let entry = inlineSvgCache.get(svg);
  if (!entry || entry.key !== key) {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (!clone.getAttribute("width") && rect.width > 0) {
      clone.setAttribute("width", String(Math.round(rect.width)));
    }
    if (!clone.getAttribute("height") && rect.height > 0) {
      clone.setAttribute("height", String(Math.round(rect.height)));
    }
    const xml = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    entry = { key, img, ready: false, failed: false };
    inlineSvgCache.set(svg, entry);
    const current = entry;
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(
          () => {
            current.ready = true;
            onAsyncLoad();
          },
          () => {
            current.ready = true;
            onAsyncLoad();
          },
        );
      } else {
        current.ready = true;
        onAsyncLoad();
      }
    };
    img.onerror = () => {
      current.failed = true;
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  }
  return { img: entry.img, ready: entry.ready && !entry.failed, pending: !entry.ready && !entry.failed };
}

function mapBlendMode(mode: string): GlobalCompositeOperation {
  switch (mode) {
    case "multiply":
    case "screen":
    case "overlay":
    case "darken":
    case "lighten":
    case "color-dodge":
    case "color-burn":
    case "hard-light":
    case "soft-light":
    case "difference":
    case "exclusion":
      return mode;
    default:
      return "source-over";
  }
}

export function paintTextNodes(
  ctx: CanvasRenderingContext2D,
  el: Element,
  cs: CSSStyleDeclaration,
  crop: Box,
) {
  const runs = measureTextNodes(el, cs, crop);
  if (runs) drawTextRuns(ctx, runs);
}

/** Where `paintTextNodes` puts each piece of text, read from layout now (crop-relative CSS px). */
export interface TextRuns {
  readonly fill: string;
  readonly font: string;
  readonly letterSpacing: string;
  readonly runs: readonly (readonly [text: string, x: number, y: number])[];
}

/**
 * The layout half of `paintTextNodes`: the element's direct text nodes, line by line (or word by
 * word when they wrap), as they sit now. The GPU scene measures at walk time and draws later.
 */
export function measureTextNodes(el: Element, cs: CSSStyleDeclaration, crop: Box): TextRuns | null {
  let hasText = false;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0) {
      hasText = true;
      break;
    }
  }
  if (!hasText) return null;

  const parsedColor = parseCssColor(cs.color);
  if (!parsedColor || parsedColor.alpha <= 0.01) return null;

  const fontSize = px(cs.fontSize) || 16;
  const runs: [string, number, number][] = [];
  const range = document.createRange();
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 3) continue;
    const text = n.textContent ?? "";
    if (!text.trim()) continue;
    try {
      range.selectNodeContents(n);
      const rects = range.getClientRects();
      if (rects.length === 1) {
        const r = rects[0];
        if (boxesIntersect(toBox(r), crop)) {
          const linePad = Math.max(0, (r.height - fontSize) * 0.5);
          runs.push([text.trim(), r.left - crop.x, r.top - crop.y + linePad]);
        }
      } else if (rects.length > 1) {
        // Multi-line text: paint word-by-word for exact wrapped layout behind glass
        const words = text.match(/\S+/g);
        if (!words) continue;
        let offset = 0;
        for (const word of words) {
          const idx = text.indexOf(word, offset);
          if (idx < 0) continue;
          offset = idx + word.length;
          range.setStart(n, idx);
          range.setEnd(n, offset);
          const wr = range.getBoundingClientRect();
          if (boxesIntersect(toBox(wr), crop)) {
            const linePad = Math.max(0, (wr.height - fontSize) * 0.5);
            runs.push([word, wr.left - crop.x, wr.top - crop.y + linePad]);
          }
        }
      }
    } catch {
      // Ignore detached text nodes mid-reconciliation
    }
  }
  return {
    fill: toCanvasRgba(parsedColor),
    font: `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${fontSize}px ${cs.fontFamily || "sans-serif"}`,
    letterSpacing: cs.letterSpacing && cs.letterSpacing !== "normal" ? cs.letterSpacing : "",
    runs,
  };
}

/** The drawing half of `paintTextNodes`: no layout reads. */
export function drawTextRuns(ctx: CanvasRenderingContext2D, text: TextRuns): void {
  ctx.save();
  ctx.fillStyle = text.fill;
  ctx.font = text.font;
  ctx.textBaseline = "top";
  if ("letterSpacing" in ctx && text.letterSpacing) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = text.letterSpacing;
  }
  for (const [value, x, y] of text.runs) ctx.fillText(value, x, y);
  ctx.restore();
}

/** Finds the nearest explicit `data-lgw-backdrop` element that fully contains `glassBox`. */
export function findExplicitBackdrop(glass: HTMLElement, glassBox: Box): MirrorSource | null {
  const candidates = [...document.querySelectorAll(`[${BACKDROP_ATTRIBUTE}]`)].filter(isMirrorSource);
  if (candidates.length === 0) return null;

  const depth = new Map<Element, number>();
  let d = 0;
  for (let n: Element | null = glass; n; n = n.parentElement) depth.set(n, d++);

  let best: MirrorSource | null = null;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const source of candidates) {
    if (!source.isConnected || source.contains(glass) || glass.contains(source)) continue;
    const cs = getComputedStyle(source);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (!containsBox(readClipRect(source, cs), glassBox)) continue;
    let shared = Number.POSITIVE_INFINITY;
    for (let n: Element | null = source.parentElement; n; n = n.parentElement) {
      const at = depth.get(n);
      if (at !== undefined) {
        shared = at;
        break;
      }
    }
    if (shared <= bestDepth) {
      best = source;
      bestDepth = shared;
    }
  }
  return best;
}

/**
 * Checks whether any opaque sibling/fixed overlay sits ABOVE `.lgw-scene` and BELOW
 * `glass` (for example a dark sheet or modal overlay), returning those elements bottom-to-top.
 */
export function findInterveningOverlays(glass: HTMLElement, scene: HTMLElement, glassBox: Box): HTMLElement[] {
  if (typeof document.elementsFromPoint !== "function") return [];
  const cx = glassBox.x + glassBox.width * 0.5;
  const cy = glassBox.y + glassBox.height * 0.5;
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return [];

  const stack = document.elementsFromPoint(cx, cy);
  const chrome = glass.closest(".lgw-chrome");
  const overlays: HTMLElement[] = [];
  let passedGlass = false;
  let reachedScene = false;

  for (const el of stack) {
    if (!(el instanceof HTMLElement)) continue;
    if (el === glass || glass.contains(el)) {
      passedGlass = true;
      continue;
    }
    if (!passedGlass) {
      if (chrome && (el === chrome || chrome.contains(el))) continue;
      continue;
    }
    if (el === scene || scene.contains(el)) {
      reachedScene = true;
      break;
    }
    if (el === document.body || el === document.documentElement) break;
    if (el.contains(glass) || el.contains(scene)) continue;
    if (
      el.classList.contains("lgw-stage") ||
      el.classList.contains("lgw-chrome") ||
      el.classList.contains("lgw-container") ||
      el.classList.contains("lgw-scroll-edge") ||
      el.closest(".lgw-chrome")
    ) {
      continue;
    }
    overlays.push(el);
  }
  // Only paint overlays that truly sit between `glass` and its own rendered `scene`.
  // When `scene` is hidden (`display: none`, e.g. a floating nav dock), never walk down into unrelated page DOM.
  if (!reachedScene || overlays.length === 0) return [];
  const roots = overlays.filter((el) => !overlays.some((other) => other !== el && other.contains(el)));
  roots.reverse();
  return roots;
}

/**
 * Paints the visual scene behind `glass` within `crop` (viewport CSS px) into `backingCanvas`.
 */
export function paintBackdropForGlass(
  glass: HTMLElement,
  glassBox: Box,
  crop: Box,
  dpr: number,
  backingCanvas: HTMLCanvasElement,
  backingCtx: CanvasRenderingContext2D,
  onAsyncLoad: () => void,
): ScenePaintResult {
  const pw = Math.max(2, Math.round(crop.width * dpr));
  const ph = Math.max(2, Math.round(crop.height * dpr));
  const effDprX = pw / Math.max(1, crop.width);
  const effDprY = ph / Math.max(1, crop.height);

  if (backingCanvas.width !== pw || backingCanvas.height !== ph) {
    backingCanvas.width = pw;
    backingCanvas.height = ph;
  }

  backingCtx.setTransform(1, 0, 0, 1, 0, 0);
  backingCtx.clearRect(0, 0, pw, ph);

  const stage = glass.closest(".lgw-stage") as HTMLElement | null;
  const scene = stage?.querySelector<HTMLElement>(":scope > .lgw-scene") ?? null;
  const explicit = findExplicitBackdrop(glass, glassBox);

  // Fast path: explicit `data-lgw-backdrop` media outside a stage OR inside a stage whose
  // scene only wraps that explicit media (still honors any intervening overlays!).
  if (explicit) {
    const cs = getComputedStyle(explicit);
    const [mw, mh] = mediaSize(explicit);
    const drawn = mw > 0 && mh > 0 ? drawnMediaBox(explicit, cs, mw, mh) : null;
    if (!drawn) {
      return {
        painted: false,
        sourceKind: null,
        isLive: false,
        hasPendingAsync: true,
        sourceKey: "",
      };
    }

    // If inside a stage scene with siblings after the explicit media (like a CSS grid or
    // vignette layered on top of the media), fall through to full scene walk so overlays bend too!
    const hasSceneOverlays =
      Boolean(scene && scene.contains(explicit)) &&
      (() => {
        let cur: Element | null = explicit;
        while (cur && cur !== scene) {
          if (cur.nextElementSibling) return true;
          cur = cur.parentElement;
        }
        return false;
      })();

    if (!hasSceneOverlays) {
      // Fill base page/stage background first so padded edges outside the media stay seamless
      const bgHost = scene ?? document.body;
      const baseBg = parseCssColor(getComputedStyle(bgHost).backgroundColor);
      if (baseBg && baseBg.alpha > 0.01) {
        backingCtx.fillStyle = toCanvasRgba(baseBg);
        backingCtx.fillRect(0, 0, pw, ph);
      }

      const map = backdropCrop(crop, drawn, mw, mh, pw, ph);
      if (map) {
        try {
          backingCtx.drawImage(
            explicit,
            map.sx,
            map.sy,
            map.sw,
            map.sh,
            map.dx,
            map.dy,
            map.dw,
            map.dh,
          );
        } catch {
          return {
            painted: false,
            sourceKind: null,
            isLive: true,
            hasPendingAsync: true,
            sourceKey: "",
          };
        }
      }

      const overlays = scene ? findInterveningOverlays(glass, scene, glassBox) : [];
      if (overlays.length > 0) {
        backingCtx.setTransform(effDprX, 0, 0, effDprY, 0, 0);
        for (const ov of overlays) {
          const ocs = getComputedStyle(ov);
          const obg = parseCssColor(ocs.backgroundColor);
          if (obg && obg.alpha > 0.01) {
            const or = ov.getBoundingClientRect();
            backingCtx.fillStyle = toCanvasRgba(obg);
            backingCtx.fillRect(or.left - crop.x, or.top - crop.y, or.width, or.height);
          }
        }
      }

      const kind = explicit.localName as "img" | "video" | "canvas";
      return {
        painted: true,
        sourceKind: kind,
        isLive: isMediaLive(explicit),
        hasPendingAsync: false,
        sourceKey: `${kind}|${pw}x${ph}|${crop.x.toFixed(1)},${crop.y.toFixed(1)}|${drawn.x.toFixed(1)},${drawn.y.toFixed(1)},${drawn.width.toFixed(1)},${drawn.height.toFixed(1)}|${mw}x${mh}|ov:${overlays.length}`,
      };
    }
  }

  const sceneCs = scene ? getComputedStyle(scene) : null;
  if (!scene || !sceneCs || sceneCs.display === "none" || sceneCs.visibility === "hidden") {
    return {
      painted: false,
      sourceKind: null,
      isLive: false,
      hasPendingAsync: false,
      sourceKey: "",
    };
  }

  // Automatic `.lgw-scene` DOM + CSS + SVG + Media + Text paint path!
  backingCtx.setTransform(effDprX, 0, 0, effDprY, 0, 0);

  // Paint ancestor background color (documentElement -> body -> stage) as base floor
  for (const host of [document.documentElement, document.body, stage]) {
    if (!host) continue;
    const bg = parseCssColor(getComputedStyle(host).backgroundColor);
    if (bg && bg.alpha > 0.01) {
      backingCtx.fillStyle = toCanvasRgba(bg);
      backingCtx.fillRect(0, 0, crop.width, crop.height);
    }
  }

  let isLive = false;
  let hasPendingAsync = false;
  let paintedLayers = 0;

  const paintElement = (el: Element, parentOpacity: number) => {
    if (
      el === glass ||
      el.contains(glass) ||
      el.classList.contains("lgw-chrome") ||
      el.classList.contains("lgw-backdrop-mirror") ||
      el.classList.contains("lgw-scroll-edge")
    ) {
      return;
    }
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    const op = parentOpacity * (Number.parseFloat(cs.opacity) || 0);
    if (op <= 0.005) return;

    const r = el.getBoundingClientRect();
    const elBox = toBox(r);
    const clipsSelf = cs.overflowX !== "visible" || cs.overflowY !== "visible";
    const intersects = boxesIntersect(elBox, crop);
    const holdsFixedHere =
      (cs.transform !== "" && cs.transform !== "none") ||
      (cs.filter !== "" && cs.filter !== "none") ||
      (cs.perspective !== "" && cs.perspective !== "none") ||
      /\b(?:paint|layout|strict|content)\b/.test(cs.contain ?? "");

    if (!intersects && clipsSelf) {
      if (holdsFixedHere || !el.firstElementChild) return;
      // Element does not intersect, but a position:fixed descendant can escape overflow:hidden.
      for (let child: Element | null = el.firstElementChild; child; child = child.nextElementSibling) {
        paintElement(child, op);
      }
      return;
    }

    const localX = r.left - crop.x;
    const localY = r.top - crop.y;
    const radius = px(cs.borderTopLeftRadius);

    backingCtx.save();
    backingCtx.globalAlpha = Math.max(0, Math.min(1, op));
    backingCtx.globalCompositeOperation = mapBlendMode(cs.mixBlendMode);

    if (clipsSelf && r.width > 0 && r.height > 0) {
      roundedRectPath(backingCtx, localX, localY, r.width, r.height, radius);
      backingCtx.clip();
    }

    if (intersects && r.width > 0 && r.height > 0) {
      // 1. Solid background-color
      const bg = parseCssColor(cs.backgroundColor);
      if (bg && bg.alpha > 0.005) {
        backingCtx.save();
        if (radius > 0.25 && !clipsSelf) {
          roundedRectPath(backingCtx, localX, localY, r.width, r.height, radius);
          backingCtx.clip();
        }
        backingCtx.fillStyle = toCanvasRgba(bg);
        backingCtx.fillRect(localX, localY, r.width, r.height);
        backingCtx.restore();
        paintedLayers++;
      }

      // 2. CSS background-image layers (painted bottom-to-top per CSS spec)
      if (cs.backgroundImage && cs.backgroundImage !== "none") {
        const layers = parseCssBackgroundLayers(
          cs.backgroundImage,
          cs.backgroundSize,
          cs.backgroundPosition,
          cs.backgroundRepeat,
        );
        if (layers.length > 0) {
          backingCtx.save();
          if (radius > 0.25 && !clipsSelf) {
            roundedRectPath(backingCtx, localX, localY, r.width, r.height, radius);
            backingCtx.clip();
          }
          for (let i = layers.length - 1; i >= 0; i--) {
            const pending = paintBackgroundLayer(
              backingCtx,
              layers[i],
              localX,
              localY,
              r.width,
              r.height,
              Math.max(effDprX, effDprY),
              onAsyncLoad,
            );
            if (pending) hasPendingAsync = true;
            paintedLayers++;
          }
          backingCtx.restore();
        }
      }

      // 3. Replaced media (`<img>`, `<video>`, `<canvas>`)
      if (isMirrorSource(el)) {
        const [mw, mh] = mediaSize(el);
        if (isMediaLive(el)) isLive = true;
        if (mw > 0 && mh > 0) {
          const drawn = drawnMediaBox(el, cs, mw, mh);
          if (drawn) {
            backingCtx.save();
            if (radius > 0.25 && !clipsSelf) {
              roundedRectPath(backingCtx, localX, localY, r.width, r.height, radius);
              backingCtx.clip();
            }
            try {
              backingCtx.drawImage(
                el,
                drawn.x - crop.x,
                drawn.y - crop.y,
                drawn.width,
                drawn.height,
              );
              paintedLayers++;
            } catch {
              // Video between frames or canvas not ready
            }
            backingCtx.restore();
          }
        } else if (el instanceof HTMLImageElement && !el.complete) {
          hasPendingAsync = true;
          if (!pendingImgListeners.has(el)) {
            pendingImgListeners.add(el);
            el.addEventListener("load", onAsyncLoad, { once: true });
          }
        }
      } else if (el instanceof SVGSVGElement) {
        // 4. Inline `<svg>` (cached & decoded)
        const svgEntry = getInlineSvgImage(el, onAsyncLoad);
        if (svgEntry.ready) {
          try {
            backingCtx.drawImage(svgEntry.img, localX, localY, r.width, r.height);
            paintedLayers++;
          } catch {
            // ignore transient decode issues
          }
        } else if (svgEntry.pending) {
          hasPendingAsync = true;
        }
      }

      // 5. Element border
      const bw = px(cs.borderTopWidth);
      if (bw > 0.25 && cs.borderTopStyle !== "none") {
        const bc = parseCssColor(cs.borderTopColor);
        if (bc && bc.alpha > 0.01) {
          backingCtx.strokeStyle = toCanvasRgba(bc);
          backingCtx.lineWidth = bw;
          roundedRectPath(
            backingCtx,
            localX + bw * 0.5,
            localY + bw * 0.5,
            Math.max(0, r.width - bw),
            Math.max(0, r.height - bw),
            Math.max(0, radius - bw * 0.5),
          );
          backingCtx.stroke();
        }
      }

      // 6. Direct text nodes
      if (!(el instanceof SVGSVGElement)) {
        paintTextNodes(backingCtx, el, cs, crop);
      }
    }

    // Recurse into non-SVG children
    if (!(el instanceof SVGSVGElement)) {
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        paintElement(child, 1);
      }
    }

    backingCtx.restore();
  };

  paintElement(scene, 1);

  // Paint any opaque intervening overlays stacked between `.lgw-scene` and the glass (e.g. test sheets / modals)
  const overlays = findInterveningOverlays(glass, scene, glassBox);
  for (const ov of overlays) {
    paintElement(ov, 1);
  }

  const sourceKind: ScenePaintResult["sourceKind"] = explicit
    ? (explicit.localName as "img" | "video" | "canvas")
    : paintedLayers > 0
      ? "scene"
      : null;

  return {
    painted: paintedLayers > 0,
    sourceKind,
    isLive,
    hasPendingAsync,
    sourceKey: `${sourceKind ?? "none"}|${pw}x${ph}|${crop.x.toFixed(1)},${crop.y.toFixed(1)}|${window.scrollX.toFixed(0)},${window.scrollY.toFixed(0)}|l:${paintedLayers}|ov:${overlays.length}`,
  };
}

"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { canMirrorBackdrop, paddedMirrorBox, type Box } from "../core/backdrop.ts";
import type { GlassShapeProfile } from "../core/optics.ts";
import type { UnionCapsule } from "../core/union.ts";
import { detectChromiumSvgBackdrop } from "./capabilities.ts";
import { getSharedLensRenderer, type LensRenderParams } from "./lensWebgl.ts";
import { paintBackdropForGlass } from "./scenePainter.ts";

/* ===========================================================================
   Idle-Zero Cross-Browser Backdrop Mirror Orchestrator (Safari, iOS, Firefox).

   Primary path: shared single-context GPU WebGL2 Snell + Cauchy + optical-frost
   shader (~0.5ms/frame vs WebKit's ~105ms/frame CPU SVG filter).
   Fallback path: if WebGL2 is unavailable or a cross-origin `<img>` taints the
   backing canvas (`SecurityError`), blits the 2D crop and enables the budgeted
   SVG lens filter (`data-lgw-mirror-mode="svg"`).
   Scheduling: wakes on mount, scroll, resize, DOM/attribute mutations, and
   element movement; cancels `requestAnimationFrame` completely when static
   scenes settle (0 idle rAF/sec).
   =========================================================================== */

export interface BackdropMirrorOptics {
  readonly radius: number;
  readonly bezel: number;
  readonly thickness: number;
  readonly ior: number;
  readonly profile: GlassShapeProfile;
  readonly minJacobian: number;
  readonly strength: number;
  readonly dispersion: number;
  readonly blur: number;
  readonly saturate: number;
  readonly brightness: number;
  readonly contrast: number;
}

export interface BackdropMirrorState {
  readonly active: boolean;
  /** True only when GPU WebGL2 couldn't refract (e.g. tainted cross-origin img) and CSS SVG filter is needed. */
  readonly needsSvgFilter: boolean;
}

interface MirrorEntry {
  readonly glass: HTMLElement;
  readonly wrap: HTMLSpanElement;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D | null;
  readonly backingCanvas: HTMLCanvasElement;
  readonly backingCtx: CanvasRenderingContext2D | null;
  readonly onState: (next: BackdropMirrorState) => void;
  optics: BackdropMirrorOptics;
  active: boolean;
  needsSvgFilter: boolean;
  lastKey: string;
  lastRectSig: string;
  isLive: boolean;
  settleUntil: number;
  dirty: boolean;
}

const MIRROR_ATTR = "data-lgw-mirror";
const MIRROR_MODE_ATTR = "data-lgw-mirror-mode";
const MAX_MIRROR_DPR = 2;
const SETTLE_WINDOW_MS = 220;
const CROP_PAD_CSS = 18;

const mirrors = new Set<MirrorEntry>();
let raf = 0;
let listenersBound = false;
let mutObserver: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let lastObservedLayoutTick = 0;
let sceneMutationEpoch = 0;

function scheduleTick(markDirty = false) {
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  if (markDirty) {
    sceneMutationEpoch += 1;
    for (const m of mirrors) {
      m.dirty = true;
      m.settleUntil = Math.max(m.settleUntil, now + SETTLE_WINDOW_MS);
    }
  }
  if (!raf && mirrors.size > 0 && typeof requestAnimationFrame !== "undefined") {
    raf = requestAnimationFrame(tick);
  }
}

/** Notify active Tier 2 mirrors that backdrop geometry or content moved. */
export function notifyBackdropMirrorsDirty() {
  if (mirrors.size > 0) scheduleTick(true);
}

const onWakeEvent = () => scheduleTick(true);

function bindGlobalWatchers() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  window.addEventListener("scroll", onWakeEvent, { passive: true, capture: true });
  window.addEventListener("resize", onWakeEvent, { passive: true });
  window.addEventListener("pointerdown", onWakeEvent, { passive: true, capture: true });
  window.addEventListener("pointermove", onWakeEvent, { passive: true, capture: true });
  window.addEventListener("pointerup", onWakeEvent, { passive: true, capture: true });
  document.addEventListener("visibilitychange", onWakeEvent);

  if (typeof MutationObserver !== "undefined") {
    mutObserver = new MutationObserver((records) => {
      for (const r of records) {
        const target = r.target;
        if (
          target instanceof Element &&
          (target.classList.contains("lgw-backdrop-mirror") ||
            target.classList.contains("lgw-backdrop-mirror__canvas") ||
            target.classList.contains("lgw-svg-host"))
        ) {
          continue;
        }
        scheduleTick(true);
        return;
      }
    });
    mutObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-lgw-backdrop", "class", "style", "src", "data-lgw-union"],
    });
  }

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => scheduleTick(true));
  }
}

function unbindGlobalWatchers() {
  if (!listenersBound || typeof window === "undefined") return;
  listenersBound = false;
  window.removeEventListener("scroll", onWakeEvent, true);
  window.removeEventListener("resize", onWakeEvent);
  window.removeEventListener("pointerdown", onWakeEvent, true);
  window.removeEventListener("pointermove", onWakeEvent, true);
  window.removeEventListener("pointerup", onWakeEvent, true);
  document.removeEventListener("visibilitychange", onWakeEvent);
  mutObserver?.disconnect();
  mutObserver = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
}

function updateState(
  m: MirrorEntry,
  active: boolean,
  needsSvgFilter: boolean,
  sourceKind: string | null,
) {
  const changed = m.active !== active || m.needsSvgFilter !== needsSvgFilter;
  m.active = active;
  m.needsSvgFilter = needsSvgFilter;
  m.wrap.hidden = !active;
  if (active) {
    m.glass.setAttribute(MIRROR_ATTR, sourceKind ?? "scene");
    m.glass.setAttribute(MIRROR_MODE_ATTR, needsSvgFilter ? "svg" : "webgl");
  } else {
    m.glass.removeAttribute(MIRROR_ATTR);
    m.glass.removeAttribute(MIRROR_MODE_ATTR);
    m.lastKey = "";
    m.ctx?.clearRect(0, 0, m.canvas.width, m.canvas.height);
  }
  if (changed) m.onState({ active, needsSvgFilter });
}

function stepMirror(m: MirrorEntry, now: number): boolean {
  const { glass, ctx, backingCtx } = m;
  if (!glass.isConnected || !ctx || !backingCtx) return false;

  // Skip while hidden inside a fused GlassContainer union (the union renders its own meniscus lens),
  // except for the lifted tab-bar loupe which still floats above the fused surface.
  const isLoupe = glass.classList.contains("lgw-loupe");
  if (!isLoupe) {
    const fusedContainer = glass.closest('.lgw-container[data-lgw-union="true"]');
    if (fusedContainer) {
      if (m.active) updateState(m, false, false, null);
      return false;
    }
  } else {
    // Resting loupes stay at opacity 0; skip all work until pressed, dragged, or parked.
    const inlineOp = glass.style.opacity;
    const op = inlineOp !== "" ? Number.parseFloat(inlineOp) : Number.parseFloat(getComputedStyle(glass).opacity);
    if (!(op > 0.01)) {
      if (m.active) updateState(m, false, false, null);
      return false;
    }
  }

  const w = glass.clientWidth || glass.offsetWidth;
  const h = glass.clientHeight || glass.offsetHeight;
  if (!canMirrorBackdrop(w, h)) {
    if (m.active) updateState(m, false, false, null);
    return false;
  }

  const rect = glass.getBoundingClientRect();
  const ow = glass.offsetWidth || rect.width;
  const oh = glass.offsetHeight || rect.height;
  const scaleX = ow > 0 ? rect.width / ow : 1;
  const scaleY = oh > 0 ? rect.height / oh : 1;
  const bx = glass.clientLeft * scaleX;
  const by = glass.clientTop * scaleY;
  const glassBox: Box = {
    x: rect.left + bx,
    y: rect.top + by,
    width: Math.max(0, rect.width - bx * 2),
    height: Math.max(0, rect.height - by * 2),
  };
  if (glassBox.width <= 1 || glassBox.height <= 1) {
    if (m.active) updateState(m, false, false, null);
    return false;
  }

  const rectSig = `${glassBox.x.toFixed(1)},${glassBox.y.toFixed(1)},${glassBox.width.toFixed(1)},${glassBox.height.toFixed(1)}|${w}x${h}`;
  const moved = rectSig !== m.lastRectSig;
  if (moved) {
    m.lastRectSig = rectSig;
    m.dirty = true;
    m.settleUntil = Math.max(m.settleUntil, now + SETTLE_WINDOW_MS);
  }

  if (!m.dirty && !m.isLive && m.active) {
    return now < m.settleUntil;
  }

  const dpr = Math.min(MAX_MIRROR_DPR, window.devicePixelRatio || 1);
  const renderer = getSharedLensRenderer();
  const pad = renderer ? CROP_PAD_CSS : 0;
  const crop = paddedMirrorBox(glassBox, pad);

  const painted = paintBackdropForGlass(
    glass,
    glassBox,
    crop,
    dpr,
    m.backingCanvas,
    backingCtx,
    () => scheduleTick(true),
  );
  m.isLive = painted.isLive;

  if (!painted.painted) {
    updateState(m, false, false, null);
    m.dirty = painted.hasPendingAsync;
    return painted.hasPendingAsync || now < m.settleUntil;
  }

  const o = m.optics;
  const optKey = `${o.radius.toFixed(1)}|${o.bezel.toFixed(1)}|${o.thickness.toFixed(1)}|${o.ior.toFixed(3)}|${o.profile}|${o.strength.toFixed(3)}|${o.dispersion.toFixed(3)}|${o.blur.toFixed(2)}|${o.saturate.toFixed(2)}|${o.brightness.toFixed(2)}|${o.contrast.toFixed(2)}`;
  const fullKey = `${painted.sourceKey}|${optKey}|${rectSig}|e:${sceneMutationEpoch}`;

  if (!m.isLive && fullKey === m.lastKey && m.active) {
    m.dirty = painted.hasPendingAsync;
    return painted.hasPendingAsync || now < m.settleUntil;
  }

  let usedSvgFallback = false;
  if (renderer) {
    const params: LensRenderParams = {
      widthCss: w,
      heightCss: h,
      radiusCss: o.radius,
      bezelCss: o.bezel,
      thickness: o.thickness,
      ior: o.ior,
      profile: o.profile,
      minJacobian: o.minJacobian,
      strength: o.strength,
      dispersion: o.dispersion,
      blurCss: o.blur,
      saturate: o.saturate,
      brightness: o.brightness,
      contrast: o.contrast,
      dpr,
      padCss: crop.pad,
      cropWidthCss: crop.width,
      cropHeightCss: crop.height,
    };
    const outcome = renderer.renderSingle(m.backingCanvas, m.canvas, ctx, params);
    if (outcome !== "ok") {
      usedSvgFallback = true;
    }
  } else {
    usedSvgFallback = true;
  }

  if (usedSvgFallback) {
    // Graceful 2D fallback (handles CORS-tainted <img> or environments without WebGL2)
    const cw = Math.max(2, Math.round(w * dpr));
    const ch = Math.max(2, Math.round(h * dpr));
    if (m.canvas.width !== cw) m.canvas.width = cw;
    if (m.canvas.height !== ch) m.canvas.height = ch;
    ctx.clearRect(0, 0, cw, ch);
    const sx = (crop.pad / crop.width) * m.backingCanvas.width;
    const sy = (crop.pad / crop.height) * m.backingCanvas.height;
    const sw = (glassBox.width / crop.width) * m.backingCanvas.width;
    const sh = (glassBox.height / crop.height) * m.backingCanvas.height;
    ctx.drawImage(m.backingCanvas, sx, sy, sw, sh, 0, 0, cw, ch);
  }

  m.lastKey = fullKey;
  m.dirty = painted.hasPendingAsync;
  updateState(m, true, usedSvgFallback, painted.sourceKind);
  return m.isLive || painted.hasPendingAsync || now < m.settleUntil;
}

function tick(now: number) {
  raf = 0;
  if (typeof document !== "undefined" && document.hidden) return;

  let keepRunning = false;
  for (const m of mirrors) {
    try {
      if (stepMirror(m, now)) keepRunning = true;
    } catch {
      // Never let one mirror's paint error stall other glass mirrors on the page.
    }
  }

  // Also check if a low-frequency layout check is still warming up right after mount
  if (now - lastObservedLayoutTick < 400) keepRunning = true;

  if (keepRunning && mirrors.size > 0) {
    raf = requestAnimationFrame(tick);
  }
}

function attachMirror(
  glass: HTMLElement,
  initialOptics: BackdropMirrorOptics,
  onState: (next: BackdropMirrorState) => void,
): { updateOptics: (next: BackdropMirrorOptics) => void; detach: () => void } {
  const wrap = document.createElement("span");
  wrap.className = "lgw-backdrop-mirror";
  wrap.setAttribute("aria-hidden", "true");
  wrap.hidden = true;

  const canvas = document.createElement("canvas");
  canvas.className = "lgw-backdrop-mirror__canvas";
  canvas.width = 1;
  canvas.height = 1;
  wrap.append(canvas);
  glass.prepend(wrap);

  const backingCanvas = document.createElement("canvas");
  backingCanvas.width = 2;
  backingCanvas.height = 2;

  const now = typeof performance !== "undefined" ? performance.now() : 0;
  lastObservedLayoutTick = now;

  const m: MirrorEntry = {
    glass,
    wrap,
    canvas,
    ctx: canvas.getContext("2d"),
    backingCanvas,
    backingCtx: backingCanvas.getContext("2d"),
    onState,
    optics: initialOptics,
    active: false,
    needsSvgFilter: false,
    lastKey: "",
    lastRectSig: "",
    isLive: false,
    settleUntil: now + 350,
    dirty: true,
  };

  mirrors.add(m);
  bindGlobalWatchers();
  resizeObserver?.observe(glass);
  scheduleTick(true);

  return {
    updateOptics(next) {
      m.optics = next;
      m.dirty = true;
      scheduleTick(false);
    },
    detach() {
      mirrors.delete(m);
      resizeObserver?.unobserve(glass);
      glass.removeAttribute(MIRROR_ATTR);
      glass.removeAttribute(MIRROR_MODE_ATTR);
      wrap.remove();
      if (mirrors.size === 0) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        unbindGlobalWatchers();
      }
    },
  };
}

/**
 * Renders a GPU-refracted backdrop directly into a `GlassContainer`'s fused `polySmin`
 * canvas on Tier 2 (`svg-content`: Safari, every iOS browser, and Firefox).
 */
export function renderUnionBackdropMirror(
  containerEl: HTMLElement,
  destCanvas: HTMLCanvasElement,
  backingCanvas: HTMLCanvasElement,
  w: number,
  h: number,
  a: UnionCapsule,
  b: UnionCapsule,
  mergeK: number,
  optics: BackdropMirrorOptics,
  onAsyncLoad: () => void,
): boolean {
  if (detectChromiumSvgBackdrop()) return false;
  const renderer = getSharedLensRenderer();
  const destCtx = destCanvas.getContext("2d");
  const backingCtx = backingCanvas.getContext("2d");
  if (!renderer || !destCtx || !backingCtx) return false;
  if (!(w > 2 && h > 2) || !canMirrorBackdrop(w, h)) return false;

  const r = containerEl.getBoundingClientRect();
  const glassBox: Box = { x: r.left, y: r.top, width: r.width, height: r.height };
  const dpr = Math.min(MAX_MIRROR_DPR, window.devicePixelRatio || 1);
  const crop = paddedMirrorBox(glassBox, CROP_PAD_CSS);

  const painted = paintBackdropForGlass(
    containerEl,
    glassBox,
    crop,
    dpr,
    backingCanvas,
    backingCtx,
    onAsyncLoad,
  );
  if (!painted.painted) return false;

  const outcome = renderer.renderUnion(backingCanvas, destCanvas, destCtx, a, b, mergeK, {
    widthCss: w,
    heightCss: h,
    radiusCss: Math.min(a.r, b.r),
    bezelCss: optics.bezel,
    thickness: optics.thickness,
    ior: optics.ior,
    profile: optics.profile,
    minJacobian: optics.minJacobian,
    strength: optics.strength,
    dispersion: optics.dispersion,
    blurCss: optics.blur,
    saturate: optics.saturate,
    brightness: optics.brightness,
    contrast: optics.contrast,
    dpr,
    padCss: crop.pad,
    cropWidthCss: crop.width,
    cropHeightCss: crop.height,
  });
  return outcome === "ok";
}

/**
 * Gives Tier 2 glass (`svg-content`: Safari, every iOS browser, Firefox) real GPU
 * glass refraction of whatever sits behind it — automatic `.lgw-scene` DOM/CSS/SVG/media
 * AND opt-in `data-lgw-backdrop` media. Does nothing in Chromium (Tier 0/1).
 */
export function useBackdropMirror(
  elRef: RefObject<HTMLElement | null>,
  eligible: boolean,
  optics: BackdropMirrorOptics,
): BackdropMirrorState {
  const [state, setState] = useState<BackdropMirrorState>({
    active: false,
    needsSvgFilter: false,
  });
  const handleRef = useRef<ReturnType<typeof attachMirror> | null>(null);
  const opticsRef = useRef(optics);
  opticsRef.current = optics;

  useEffect(() => {
    const el = elRef.current;
    if (!el || !eligible || detectChromiumSvgBackdrop()) return;
    const handle = attachMirror(el, opticsRef.current, setState);
    handleRef.current = handle;
    return () => {
      handle.detach();
      handleRef.current = null;
      setState({ active: false, needsSvgFilter: false });
    };
  }, [elRef, eligible]);

  useEffect(() => {
    handleRef.current?.updateOptics(optics);
  }, [optics]);

  return eligible ? state : { active: false, needsSvgFilter: false };
}

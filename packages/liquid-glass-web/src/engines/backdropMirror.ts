"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { canMirrorBackdrop, paddedMirrorBox, type Box } from "../core/backdrop.ts";
import type { GlassShapeProfile } from "../core/optics.ts";
import {
  FRAME_GAP_THRESHOLD_MS,
  getGlassTelemetry,
  GLASS_TELEMETRY_COUNTER,
} from "../core/telemetry.ts";
import type { UnionCapsule } from "../core/union.ts";
import { detectChromiumSvgBackdrop } from "./capabilities.ts";
import {
  getSharedLensRenderer,
  type LensRenderOutcome,
  type LensRenderParams,
} from "./lensWebgl.ts";
import { prepareGpuSceneBackdrop, releaseGpuSceneMirror } from "./gpuScene.ts";
import {
  pauseProMotionActivity,
  pulseProMotionActivity,
  recordProMotionRaf,
  recordProMotionWork,
  wantsDesynchronizedSurface,
} from "./proMotion.ts";
import type { HostLensJob, RenderHost } from "./renderHost.ts";
import { getRenderHost } from "./workerHost.ts";
import { paintBackdropForGlass } from "./scenePainter.ts";

/* ===========================================================================
   Idle-Zero Batched Cross-Browser Backdrop Mirror Orchestrator
   (Safari, iOS 16-26, Firefox).

   Batched 3-phase frame pipeline:
   1. Plan & Read: batch DOM geometry measurements for all mirrors first
      (eliminates read-after-write layout thrashing) and skip unchanged surfaces.
   2. Paint: capture backdrops only for dirty/live mirrors. Inside a `<GlassStage>` the
      Tier 2 GPU scene (`gpuScene.ts`) paints the crop from a retained display list in the
      lens context, so scrolling walks no DOM; anything it can't reproduce uses the Canvas 2D
      scene painter, as before.
   3. Packed GPU Pass + Present: submit all dirty mirrors to `lensWebgl.ts`'s
      zero-resize quantized WebGL2 canvas with cached separable Gaussian
      `FrostCache`, then blit all updated sub-rects cleanly. All of it, and every
      write to a mirror canvas, goes through the render host (`renderHost.ts`).
   4. Recovery: handles `visibilitychange`, bfcache `pageshow`, and WebGL
      context restore (WebKit Bug 267291 guard).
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
  readonly id: string;
  readonly glass: HTMLElement;
  readonly wrap: HTMLSpanElement;
  /** Whether the render host took the mirror canvas as this mirror's surface. */
  readonly surface: boolean;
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
/** Mirror ticks without a scroll event before the GPU scene recaptures once. */
const SCROLL_SETTLE_TICKS = 2;
const CROP_PAD_CSS = 18;

const mirrors = new Set<MirrorEntry>();
const unionRecoveryListeners = new Set<() => void>();
let nextMirrorSeq = 1;
let raf = 0;
let listenersBound = false;
let mutObserver: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let unsubHostReset: (() => void) | null = null;
let hostEpoch = 0;
let lastObservedLayoutTick = 0;
let sceneMutationEpoch = 0;
/** Like `sceneMutationEpoch`, but scrolling doesn't bump it: the GPU scene recaptures on it. */
let captureEpoch = 0;
let tickFrame = 0;
let lastDrawnFrameAt = -Infinity;
let wasDrawingPrevTick = false;

function scheduleTick(markDirty = false, clearSignatures = false, recapture = true) {
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  if (markDirty || clearSignatures) {
    sceneMutationEpoch += 1;
    if (recapture || clearSignatures) captureEpoch += 1;
    for (const m of mirrors) {
      m.dirty = true;
      if (clearSignatures) m.lastKey = "";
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
let scrollSettlePending = false;
let scrolledThisTick = false;
let quietTicks = 0;
let lastPointerX = Number.NaN;
let lastPointerY = Number.NaN;
// Scrolling moves the scene without changing it. Once it stops (counted in frames, not time,
// so slow frames don't read as a stop), recapture once: hover states moved with the content,
// and the mutation observer doesn't see everything.
const onScrollEvent = () => {
  scrollSettlePending = true;
  scrolledThisTick = true;
  scheduleTick(true, false, false);
};
// A touch pointer has no hover state. WebKit also sends a mouse pointermove after every scroll
// frame while the mouse rests on the page; a pointer that hasn't moved changes nothing a scroll
// doesn't, and the scroll settle recaptures it.
const onPointerMove = (ev: PointerEvent) => {
  const moved = ev.screenX !== lastPointerX || ev.screenY !== lastPointerY;
  lastPointerX = ev.screenX;
  lastPointerY = ev.screenY;
  scheduleTick(true, false, moved && ev.pointerType !== "touch");
};
const notifyUnionRecovery = () => {
  for (const listener of unionRecoveryListeners) listener();
};
const onVisibilityChange = () => {
  if (typeof document === "undefined") return;
  if (document.hidden) {
    pauseProMotionActivity();
    return;
  }
  // Force full repaint on resume (guards against iOS 18 WebKit Bug 267291 canvas blanking).
  scheduleTick(true, true);
  notifyUnionRecovery();
};
const onPageShow = (ev: PageTransitionEvent) => {
  if (ev.persisted) {
    scheduleTick(true, true);
    notifyUnionRecovery();
  }
};

function bindGlobalWatchers() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  window.addEventListener("scroll", onScrollEvent, { passive: true, capture: true });
  window.addEventListener("resize", onWakeEvent, { passive: true });
  window.addEventListener("pointerdown", onWakeEvent, { passive: true, capture: true });
  window.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
  window.addEventListener("pointerup", onWakeEvent, { passive: true, capture: true });
  window.addEventListener("pageshow", onPageShow);
  document.addEventListener("visibilitychange", onVisibilityChange);
  unsubHostReset = getRenderHost().onReset(() => {
    hostEpoch += 1;
    scheduleTick(true, true);
    notifyUnionRecovery();
  });

  if (typeof MutationObserver !== "undefined") {
    mutObserver = new MutationObserver((records) => {
      let changed = false;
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
        // The GPU scene capture never reads `.lgw-chrome` (glass controls and their adaptive
        // scrims, which restyle while the page scrolls), so changes there need no recapture.
        if (target instanceof Element && target.closest(".lgw-chrome")) {
          changed = true;
          continue;
        }
        scheduleTick(true);
        return;
      }
      if (changed) scheduleTick(true, false, false);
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
  window.removeEventListener("scroll", onScrollEvent, true);
  window.removeEventListener("resize", onWakeEvent);
  window.removeEventListener("pointerdown", onWakeEvent, true);
  window.removeEventListener("pointermove", onPointerMove, true);
  window.removeEventListener("pointerup", onWakeEvent, true);
  window.removeEventListener("pageshow", onPageShow);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  scrollSettlePending = false;
  unsubHostReset?.();
  unsubHostReset = null;
  mutObserver?.disconnect();
  mutObserver = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  pauseProMotionActivity();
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
    getRenderHost().clearSurface(m.id);
  }
  if (changed) m.onState({ active, needsSvgFilter });
}

interface MeasuredCandidate {
  readonly m: MirrorEntry;
  readonly w: number;
  readonly h: number;
  readonly glassBox: Box;
  readonly rectSig: string;
}

interface PendingGpuItem {
  readonly cand: MeasuredCandidate;
  readonly job: HostLensJob;
  readonly crop: ReturnType<typeof paddedMirrorBox>;
  readonly fullKey: string;
  readonly sourceKind: string | null;
  readonly hasPendingAsync: boolean;
}

function tick(now: number) {
  runTick(now, false);
}

function runTick(now: number, isMidpoint: boolean) {
  const workT0 = typeof performance !== "undefined" ? performance.now() : now;
  if (!isMidpoint) {
    raf = 0;
    recordProMotionRaf(now);
  }
  tickFrame += 1;
  let settling = false;
  if (!isMidpoint && scrollSettlePending) {
    quietTicks = scrolledThisTick ? 0 : quietTicks + 1;
    scrolledThisTick = false;
    if (quietTicks >= SCROLL_SETTLE_TICKS) {
      scrollSettlePending = false;
      captureEpoch += 1;
      for (const m of mirrors) m.dirty = true;
    } else {
      settling = true;
    }
  }
  if (typeof document !== "undefined" && document.hidden) {
    wasDrawingPrevTick = false;
    return;
  }

  const telemetry = getGlassTelemetry();
  const dpr = Math.min(MAX_MIRROR_DPR, window.devicePixelRatio || 1);
  const host = getRenderHost();
  // Worker is still warming its WebGL2 context: wait for `onReset` (ready or local fallback).
  if (host.pending()) {
    wasDrawingPrevTick = false;
    return;
  }
  // Backpressure: at most MAX_IN_FLIGHT worker frames outstanding; retry on the next rAF.
  if (host.busy()) {
    if (!isMidpoint && mirrors.size > 0 && typeof requestAnimationFrame !== "undefined") {
      raf = requestAnimationFrame(tick);
    }
    return;
  }
  const lens = host.lensReady();
  const pad = lens ? CROP_PAD_CSS : 0;

  let keepRunning = false;

  // Phase 1: Batched DOM reads for all mirrors before any canvas/DOM mutations.
  const toDeactivate: MirrorEntry[] = [];
  const toPaint: MeasuredCandidate[] = [];

  for (const m of mirrors) {
    try {
      const { glass, backingCtx } = m;
      if (!glass.isConnected || !m.surface || !backingCtx) continue;

      const isLoupe = glass.classList.contains("lgw-loupe");
      if (!isLoupe) {
        const fusedContainer = glass.closest('.lgw-container[data-lgw-union="true"]');
        if (fusedContainer) {
          if (m.active) toDeactivate.push(m);
          continue;
        }
      } else {
        const inlineOp = glass.style.opacity;
        const op =
          inlineOp !== ""
            ? Number.parseFloat(inlineOp)
            : Number.parseFloat(getComputedStyle(glass).opacity);
        if (!(op > 0.01)) {
          if (m.active) toDeactivate.push(m);
          continue;
        }
      }

      const w = glass.clientWidth || glass.offsetWidth;
      const h = glass.clientHeight || glass.offsetHeight;
      if (!canMirrorBackdrop(w, h)) {
        if (m.active) toDeactivate.push(m);
        continue;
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
        if (m.active) toDeactivate.push(m);
        continue;
      }

      const rectSig = `${glassBox.x.toFixed(1)},${glassBox.y.toFixed(1)},${glassBox.width.toFixed(1)},${glassBox.height.toFixed(1)}|${w}x${h}`;
      if (rectSig !== m.lastRectSig) {
        m.lastRectSig = rectSig;
        m.dirty = true;
        m.settleUntil = Math.max(m.settleUntil, now + SETTLE_WINDOW_MS);
      }

      if (!m.dirty && !m.isLive && m.active) {
        telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Skipped);
        if (now < m.settleUntil) keepRunning = true;
        continue;
      }

      toPaint.push({ m, w, h, glassBox, rectSig });
    } catch {
      // Isolate per-mirror errors so sibling controls never stall.
    }
  }

  for (const m of toDeactivate) {
    updateState(m, false, false, null);
  }

  // Phase 2: Paint backdrops only for dirty/live mirrors and assemble the packed GPU batch.
  const pendingGpu: PendingGpuItem[] = [];
  const pendingSvgFallback: PendingGpuItem[] = [];

  if (toPaint.length > 0) {
    const paintT0 = telemetry.enabled ? performance.now() : 0;
    let paintedCount = 0;

    for (const cand of toPaint) {
      const { m, w, h, glassBox, rectSig } = cand;
      if (!m.surface || !m.backingCtx) continue;
      try {
        const crop = paddedMirrorBox(glassBox, pad);
        const o = m.optics;
        const optKey = `${o.radius.toFixed(1)}|${o.bezel.toFixed(1)}|${o.thickness.toFixed(1)}|${o.ior.toFixed(3)}|${o.profile}|${o.strength.toFixed(3)}|${o.dispersion.toFixed(3)}|${o.blur.toFixed(2)}|${o.saturate.toFixed(2)}|${o.brightness.toFixed(2)}|${o.contrast.toFixed(2)}`;
        const params: LensRenderParams = {
          widthCss: w,
          heightCss: h,
          boxWidthCss: glassBox.width,
          boxHeightCss: glassBox.height,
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

        const gpu = lens
          ? prepareGpuSceneBackdrop({
              mirrorId: m.id,
              glass: m.glass,
              glassBox,
              crop,
              dpr,
              captureEpoch,
              frame: tickFrame,
              gpu: () => host.scene(),
              onAsyncLoad: () => scheduleTick(true),
              onReady: () => scheduleTick(true, false, false),
            })
          : null;
        if (gpu) {
          m.isLive = gpu.isLive;
          const fullKey = `${gpu.sourceKey}|${optKey}|${rectSig}`;
          if (!m.isLive && fullKey === m.lastKey && m.active) {
            m.dirty = false;
            telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Skipped);
            if (now < m.settleUntil) keepRunning = true;
            continue;
          }
          const backdrop = gpu.paint();
          if (backdrop) {
            pendingGpu.push({
              cand,
              job: {
                surface: m.id,
                backdrop,
                params,
                sourceSignature: m.isLive ? "" : gpu.sourceKey,
              },
              crop,
              fullKey,
              sourceKind: "scene",
              hasPendingAsync: false,
            });
            continue;
          }
        }

        const painted = paintBackdropForGlass(
          m.glass,
          glassBox,
          crop,
          dpr,
          m.backingCanvas,
          m.backingCtx,
          () => scheduleTick(true),
        );
        m.isLive = painted.isLive;
        paintedCount += 1;

        if (!painted.painted) {
          updateState(m, false, false, null);
          m.dirty = painted.hasPendingAsync;
          if (painted.hasPendingAsync || now < m.settleUntil) keepRunning = true;
          continue;
        }

        const sourceSig = m.isLive ? "" : `${painted.sourceKey}|e:${sceneMutationEpoch}`;
        const fullKey = `${painted.sourceKey}|${optKey}|${rectSig}|e:${sceneMutationEpoch}`;

        if (!m.isLive && fullKey === m.lastKey && m.active) {
          m.dirty = painted.hasPendingAsync;
          telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Skipped);
          if (painted.hasPendingAsync || now < m.settleUntil) keepRunning = true;
          continue;
        }

        const item: PendingGpuItem = {
          cand,
          job: {
            surface: m.id,
            backdrop: m.backingCanvas,
            params,
            sourceSignature: sourceSig,
          },
          crop,
          fullKey,
          sourceKind: painted.sourceKind,
          hasPendingAsync: painted.hasPendingAsync,
        };
        if (lens) pendingGpu.push(item);
        else pendingSvgFallback.push(item);
      } catch {
        // Isolate per-mirror paint failures.
      }
    }

    if (telemetry.enabled && paintedCount > 0) {
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Paint, performance.now() - paintT0, paintedCount);
    }
  }

  // Phase 3: Single packed GPU batch submission for all dirty mirrors, then fallback blits if any.
  const blitFallbackItem = (activeHost: RenderHost, item: PendingGpuItem): boolean => {
    const { m, w, h, glassBox } = item.cand;
    if (!m.surface || !mirrors.has(m)) return false;
    try {
      if (item.job.backdrop !== m.backingCanvas && m.backingCtx) {
        // A GPU scene backdrop the lens couldn't use: paint the Canvas 2D one to blit instead.
        const painted = paintBackdropForGlass(
          m.glass,
          glassBox,
          item.crop,
          dpr,
          m.backingCanvas,
          m.backingCtx,
          () => scheduleTick(true),
        );
        if (!painted.painted) {
          updateState(m, false, false, null);
          return false;
        }
      }
      const cw = Math.max(2, Math.round(w * dpr));
      const ch = Math.max(2, Math.round(h * dpr));
      const sx = (item.crop.pad / item.crop.width) * m.backingCanvas.width;
      const sy = (item.crop.pad / item.crop.height) * m.backingCanvas.height;
      const sw = (glassBox.width / item.crop.width) * m.backingCanvas.width;
      const sh = (glassBox.height / item.crop.height) * m.backingCanvas.height;
      activeHost.blitSurface(m.id, m.backingCanvas, sx, sy, sw, sh, cw, ch);
      m.lastKey = item.fullKey;
      m.dirty = item.hasPendingAsync;
      updateState(m, true, true, item.sourceKind);
      return true;
    } catch {
      return false;
    }
  };

  let drewAny = false;
  let gpuSubmitted = false;
  if (lens && pendingGpu.length > 0) {
    const batchEpoch = hostEpoch;
    const isWorker = host.kind === "worker";
    if (isWorker) {
      // Mark submitted keys eagerly so the next tick won't duplicate an in-flight static batch.
      for (const item of pendingGpu) {
        const { m } = item.cand;
        m.lastKey = item.fullKey;
        m.dirty = item.hasPendingAsync;
        if (m.isLive || item.hasPendingAsync || now < m.settleUntil) keepRunning = true;
      }
      gpuSubmitted = true;
    }

    let syncDone = false;
    host.renderBatch(
      pendingGpu.map((item) => item.job),
      (outcomes: readonly LensRenderOutcome[]) => {
        if (batchEpoch !== hostEpoch) return;
        let asyncNeedWake = false;
        for (let i = 0; i < pendingGpu.length; i++) {
          const item = pendingGpu[i];
          const { m } = item.cand;
          if (!mirrors.has(m)) continue;
          if (outcomes[i] === "ok") {
            // On the async worker path, `m.lastKey` and `m.dirty` were already updated eagerly at
            // submit time; never clobber a newer `m.dirty = true` set while this batch was in flight
            // (e.g. GPU-scene `scene-compiled` / `onReady` or scroll events).
            if (!isWorker) {
              m.lastKey = item.fullKey;
              m.dirty = item.hasPendingAsync;
            }
            updateState(m, true, false, item.sourceKind);
            drewAny = true;
            if (m.isLive || item.hasPendingAsync || now < m.settleUntil) {
              if (!syncDone) keepRunning = true;
              else asyncNeedWake = true;
            }
          } else if (!syncDone) {
            pendingSvgFallback.push(item);
          } else if (m.lastKey === item.fullKey && blitFallbackItem(host, item)) {
            if (m.isLive || item.hasPendingAsync || now < m.settleUntil) asyncNeedWake = true;
          }
        }
        if (syncDone && asyncNeedWake) scheduleTick(false, false, false);
      },
    );
    syncDone = true;
  }

  for (const item of pendingSvgFallback) {
    if (blitFallbackItem(host, item)) {
      drewAny = true;
      const { m } = item.cand;
      if (m.isLive || item.hasPendingAsync || now < m.settleUntil) keepRunning = true;
    }
  }

  if (drewAny || gpuSubmitted) {
    const surfacesCount = pendingGpu.length + pendingSvgFallback.length;
    if (telemetry.enabled) {
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Frame);
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Surfaces, 0, surfacesCount);
      if (wasDrawingPrevTick && Number.isFinite(lastDrawnFrameAt)) {
        const gap = now - lastDrawnFrameAt;
        if (gap >= FRAME_GAP_THRESHOLD_MS) {
          telemetry.tick(GLASS_TELEMETRY_COUNTER.frameGap, gap);
        }
      }
    }
    lastDrawnFrameAt = now;
  }
  wasDrawingPrevTick = drewAny || gpuSubmitted;

  if (typeof performance !== "undefined") {
    recordProMotionWork(performance.now() - workT0);
  }

  // Low-frequency warmup right after mount so async fonts/images settle cleanly.
  if (now - lastObservedLayoutTick < 400) keepRunning = true;
  if (settling) keepRunning = true;

  if (!isMidpoint && keepRunning && mirrors.size > 0) {
    if (drewAny || gpuSubmitted) {
      pulseProMotionActivity(now, (actualAt) => {
        if (mirrors.size === 0 || (typeof document !== "undefined" && document.hidden)) return;
        if (getRenderHost().busy()) return;
        runTick(actualAt, true);
      });
    }
    raf = requestAnimationFrame(tick);
  }
}

function attachMirror(
  glass: HTMLElement,
  initialOptics: BackdropMirrorOptics,
  onState: (next: BackdropMirrorState) => void,
): { updateOptics: (next: BackdropMirrorOptics) => void; detach: () => void } {
  const id = `m-${nextMirrorSeq++}`;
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
    id,
    glass,
    wrap,
    surface: getRenderHost().attachSurface(id, canvas, {
      desynchronized: wantsDesynchronizedSurface(),
    }),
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
      getRenderHost().detachSurface(m.id);
      releaseGpuSceneMirror(m.id);
      glass.removeAttribute(MIRROR_ATTR);
      glass.removeAttribute(MIRROR_MODE_ATTR);
      wrap.remove();
      if (mirrors.size === 0) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        wasDrawingPrevTick = false;
        unbindGlobalWatchers();
      }
    },
  };
}

/** Registers a `GlassContainer` union mirror canvas on the active Tier 2 `RenderHost`. */
export function attachUnionBackdropSurface(
  surfaceId: string,
  canvas: HTMLCanvasElement,
  allowOnChromium = false,
): boolean {
  if (!allowOnChromium && detectChromiumSvgBackdrop()) return false;
  return getRenderHost().attachSurface(surfaceId, canvas, {
    desynchronized: wantsDesynchronizedSurface(),
  });
}

/** Detaches a `GlassContainer` union mirror canvas and frees its pooled GPU textures. */
export function detachUnionBackdropSurface(surfaceId: string, allowOnChromium = false): void {
  if (!allowOnChromium && detectChromiumSvgBackdrop()) return;
  getRenderHost().detachSurface(surfaceId);
}

/** Subscribes a `GlassContainer` to render-host ready/fallback/reset and visibility recovery. */
export function onUnionRenderHostReset(
  listener: () => void,
  allowOnChromium = false,
): () => void {
  if (!allowOnChromium && detectChromiumSvgBackdrop()) return () => {};
  unionRecoveryListeners.add(listener);
  const unsubHost = getRenderHost().onReset(listener);
  return () => {
    unionRecoveryListeners.delete(listener);
    unsubHost();
  };
}

/**
 * Renders a GPU-refracted multi-capsule (1..8 shapes) backdrop into an attached
 * `GlassContainer` union surface through `RenderHost` (runs inside the worker when active,
 * or the main-thread `LocalRenderHost` on iOS 16 / fallback).
 */
export function renderUnionCapsulesBackdropMirror(
  surfaceId: string,
  containerEl: HTMLElement,
  backingCanvas: HTMLCanvasElement,
  w: number,
  h: number,
  capsules: readonly UnionCapsule[],
  mergeK: number,
  optics: BackdropMirrorOptics,
  onAsyncLoad: () => void,
  onOutcome?: (ok: boolean) => void,
  allowOnChromium = false,
): boolean {
  if ((!allowOnChromium && detectChromiumSvgBackdrop()) || capsules.length === 0) {
    onOutcome?.(false);
    return false;
  }
  const host = getRenderHost();
  if (host.pending()) {
    // Host is still warming up: `onUnionRenderHostReset` will trigger a repaint on ready/fallback.
    return false;
  }
  const backingCtx = backingCanvas.getContext("2d");
  if (!host.lensReady() || !backingCtx) {
    onOutcome?.(false);
    return false;
  }
  if (!(w > 2 && h > 2) || !canMirrorBackdrop(w, h)) {
    onOutcome?.(false);
    return false;
  }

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
  if (!painted.painted) {
    onOutcome?.(false);
    return false;
  }

  let minR = Infinity;
  for (const c of capsules) minR = Math.min(minR, c.r, c.hw, c.hh);
  const sourceSig = painted.isLive ? "" : `${painted.sourceKey}|e:${sceneMutationEpoch}`;
  let syncOk = false;
  host.renderUnion(
    surfaceId,
    backingCanvas,
    capsules,
    mergeK,
    {
      widthCss: w,
      heightCss: h,
      radiusCss: minR,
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
    },
    sourceSig,
    (outcome) => {
      syncOk = outcome === "ok";
      onOutcome?.(syncOk);
    },
  );
  return syncOk;
}

/**
 * Legacy 2-capsule direct canvas helper (retained for backwards compatibility).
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

  const unionKey = `union-${containerEl.id || "default"}`;
  const sourceSig = painted.isLive ? "" : `${painted.sourceKey}|e:${sceneMutationEpoch}`;
  const outcome = renderer.renderUnion(
    backingCanvas,
    destCanvas,
    destCtx,
    a,
    b,
    mergeK,
    {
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
    },
    unionKey,
    sourceSig,
  );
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
  allowOnChromium = false,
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
    if (!el || !eligible || (!allowOnChromium && detectChromiumSvgBackdrop())) return;
    const handle = attachMirror(el, opticsRef.current, setState);
    handleRef.current = handle;
    return () => {
      handle.detach();
      handleRef.current = null;
      setState({ active: false, needsSvgFilter: false });
    };
  }, [elRef, eligible, allowOnChromium]);

  useEffect(() => {
    handleRef.current?.updateOptics(optics);
  }, [optics]);

  return eligible ? state : { active: false, needsSvgFilter: false };
}

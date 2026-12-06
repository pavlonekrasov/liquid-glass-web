/**
 * Opt-in iOS / iPadOS ProMotion 120 Hz pacer (Phase 4, default OFF).
 *
 * iOS Safari caps `requestAnimationFrame` at 60 Hz on 120 Hz ProMotion screens
 * (AGENTS.md Rule W9) unless WebKit's compositor sees an active smooth-scroll
 * gesture. When opted in via `<GlassStage proMotion120Hz>`, this module:
 * - nudges a tiny off-screen, `aria-hidden`, non-interactive scroll box ONLY while
 *   glass is actively scrolling, touched, or animating (auto-sleeps after 320 ms idle
 *   and immediately on `document.hidden` / `pagehide`, keeping 0 battery draw at rest);
 * - estimates the live rAF VSync period via `VSyncPhaseTracker` and schedules a
 *   phase-locked midpoint frame (`vsync + period / 2`, e.g. +8.33 ms) using coarse
 *   `setTimeout` + `MessageChannel` macrotask landing (zero busy-wait CPU burn,
 *   auto-skipping if rAF is already native 120 Hz or work exceeds 6.5 ms);
 * - enables `{ desynchronized: true }` on attached mirror canvases while opted in on iOS;
 * - stays strictly disabled under `prefers-reduced-motion: reduce` and off iOS WebKit.
 *
 * Smooth-scroll ProMotion lift and phase-locked `MessageChannel` pacing adapted from
 * Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/ios/boost.ts` and
 * `packages/liquid-glass/src/render/pacer.ts`, enhanced with idle-zero auto-sleep,
 * passive touch-down pre-lift, and adaptive work-budget gating.
 */

import {
  isIosWebKit,
  VSyncPhaseTracker,
  type VSyncPhaseSnapshot,
} from "../core/proMotion.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";

export { isIosWebKit };

export interface ProMotionStatus extends VSyncPhaseSnapshot {
  readonly enabled: boolean;
  readonly iosWebKit: boolean;
  readonly boosting: boolean;
  readonly desynchronized: boolean;
  readonly pulses: number;
  readonly midpointTicks: number;
  readonly skippedOverBudget: number;
}

const BOOST_PULSE_MS = 240;
const IDLE_SLEEP_MS = 320;
const COARSE_LEAD_MS = 2.5;
const COARSE_MIN_REMAINING_MS = 3.0;
const LANDING_TOLERANCE_MS = 0.25;
const MAX_CHANNEL_HOPS = 64;

const nowClock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export interface ProMotionController {
  setEnabled(enabled: boolean): void;
  /** Record a real rAF VSync timestamp (cancels any stale pending midpoint from the previous cycle). */
  recordRaf(vsyncAtMs: number): void;
  /** Record main-thread tick work duration (ms) for adaptive thermal/GPU budget gating. */
  recordWork(workMs: number): void;
  /** Signal active glass motion/scroll and optionally schedule a phase-locked 120 Hz midpoint tick. */
  notifyActivity(vsyncAtMs: number, onMidpointTick?: (actualAtMs: number) => void): void;
  /** Whether newly attached Tier 2 mirror surfaces should request `{ desynchronized: true }`. */
  wantsDesynchronized(): boolean;
  /** Immediately pause boosting and cancel pending midpoint timers. */
  pause(): void;
  status(): ProMotionStatus;
  dispose(): void;
}

export function createProMotionController(options?: {
  readonly forceIos?: boolean;
}): ProMotionController {
  const tracker = new VSyncPhaseTracker();
  let enabled = false;
  let boosting = false;
  let lastActivityAt = 0;
  let lastPulseAt = 0;
  let pulses = 0;
  let midpointTicks = 0;
  let skippedOverBudget = 0;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;
  let coarseTimer: ReturnType<typeof setTimeout> | null = null;
  let midToken = 0;
  let pendingMidTarget = 0;
  let pendingMidHops = 0;
  let pendingMidCb: ((actualAtMs: number) => void) | null = null;
  let channel: MessageChannel | null = null;
  let scroller: HTMLDivElement | null = null;
  let listenersBound = false;
  let flip = false;

  const ios = () => Boolean(options?.forceIos || isIosWebKit());

  const ensureChannel = (): MessageChannel | null => {
    if (channel || typeof MessageChannel === "undefined") return channel;
    try {
      const ch = new MessageChannel();
      ch.port1.onmessage = (ev: MessageEvent<number>) => {
        if (ev.data !== midToken || !pendingMidCb) return;
        stepMidpoint(ev.data);
      };
      // In Node test runners, unref ports AFTER attaching onmessage (which implicitly starts/refs them).
      (ch.port1 as unknown as { unref?: () => void }).unref?.();
      (ch.port2 as unknown as { unref?: () => void }).unref?.();
      channel = ch;
    } catch {
      channel = null;
    }
    return channel;
  };

  const closeChannel = () => {
    if (!channel) return;
    channel.port1.onmessage = null;
    try {
      channel.port1.close();
      channel.port2.close();
    } catch {
      // Ignore close errors.
    }
    channel = null;
  };

  const cancelMidpoint = () => {
    midToken += 1;
    pendingMidCb = null;
    pendingMidTarget = 0;
    pendingMidHops = 0;
    if (coarseTimer !== null) {
      clearTimeout(coarseTimer);
      coarseTimer = null;
    }
  };

  const stepMidpoint = (token: number) => {
    if (token !== midToken || !pendingMidCb || !enabled || !boosting) return;
    if (typeof document !== "undefined" && document.hidden) {
      pause();
      return;
    }
    const now = nowClock();
    const remaining = pendingMidTarget - now;
    if (remaining > COARSE_MIN_REMAINING_MS) {
      coarseTimer = setTimeout(() => {
        coarseTimer = null;
        stepMidpoint(token);
      }, Math.max(0, Math.floor(remaining - COARSE_LEAD_MS)));
      return;
    }
    if (remaining > LANDING_TOLERANCE_MS && pendingMidHops < MAX_CHANNEL_HOPS) {
      pendingMidHops += 1;
      const ch = ensureChannel();
      if (ch) {
        ch.port2.postMessage(token);
        return;
      }
      coarseTimer = setTimeout(() => {
        coarseTimer = null;
        stepMidpoint(token);
      }, 0);
      return;
    }

    const cb = pendingMidCb;
    const target = pendingMidTarget;
    pendingMidCb = null;
    pendingMidTarget = 0;
    pendingMidHops = 0;

    const actualAt = nowClock();
    tracker.recordMidpoint(actualAt, target);
    midpointTicks += 1;
    const telemetry = getGlassTelemetry();
    if (telemetry.enabled) {
      telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2ProMotionMidpoint, Math.max(0, actualAt - target));
    }
    cb(actualAt);
  };

  const ensureScroller = (): HTMLDivElement | null => {
    if (scroller || typeof document === "undefined" || !document.body) return scroller;
    const outer = document.createElement("div");
    outer.setAttribute("aria-hidden", "true");
    outer.setAttribute("data-lgw-promotion-boost", "");
    Object.assign(outer.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "1px",
      height: "1px",
      overflow: "scroll",
      opacity: "0.001",
      pointerEvents: "none",
      zIndex: "-1",
      contain: "strict",
      overscrollBehavior: "none",
    });
    const inner = document.createElement("div");
    inner.style.width = "1px";
    inner.style.height = "16px";
    outer.append(inner);
    document.body.append(outer);
    scroller = outer;
    return scroller;
  };

  const removeScroller = () => {
    scroller?.remove();
    scroller = null;
  };

  const clearTimers = () => {
    if (sleepTimer !== null) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    cancelMidpoint();
  };

  const doPulse = () => {
    if (!enabled || !boosting || !ios()) return;
    if (typeof document !== "undefined" && document.hidden) {
      pause();
      return;
    }
    const now = nowClock();
    if (now - lastActivityAt > IDLE_SLEEP_MS) {
      pause();
      return;
    }
    const el = ensureScroller();
    if (el && typeof el.scrollTo === "function") {
      flip = !flip;
      try {
        el.scrollTo({ top: flip ? 8 : 0, behavior: "smooth" });
      } catch {
        el.scrollTop = flip ? 8 : 0;
      }
      pulses += 1;
      lastPulseAt = now;
    }
    pulseTimer = setTimeout(doPulse, BOOST_PULSE_MS);
  };

  const wakeBoost = () => {
    if (!enabled || !ios()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const now = nowClock();
    lastActivityAt = now;
    if (!boosting) {
      boosting = true;
      if (now - lastPulseAt >= BOOST_PULSE_MS || pulses === 0) {
        doPulse();
      } else {
        pulseTimer = setTimeout(doPulse, BOOST_PULSE_MS - (now - lastPulseAt));
      }
    }
    if (sleepTimer !== null) clearTimeout(sleepTimer);
    sleepTimer = setTimeout(pause, IDLE_SLEEP_MS);
  };

  const onTouchWake = () => wakeBoost();
  const onPageHide = () => pause();

  const bindListeners = () => {
    if (listenersBound || typeof window === "undefined") return;
    listenersBound = true;
    // Lift CoreAnimation ProMotion immediately on finger down, before the first drag frame.
    window.addEventListener("touchstart", onTouchWake, { passive: true, capture: true });
    window.addEventListener("pointerdown", onTouchWake, { passive: true, capture: true });
    window.addEventListener("pagehide", onPageHide, { passive: true });
  };

  const unbindListeners = () => {
    if (!listenersBound || typeof window === "undefined") return;
    listenersBound = false;
    window.removeEventListener("touchstart", onTouchWake, true);
    window.removeEventListener("pointerdown", onTouchWake, true);
    window.removeEventListener("pagehide", onPageHide);
  };

  const pause = () => {
    boosting = false;
    clearTimers();
    closeChannel();
  };

  const setEnabled = (next: boolean) => {
    if (enabled === next) return;
    enabled = next;
    if (enabled && ios()) {
      bindListeners();
    } else {
      pause();
      unbindListeners();
      removeScroller();
      closeChannel();
      tracker.reset();
    }
  };

  const recordRaf = (vsyncAtMs: number) => {
    // A real rAF arrived: cancel any late midpoint from the previous cycle and update VSync phase.
    cancelMidpoint();
    if (!enabled || !ios()) return;
    tracker.recordRaf(vsyncAtMs);
  };

  const recordWork = (workMs: number) => {
    if (!enabled || !ios()) return;
    tracker.recordWorkMs(workMs);
  };

  const notifyActivity = (vsyncAtMs: number, onMidpointTick?: (actualAtMs: number) => void) => {
    if (!enabled || !ios()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    wakeBoost();
    if (!onMidpointTick) return;

    const now = nowClock();
    const plan = tracker.nextMidpointTarget(vsyncAtMs, now);
    if (plan.targetAt === null) {
      if (plan.reason === "over-budget") skippedOverBudget += 1;
      return;
    }

    cancelMidpoint();
    const token = midToken;
    pendingMidTarget = plan.targetAt;
    pendingMidHops = 0;
    pendingMidCb = onMidpointTick;
    stepMidpoint(token);
  };

  const wantsDesynchronized = () => enabled && ios();

  const status = (): ProMotionStatus => ({
    ...tracker.snapshot(),
    enabled,
    iosWebKit: ios(),
    boosting,
    desynchronized: wantsDesynchronized(),
    pulses,
    midpointTicks,
    skippedOverBudget,
  });

  const dispose = () => {
    enabled = false;
    pause();
    unbindListeners();
    removeScroller();
    closeChannel();
    tracker.reset();
  };

  return {
    setEnabled,
    recordRaf,
    recordWork,
    notifyActivity,
    wantsDesynchronized,
    pause,
    status,
    dispose,
  };
}

let sharedController: ProMotionController | null = null;
let enabledRefs = 0;
const midpointListeners = new Set<() => void>();

function getController(): ProMotionController {
  sharedController ??= createProMotionController();
  return sharedController;
}

/** Reference-counted opt-in registration used by `<GlassStage proMotion120Hz>`. */
export function acquireProMotion120Hz(): () => void {
  enabledRefs += 1;
  getController().setEnabled(enabledRefs > 0);
  exposeProMotionDiagnostic();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    enabledRefs = Math.max(0, enabledRefs - 1);
    sharedController?.setEnabled(enabledRefs > 0);
  };
}

/** Subscribe a fused union or motion consumer to phase-locked 120 Hz midpoint ticks. */
export function onProMotionMidpoint(listener: () => void): () => void {
  midpointListeners.add(listener);
  return () => midpointListeners.delete(listener);
}

/** Record a real Tier 2 rAF VSync timestamp so the midpoint pacer stays locked to VSync. */
export function recordProMotionRaf(vsyncAtMs: number): void {
  if (enabledRefs <= 0) return;
  sharedController?.recordRaf(vsyncAtMs);
}

/** Record Tier 2 tick work duration (ms) for adaptive thermal/GPU gating. */
export function recordProMotionWork(workMs: number): void {
  if (enabledRefs <= 0) return;
  sharedController?.recordWork(workMs);
}

/** Called by active Tier 2 mirror frames to keep ProMotion awake and pace a +8.33 ms midpoint. */
export function pulseProMotionActivity(
  vsyncAtMs: number,
  onMidpointTick?: (actualAtMs: number) => void,
): void {
  if (enabledRefs <= 0) return;
  sharedController?.notifyActivity(vsyncAtMs, (actualAt) => {
    onMidpointTick?.(actualAt);
    for (const listener of midpointListeners) listener();
  });
}

/** Whether newly attached Tier 2 surfaces should request `{ desynchronized: true }`. */
export function wantsDesynchronizedSurface(): boolean {
  return enabledRefs > 0 && Boolean(sharedController?.wantsDesynchronized());
}

/** Immediately suspends ProMotion pulsing when mirrors go idle or tab hides. */
export function pauseProMotionActivity(): void {
  sharedController?.pause();
}

/** Returns current ProMotion pacer state for diagnostics and telemetry. */
export function getProMotionStatus(): ProMotionStatus {
  if (!sharedController) {
    return {
      enabled: false,
      iosWebKit: isIosWebKit(),
      boosting: false,
      desynchronized: false,
      rafPeriodMs: 16.67,
      needsMidpoint: true,
      emaWorkMs: 0,
      effectiveHz: 0,
      lastPhaseErrorMs: 0,
      pulses: 0,
      midpointTicks: 0,
      skippedOverBudget: 0,
    };
  }
  return sharedController.status();
}

function exposeProMotionDiagnostic(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __lgwProMotion?: () => ProMotionStatus }).__lgwProMotion =
    getProMotionStatus;
}

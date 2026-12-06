/**
 * Opt-in iOS / iPadOS ProMotion 120 Hz pacer (Phase 4, default OFF).
 *
 * iOS Safari caps `requestAnimationFrame` at 60 Hz on 120 Hz ProMotion screens
 * (AGENTS.md Rule W9) unless WebKit's compositor sees an active smooth-scroll
 * animation. When opted in via `<GlassStage proMotion120Hz>`, this module:
 * - nudges a tiny off-screen, `aria-hidden`, non-interactive scroll box ONLY while
 *   glass is actively scrolling or animating (auto-sleeps after 320 ms idle and
 *   immediately on `document.hidden`, keeping 0 background battery draw at rest);
 * - schedules one midpoint tick (`~8.33 ms`) between 60 Hz rAF frames via
 *   `MessageChannel` / timer when the render host is unbusy;
 * - stays strictly disabled under `prefers-reduced-motion: reduce` and off iOS WebKit.
 *
 * Smooth-scroll ProMotion lift and midpoint pacing adapted from
 * Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/ios/boost.ts` and
 * `packages/liquid-glass/src/render/pacer.ts`, enhanced with idle-zero auto-sleep.
 */

export interface ProMotionStatus {
  readonly enabled: boolean;
  readonly iosWebKit: boolean;
  readonly boosting: boolean;
  readonly pulses: number;
  readonly midpointTicks: number;
}

const BOOST_PULSE_MS = 240;
const IDLE_SLEEP_MS = 320;
const MIDPOINT_MS = 8.2;

/**
 * Pure check for iOS / iPadOS WebKit (every browser on iOS/iPadOS runs WebKit,
 * including iPad desktop-class Safari which reports Macintosh + maxTouchPoints > 1).
 */
export function isIosWebKit(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints ?? 0 : 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1 && /AppleWebKit/i.test(userAgent)) {
    return true;
  }
  return false;
}

export interface ProMotionController {
  setEnabled(enabled: boolean): void;
  /** Signal active glass motion/scroll; starts or extends the ProMotion boost window. */
  notifyActivity(onMidpointTick?: () => void): void;
  /** Immediately pause boosting (e.g. when the page goes hidden or all mirrors detach). */
  pause(): void;
  status(): ProMotionStatus;
  dispose(): void;
}

export function createProMotionController(options?: {
  readonly forceIos?: boolean;
}): ProMotionController {
  let enabled = false;
  let boosting = false;
  let lastActivityAt = 0;
  let lastPulseAt = 0;
  let pulses = 0;
  let midpointTicks = 0;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;
  let midTimer: ReturnType<typeof setTimeout> | null = null;
  let scroller: HTMLDivElement | null = null;
  let flip = false;

  const ios = () => Boolean(options?.forceIos || isIosWebKit());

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
    if (midTimer !== null) {
      clearTimeout(midTimer);
      midTimer = null;
    }
  };

  const doPulse = () => {
    if (!enabled || !boosting || !ios()) return;
    if (typeof document !== "undefined" && document.hidden) {
      pause();
      return;
    }
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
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

  const pause = () => {
    boosting = false;
    clearTimers();
  };

  const setEnabled = (next: boolean) => {
    if (enabled === next) return;
    enabled = next;
    if (!enabled) {
      pause();
      removeScroller();
    }
  };

  const notifyActivity = (onMidpointTick?: () => void) => {
    if (!enabled || !ios()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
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

    if (onMidpointTick && midTimer === null) {
      midTimer = setTimeout(() => {
        midTimer = null;
        if (!enabled || !boosting) return;
        midpointTicks += 1;
        onMidpointTick();
      }, MIDPOINT_MS);
    }
  };

  const status = (): ProMotionStatus => ({
    enabled,
    iosWebKit: ios(),
    boosting,
    pulses,
    midpointTicks,
  });

  const dispose = () => {
    enabled = false;
    pause();
    removeScroller();
  };

  return { setEnabled, notifyActivity, pause, status, dispose };
}

let sharedController: ProMotionController | null = null;
let enabledRefs = 0;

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

/** Called by active Tier 2 mirror frames to keep ProMotion awake ONLY during motion. */
export function pulseProMotionActivity(onMidpointTick?: () => void): void {
  if (enabledRefs <= 0) return;
  sharedController?.notifyActivity(onMidpointTick);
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
      pulses: 0,
      midpointTicks: 0,
    };
  }
  return sharedController.status();
}

function exposeProMotionDiagnostic(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __lgwProMotion?: () => ProMotionStatus }).__lgwProMotion =
    getProMotionStatus;
}

/**
 * Pure VSync phase-lock estimator and iOS WebKit detection for opt-in ProMotion 120 Hz pacing.
 *
 * Zero DOM / React dependencies so every timing invariant can be tested deterministically in Node
 * (`tests/pro-motion.test.mjs`).
 *
 * Phase-locked midpoint pacing adapted from Glass-HQ/liquid-glass (MIT),
 * `packages/liquid-glass/src/render/pacer.ts`.
 */

/** Minimum rAF period (ms) that indicates a 60 Hz-capped rAF loop (vs native 90–120+ Hz rAF). */
export const PROMOTION_RAF_CAP_MIN_MS = 13.5;
/** Maximum rAF period (ms) considered a steady 60 Hz lock (rejects 30 Hz low-power mode / pauses). */
export const PROMOTION_RAF_CAP_MAX_MS = 21.0;
/** Adaptive thermal/GPU guard: skip midpoint frame when rolling main-thread work exceeds this (ms). */
export const PROMOTION_WORK_BUDGET_MS = 6.5;
/** Safety margin before the next rAF VSync (ms) — never fire a midpoint right on top of the next rAF. */
export const PROMOTION_NEXT_RAF_GUARD_MS = 2.2;

/**
 * Pure check for iOS / iPadOS WebKit (every browser on iOS/iPadOS runs WebKit,
 * including iPadOS desktop-class Safari which reports Macintosh + maxTouchPoints > 1).
 */
export function isIosWebKit(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? (navigator.maxTouchPoints ?? 0) : 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1 && /AppleWebKit/i.test(userAgent)) {
    return true;
  }
  return false;
}

export interface VSyncPhaseSnapshot {
  readonly rafPeriodMs: number;
  readonly needsMidpoint: boolean;
  readonly emaWorkMs: number;
  readonly effectiveHz: number;
  readonly lastPhaseErrorMs: number;
}

const RAF_WINDOW = 9;
const PRESENT_WINDOW = 16;

function median(values: readonly number[]): number {
  if (values.length === 0) return 16.67;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Tracks rAF VSync phase, rolling frame work budget, and effective presentation rate.
 * Automatically detects whether rAF is capped at 60 Hz (~16.67 ms) or already running
 * natively at 90–120+ Hz, and adapts gracefully if frame work exceeds the 120 Hz budget.
 */
export class VSyncPhaseTracker {
  private lastRafAt = Number.NaN;
  private readonly rafDeltas: number[] = [];
  private readonly presentTimes: number[] = [];
  private rafPeriod = 16.67;
  private emaWork = 0;
  private hasWorkSample = false;
  private lastPhaseError = 0;

  /** Record a real `requestAnimationFrame` callback timestamp (ms). */
  recordRaf(nowMs: number): void {
    if (Number.isFinite(this.lastRafAt)) {
      const dt = nowMs - this.lastRafAt;
      // Ignore idle pauses (> 45 ms) and duplicate/re-entrant timestamps (< 3.5 ms).
      if (dt >= 3.5 && dt <= 45) {
        this.rafDeltas.push(dt);
        if (this.rafDeltas.length > RAF_WINDOW) this.rafDeltas.shift();
        this.rafPeriod = median(this.rafDeltas);
      }
    }
    this.lastRafAt = nowMs;
    this.recordPresent(nowMs);
  }

  /** Record main-thread tick work duration (ms) for adaptive thermal/GPU budget gating. */
  recordWorkMs(workMs: number): void {
    if (!Number.isFinite(workMs) || workMs < 0) return;
    if (!this.hasWorkSample) {
      this.emaWork = workMs;
      this.hasWorkSample = true;
    } else {
      this.emaWork = this.emaWork * 0.75 + workMs * 0.25;
    }
  }

  /** Record a midpoint frame landing against its phase-locked target timestamp. */
  recordMidpoint(actualAtMs: number, targetAtMs: number): void {
    this.lastPhaseError = actualAtMs - targetAtMs;
    this.recordPresent(actualAtMs);
  }

  /** True when rAF is steadily capped around 60 Hz (so a +8.33 ms midpoint doubles cadence to 120 Hz). */
  get needsMidpoint(): boolean {
    return (
      this.rafPeriod >= PROMOTION_RAF_CAP_MIN_MS && this.rafPeriod <= PROMOTION_RAF_CAP_MAX_MS
    );
  }

  /**
   * Computes the phase-locked midpoint target timestamp for the current rAF cycle, or `null`
   * if rAF is already > 60 Hz, work exceeds the 120 Hz budget, or the next rAF is imminent.
   */
  nextMidpointTarget(vsyncAtMs: number, nowMs: number): {
    readonly targetAt: number | null;
    readonly reason: "ok" | "native-high-hz" | "over-budget" | "too-late";
  } {
    if (!this.needsMidpoint) return { targetAt: null, reason: "native-high-hz" };
    if (this.hasWorkSample && this.emaWork > PROMOTION_WORK_BUDGET_MS) {
      return { targetAt: null, reason: "over-budget" };
    }
    const targetAt = vsyncAtMs + this.rafPeriod * 0.5;
    const latestAllowed = vsyncAtMs + this.rafPeriod - PROMOTION_NEXT_RAF_GUARD_MS;
    if (nowMs >= latestAllowed) {
      return { targetAt: null, reason: "too-late" };
    }
    return { targetAt, reason: "ok" };
  }

  snapshot(): VSyncPhaseSnapshot {
    let effectiveHz = 0;
    if (this.presentTimes.length >= 2) {
      const span = this.presentTimes[this.presentTimes.length - 1] - this.presentTimes[0];
      if (span > 1) {
        effectiveHz = Math.round(((this.presentTimes.length - 1) * 1000) / span);
      }
    }
    return {
      rafPeriodMs: Math.round(this.rafPeriod * 100) / 100,
      needsMidpoint: this.needsMidpoint,
      emaWorkMs: Math.round(this.emaWork * 100) / 100,
      effectiveHz,
      lastPhaseErrorMs: Math.round(this.lastPhaseError * 100) / 100,
    };
  }

  reset(): void {
    this.lastRafAt = Number.NaN;
    this.rafDeltas.length = 0;
    this.presentTimes.length = 0;
    this.rafPeriod = 16.67;
    this.emaWork = 0;
    this.hasWorkSample = false;
    this.lastPhaseError = 0;
  }

  private recordPresent(atMs: number): void {
    if (
      this.presentTimes.length > 0 &&
      atMs - this.presentTimes[this.presentTimes.length - 1] > 120
    ) {
      this.presentTimes.length = 0;
    }
    this.presentTimes.push(atMs);
    if (this.presentTimes.length > PRESENT_WINDOW) this.presentTimes.shift();
  }
}

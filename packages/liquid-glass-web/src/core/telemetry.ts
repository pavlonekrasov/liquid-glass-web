/* ===========================================================================
   Zero-Overhead Unified Rendering Telemetry (Tiers 0, 1, 2, 3).

   Design adapted from Glass-HQ/liquid-glass (MIT)
   `packages/liquid-glass/src/scene/telemetry.ts`:
   - When disabled (default), every `tick()` / `time()` call costs one boolean
     property check with zero allocations and zero timers.
   - Tracks per-stage counts & milliseconds across all 4 rendering tiers, plus
     cumulative lifetime counters for automated benchmark verification gates.
   =========================================================================== */

export interface GlassTelemetryEntry {
  readonly count: number;
  readonly ms: number;
}

export type GlassTelemetryCounters = Readonly<Record<string, GlassTelemetryEntry>>;

export interface GlassTelemetryReport {
  readonly at: number;
  readonly intervalMs: number;
  readonly counters: GlassTelemetryCounters;
}

export const GLASS_TELEMETRY_COUNTER = {
  tier0Frame: "tier0.frame",
  tier0Draw: "tier0.draw",
  tier1Bake: "tier1.bake",
  tier1CacheHit: "tier1.cacheHit",
  tier1CacheMiss: "tier1.cacheMiss",
  tier2Frame: "tier2.frame",
  tier2Paint: "tier2.paint",
  tier2Frost: "tier2.frost",
  tier2FrostHit: "tier2.frostHit",
  tier2Glass: "tier2.glass",
  tier2Copy: "tier2.copy",
  tier2Surfaces: "tier2.surfaces",
  tier2Skipped: "tier2.skipped",
  tier2Kpx: "tier2.kpx",
  tier2GlResize: "tier2.glResize",
  /** Tier 2 GPU scene: full DOM walks of a stage scene (count) and their main-thread ms. */
  tier2Capture: "tier2.capture",
  /** Tier 2 GPU scene: mirror backdrops repainted from the retained display list. */
  tier2SceneDraw: "tier2.sceneDraw",
  /** Tier 2 GPU scene: bitmaps rasterised and uploaded to the atlas. */
  tier2AtlasUpload: "tier2.atlasUpload",
  /** Phase 4 opt-in ProMotion: midpoint frames paced between 60 Hz iOS rAF ticks. */
  tier2ProMotionMidpoint: "tier2.proMotionMidpoint",
  frameGap: "frame.gap",
} as const;

export const FRAME_GAP_THRESHOLD_MS = 20;

export interface GlassTelemetry {
  readonly enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  tick: (name: string, ms?: number, count?: number) => void;
  time: <T>(name: string, run: () => T) => T;
  merge: (incoming: GlassTelemetryCounters, prefix?: string) => void;
  mark: (name: string) => void;
  /** Returns a point-in-time snapshot of cumulative counters since creation or reset(). */
  snapshot: () => GlassTelemetryCounters;
  reset: () => void;
  subscribe: (listener: (report: GlassTelemetryReport) => void) => () => void;
}

interface MutableCounter {
  count: number;
  ms: number;
}

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function createGlassTelemetry(options?: {
  readonly enabled?: boolean;
  readonly reportEveryMs?: number;
}): GlassTelemetry {
  const reportEveryMs = Math.max(50, options?.reportEveryMs ?? 1000);
  const listeners = new Set<(report: GlassTelemetryReport) => void>();
  const marks = new Set<string>();
  let enabled = Boolean(options?.enabled);
  let intervalCounters = new Map<string, MutableCounter>();
  let totalCounters = new Map<string, MutableCounter>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastReportAt = nowMs();

  const add = (map: Map<string, MutableCounter>, name: string, count: number, ms: number) => {
    const existing = map.get(name);
    if (existing) {
      existing.count += count;
      existing.ms += ms;
    } else {
      map.set(name, { count, ms });
    }
  };

  const emitReport = () => {
    const at = nowMs();
    const out: Record<string, GlassTelemetryEntry> = {};
    for (const [k, v] of intervalCounters) {
      out[k] = { count: v.count, ms: +v.ms.toFixed(3) };
    }
    intervalCounters = new Map();
    const report: GlassTelemetryReport = {
      at,
      intervalMs: Math.max(0, +(at - lastReportAt).toFixed(2)),
      counters: out,
    };
    lastReportAt = at;
    for (const listener of listeners) listener(report);
  };

  const syncTimer = () => {
    const want = enabled && listeners.size > 0;
    if (want && timer === undefined) {
      intervalCounters = new Map();
      lastReportAt = nowMs();
      timer = setInterval(emitReport, reportEveryMs);
    } else if (!want && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  return {
    get enabled() {
      return enabled;
    },
    setEnabled(next: boolean) {
      if (enabled === next) return;
      enabled = next;
      syncTimer();
    },
    tick(name: string, ms = 0, count = 1) {
      if (!enabled) return;
      add(intervalCounters, name, count, ms);
      add(totalCounters, name, count, ms);
    },
    time<T>(name: string, run: () => T): T {
      if (!enabled) return run();
      const t0 = nowMs();
      try {
        return run();
      } finally {
        const dt = nowMs() - t0;
        add(intervalCounters, name, 1, dt);
        add(totalCounters, name, 1, dt);
      }
    },
    merge(incoming: GlassTelemetryCounters, prefix = "") {
      if (!enabled) return;
      for (const name of Object.keys(incoming)) {
        const entry = incoming[name];
        if (!entry) continue;
        const full = prefix && !name.startsWith(prefix) ? `${prefix}${name}` : name;
        add(intervalCounters, full, entry.count, entry.ms);
        add(totalCounters, full, entry.count, entry.ms);
      }
    },
    mark(name: string) {
      if (marks.has(name) || typeof performance === "undefined" || !performance.mark) return;
      marks.add(name);
      try {
        performance.mark(name, { detail: { source: "liquid-glass-web" } });
      } catch {
        try {
          performance.mark(name);
        } catch {
          // Ignore environments without User Timing marks
        }
      }
    },
    snapshot() {
      const out: Record<string, GlassTelemetryEntry> = {};
      for (const [k, v] of totalCounters) {
        out[k] = { count: v.count, ms: +v.ms.toFixed(3) };
      }
      return out;
    },
    reset() {
      intervalCounters = new Map();
      totalCounters = new Map();
      lastReportAt = nowMs();
    },
    subscribe(listener) {
      listeners.add(listener);
      syncTimer();
      return () => {
        listeners.delete(listener);
        syncTimer();
      };
    },
  };
}

let sharedTelemetry: GlassTelemetry | null = null;

/** Returns the shared library telemetry instance (disabled by default for zero overhead). */
export function getGlassTelemetry(): GlassTelemetry {
  if (!sharedTelemetry) {
    sharedTelemetry = createGlassTelemetry({ enabled: false, reportEveryMs: 500 });
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__lgwTelemetry = sharedTelemetry;
    }
  }
  return sharedTelemetry;
}

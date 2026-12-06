/* Springs are returned as { stiffness, damping, mass } with no `duration` or `bounce`
   key: motion treats `duration` as the total time and ignores stiffness and damping. */

export interface GlassSpringConfig {
  readonly type: "spring";
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export interface GlassDeformationProfile {
  /** Scale while pressed (e.g. 0.945 for a small thumb, 0.988 for a wide bar). */
  readonly pressScale: number;
  /** Maximum stretch along the travel axis (kept below 0.10). */
  readonly maxVelocityStretch: number;
  /** Cross-axis volume conservation ratio (stretchY = 1 - stretch * crossAxisRatio). */
  readonly crossAxisRatio: number;
  /** Refraction gain while pressed (1.0 when disabled). */
  readonly pressOpticalGain: number;
  /** Blur radius in px of the touch highlight. */
  readonly touchGlowRadius: number;
}

export type InteractionSource = "pointer" | "keyboard" | "programmatic";
export type GlassTransitionMode = "instant" | "reduced" | "snappy-no-loupe" | "full-liquid";

/** SwiftUI-aligned Liquid Glass spring characters. */
export type GlassMotionPreset = "snappy" | "smooth" | "bouncy";

/** Parametric SwiftUI spring and gelatinous deformation tuning. */
export interface GlassMotionConfig {
  /** Spring character: "snappy" (default), "smooth" (no overshoot), or "bouncy" (playful liquid). */
  readonly preset?: GlassMotionPreset;
  /** Base spring settling time in seconds (0.20..0.70, default 0.36 for snappy). */
  readonly response?: number;
  /** Drag/loupe/merge release bounce (0..0.45, default 0.14 for snappy; keyboard stays critically damped). */
  readonly bounce?: number;
  /** Gelatinous stretch and press-pull multiplier (0..1.5, default 1.0; 0 disables stretch/pull). */
  readonly elasticity?: number;
}

export interface GlassSpringSet {
  readonly micro: GlassSpringConfig;
  readonly snappy: GlassSpringConfig;
  readonly interactive: GlassSpringConfig;
  readonly loupeLift: GlassSpringConfig;
  readonly loupeSettle: GlassSpringConfig;
  readonly morph: GlassSpringConfig;
}

export interface ResolvedGlassMotion {
  readonly preset: GlassMotionPreset;
  readonly response: number;
  readonly bounce: number;
  readonly elasticity: number;
  readonly springs: GlassSpringSet;
}

export interface GlassPullDeformation {
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
  readonly sy: number;
}

export const GLASS_MOTION_PRESETS: Readonly<
  Record<
    GlassMotionPreset,
    { readonly response: number; readonly bounce: number; readonly elasticity: number }
  >
> = {
  snappy: { response: 0.36, bounce: 0.14, elasticity: 1.0 },
  smooth: { response: 0.44, bounce: 0.0, elasticity: 0.6 },
  bouncy: { response: 0.42, bounce: 0.28, elasticity: 1.35 },
};

export const clamp01 = (v: number): number =>
  Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Converts SwiftUI's Spring(duration:bounce:) into stiffness and damping with mass 1. */
export function springFromDurationBounce(responseSec: number, bounce = 0): GlassSpringConfig {
  const safeResponse = Number.isFinite(responseSec) ? responseSec : 0.36;
  const safeBounce = Number.isFinite(bounce) ? bounce : 0;
  const response = Math.max(0.08, Math.min(1.5, safeResponse));
  const clampedBounce = Math.max(-0.35, Math.min(0.45, safeBounce));
  const omega0 = (2 * Math.PI) / response;
  const zeta = clampedBounce >= 0 ? 1 - clampedBounce : 1 / (1 + clampedBounce);
  const stiffness = omega0 * omega0;
  const damping = 2 * zeta * omega0;
  return {
    type: "spring",
    stiffness: Number(stiffness.toFixed(2)),
    damping: Number(damping.toFixed(2)),
    mass: 1,
  };
}

/** Computes analytical damping ratio zeta = c / (2 * sqrt(k * m)). */
export function springDampingRatio(spring: {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass?: number;
}): number {
  const m = spring.mass ?? 1;
  return spring.damping / (2 * Math.sqrt(spring.stiffness * m));
}

/** Spring presets (settle in roughly 200 to 480 ms). */
export const GLASS_SPRINGS = {
  /** Press, hover release and touch highlight (response 0.22s, critically damped). */
  micro: springFromDurationBounce(0.22, 0.0),
  /** Taps, switch toggles and slider detents (response 0.36s, critically damped). */
  snappy: springFromDurationBounce(0.36, 0.0),
  /** Drag release with momentum (response 0.42s, bounce 0.14). */
  interactive: springFromDurationBounce(0.42, 0.14),
  /** Loupe lift on press or scrub (response 0.34s, bounce 0.18). */
  loupeLift: springFromDurationBounce(0.34, 0.18),
  /** Loupe settling back to rest (response 0.38s, bounce 0.08). */
  loupeSettle: springFromDurationBounce(0.38, 0.08),
  /** Merging and separating inside a GlassContainer (response 0.48s, bounce 0.10). */
  morph: springFromDurationBounce(0.48, 0.1),
} as const;

export const GLASS_PHYSICS = {
  rubberbandCoeff: 0.36,
  tabRubberbandDim: 10,
  controlRubberbandDim: 10,
  flickDeceleration: 0.985,
  maxReleaseVelocity: 1800,
  pressOpticalGain: 1.12,
  sminMergeRadiusPx: 22,
} as const;

/** Stretch scaled by size: small thumbs flex more, wide bars stay steady (under 10%). */
export function glassDeformationForSize(
  widthPx: number,
  heightPx: number,
  pressCompression = true,
): GlassDeformationProfile {
  const characteristic = Math.sqrt(Math.max(1, widthPx) * Math.max(1, heightPx));
  const sizeNorm = clamp01((characteristic - 28) / (180 - 28));
  const ease = smoothstep(0, 1, sizeNorm);

  return {
    pressScale: Number((0.945 + ease * (0.988 - 0.945)).toFixed(4)),
    maxVelocityStretch: Number((0.085 - ease * (0.085 - 0.015)).toFixed(4)),
    crossAxisRatio: 0.48,
    pressOpticalGain: pressCompression ? GLASS_PHYSICS.pressOpticalGain : 1.0,
    touchGlowRadius: Number(Math.max(34, Math.min(92, characteristic * 1.15)).toFixed(1)),
  };
}

/** Rubber-banding past the drag bounds. */
export function rubberband(
  overshootPx: number,
  dimensionPx: number = GLASS_PHYSICS.tabRubberbandDim,
  coeff: number = GLASS_PHYSICS.rubberbandCoeff,
): number {
  if (
    !Number.isFinite(overshootPx) ||
    !Number.isFinite(dimensionPx) ||
    !Number.isFinite(coeff) ||
    overshootPx === 0 ||
    dimensionPx <= 0 ||
    coeff <= 0
  ) {
    return 0;
  }
  const sign = Math.sign(overshootPx);
  const mag = Math.abs(overshootPx);
  return (sign * (mag * dimensionPx * coeff)) / (dimensionPx + coeff * mag);
}

/** Projected momentum distance in px. */
export function projectMomentum(
  velocityPxPerSec: number,
  decelerationRate: number = GLASS_PHYSICS.flickDeceleration,
): number {
  if (!Number.isFinite(velocityPxPerSec)) return 0;
  const safeDecel = Number.isFinite(decelerationRate)
    ? decelerationRate
    : GLASS_PHYSICS.flickDeceleration;
  const decel = Math.max(0.5, Math.min(0.998, safeDecel));
  return ((velocityPxPerSec / 1000) * decel) / (1 - decel);
}

/** Maps pointer velocity (px/ms) into bounded travel-axis stretch [0, maxStretch]. */
export function velocityStretch(velocityPxPerMs: number, maxStretch: number): number {
  if (!Number.isFinite(velocityPxPerMs) || !Number.isFinite(maxStretch) || maxStretch <= 0) return 0;
  return maxStretch * Math.tanh(Math.abs(velocityPxPerMs) * 0.72);
}

/** Bell curve over flight progress: 0 at both ends, 1 at the midpoint. */
export function tapFlightBell(progress: number, exponent = 0.85): number {
  if (!Number.isFinite(progress)) return 0;
  const p = clamp01(progress);
  if (p <= 0 || p >= 1) return 0;
  const exp = Number.isFinite(exponent) ? exponent : 0.85;
  return Math.pow(Math.sin(Math.PI * p), exp);
}

/**
 * Motion policy for prefers-reduced-motion and keyboard input. Reduce Motion gets "reduced",
 * not "instant": the HIG asks to tighten springs and drop bounce, zoom and depth, not to delete
 * the transition. Lift, press and stretch snap; position still moves on the critically damped spring.
 */
export function resolveGlassTransitionMode(
  source: InteractionSource,
  reducedMotion: boolean,
): GlassTransitionMode {
  if (reducedMotion) return "reduced";
  if (source === "keyboard") return "snappy-no-loupe";
  return "full-liquid";
}

const clampMotion = (v: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

const MOTION_CACHE_LIMIT = 64;
const motionCache = new Map<string, ResolvedGlassMotion>();

/**
 * Resolves a SwiftUI motion preset and optional overrides into physics springs and elasticity.
 * Returns canonical referentially-stable objects for identical resolved values so inline
 * `motion={{ preset: "bouncy" }}` JSX props never cancel mid-flight springs on parent re-renders.
 */
export function resolveGlassMotion(
  motion?: GlassMotionConfig,
  base?: ResolvedGlassMotion,
): ResolvedGlassMotion {
  if (!motion && base) return base;
  const candidatePreset = motion?.preset ?? base?.preset ?? "snappy";
  const preset: GlassMotionPreset =
    candidatePreset === "snappy" || candidatePreset === "smooth" || candidatePreset === "bouncy"
      ? candidatePreset
      : "snappy";
  const seed =
    motion?.preset !== undefined && motion.preset !== base?.preset
      ? GLASS_MOTION_PRESETS[preset]
      : (base ?? GLASS_MOTION_PRESETS[preset]);

  const response = clampMotion(motion?.response ?? seed.response, 0.2, 0.7, seed.response);
  const bounce = clampMotion(motion?.bounce ?? seed.bounce, 0, 0.45, seed.bounce);
  const elasticity = clampMotion(motion?.elasticity ?? seed.elasticity, 0, 1.5, seed.elasticity);

  if (
    base &&
    base.preset === preset &&
    base.response === response &&
    base.bounce === bounce &&
    base.elasticity === elasticity
  ) {
    return base;
  }

  const key = `${preset}|${response}|${bounce}|${elasticity}`;
  const cached = motionCache.get(key);
  if (cached) return cached;

  const scale = response / GLASS_MOTION_PRESETS.snappy.response;
  const resolved: ResolvedGlassMotion = {
    preset,
    response,
    bounce,
    elasticity,
    springs: {
      micro: springFromDurationBounce(0.22 * scale, 0.0),
      snappy: springFromDurationBounce(response, 0.0),
      interactive: springFromDurationBounce(0.42 * scale, bounce),
      loupeLift: springFromDurationBounce(0.34 * scale, Math.min(0.45, bounce * (0.18 / 0.14))),
      loupeSettle: springFromDurationBounce(0.38 * scale, Math.min(0.45, bounce * (0.08 / 0.14))),
      morph: springFromDurationBounce(0.48 * scale, Math.min(0.45, bounce * (0.1 / 0.14))),
    },
  };

  if (motionCache.size >= MOTION_CACHE_LIMIT) {
    const oldestKey = motionCache.keys().next().value;
    if (oldestKey !== undefined) motionCache.delete(oldestKey);
  }
  motionCache.set(key, resolved);
  return resolved;
}

export const DEFAULT_GLASS_MOTION: ResolvedGlassMotion = resolveGlassMotion();

/**
 * Gelatinous 2D pull-and-yield while a pointer presses and tugs on a glass surface.
 * Yields subtly toward the pointer, stretches along the pull axis while conserving area,
 * and scales inversely with surface size so wide bars stay composed.
 */
export function gelatinousPull(
  dx: number,
  dy: number,
  widthPx: number,
  heightPx: number,
  elasticity = 1,
): GlassPullDeformation {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !Number.isFinite(elasticity)
  ) {
    return { tx: 0, ty: 0, sx: 1, sy: 1 };
  }
  const e = clampMotion(elasticity, 0, 1.5, 1);
  const dist = Math.hypot(dx, dy);
  if (e <= 0 || dist <= 0) return { tx: 0, ty: 0, sx: 1, sy: 1 };

  const deform = glassDeformationForSize(widthPx, heightPx);
  const sizeRatio = deform.maxVelocityStretch / 0.085;
  const maxShift = (3.2 + 3.2 * sizeRatio) * Math.min(1.15, e);
  const shift = rubberband(dist, maxShift, 0.22);
  const nx = dx / dist;
  const ny = dy / dist;

  const pullMag = Math.tanh(dist / 42) * deform.maxVelocityStretch * Math.min(1.4, e);
  const logScale = pullMag * (nx * nx - ny * ny);
  const clean = (n: number) => {
    const rounded = Number(n.toFixed(4));
    return rounded === 0 ? 0 : rounded;
  };

  return {
    tx: clean(shift * nx),
    ty: clean(shift * ny),
    sx: clean(Math.exp(logScale)),
    sy: clean(Math.exp(-logScale)),
  };
}

/** Projects switch release velocity via Apple momentum math to decide final checked state. */
export function decideSwitchRelease(
  currentCx: number,
  offCx: number,
  onCx: number,
  velocityPxPerSec: number,
): boolean {
  if (!Number.isFinite(currentCx) || !Number.isFinite(offCx) || !Number.isFinite(onCx)) {
    return false;
  }
  const projectedCx = currentCx + projectMomentum(velocityPxPerSec);
  return projectedCx >= (offCx + onCx) / 2;
}

/** Computes clamped instantaneous velocity (px/s) between spring frames for smooth interruption handoff. */
export function blendSpringVelocity(
  prevValue: number,
  nextValue: number,
  dtMs: number,
  maxVelocity: number = GLASS_PHYSICS.maxReleaseVelocity,
): number {
  if (
    !Number.isFinite(prevValue) ||
    !Number.isFinite(nextValue) ||
    !Number.isFinite(dtMs) ||
    !Number.isFinite(maxVelocity)
  ) {
    return 0;
  }
  const delta = nextValue - prevValue;
  if (delta === 0) return 0;
  if (dtMs <= 0) return Math.sign(delta) * maxVelocity;
  const raw = (delta / dtMs) * 1000;
  return Math.max(-maxVelocity, Math.min(maxVelocity, raw));
}

/**
 * Smooths pointer drag velocity (px/s) across frames so a tiny lift-off tail sample
 * doesn't wipe out flick momentum, while immediately resetting on direction reversal.
 */
export function smoothDragVelocity(
  prevVxPxPerSec: number,
  instVxPxPerSec: number,
  maxVelocity: number = GLASS_PHYSICS.maxReleaseVelocity,
): number {
  if (!Number.isFinite(instVxPxPerSec) || !Number.isFinite(maxVelocity)) return 0;
  const clampedInst = Math.max(-maxVelocity, Math.min(maxVelocity, instVxPxPerSec));
  if (!Number.isFinite(prevVxPxPerSec) || prevVxPxPerSec === 0) return clampedInst;
  if (Math.sign(clampedInst) !== Math.sign(prevVxPxPerSec)) return clampedInst;
  return Math.max(-maxVelocity, Math.min(maxVelocity, clampedInst * 0.55 + prevVxPxPerSec * 0.45));
}

/**
 * Critically damped exponential follower for drag-time loupe stretch so uneven mouse/touch
 * polling never makes the stretched loupe vibrate or snap. Snaps cleanly to `target` once
 * within 0.0005 so animation loops can sleep at rest.
 */
export function stepDragStretch(
  current: number,
  target: number,
  dtMs: number,
  tauMs = 46,
): number {
  if (!Number.isFinite(current)) return Number.isFinite(target) ? target : 0;
  if (!Number.isFinite(target)) return current;
  if (!Number.isFinite(dtMs) || dtMs <= 0) return current;
  const tau = Number.isFinite(tauMs) && tauMs > 1 ? tauMs : 46;
  const alpha = 1 - Math.exp(-Math.min(100, dtMs) / tau);
  const next = current + (target - current) * alpha;
  return Math.abs(target - next) < 0.0005 ? target : next;
}

/**
 * Decays tracked drag velocity toward 0 while the pointer pauses mid-drag so velocity
 * stretch relaxes smoothly back to 1.0 instead of staying frozen on hold.
 */
export function decayDragVelocity(
  vxPxPerSec: number,
  idleMs: number,
  halfLifeMs = 34,
): number {
  if (!Number.isFinite(vxPxPerSec) || vxPxPerSec === 0) return 0;
  if (!Number.isFinite(idleMs) || idleMs <= 20) return vxPxPerSec;
  const hl = Number.isFinite(halfLifeMs) && halfLifeMs > 1 ? halfLifeMs : 34;
  const decayed = vxPxPerSec * Math.pow(0.5, (idleMs - 20) / hl);
  return Math.abs(decayed) < 8 ? 0 : decayed;
}

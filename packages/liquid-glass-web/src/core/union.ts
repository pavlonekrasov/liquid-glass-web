import type { RgbColor } from "./color.ts";
import { polySmin } from "./hicShaders.ts";
import {
  absorptionFor,
  buildClampTable,
  dualRimTerms,
  encodeDisplacement,
  NEUTRAL,
  surfaceHeight,
  type DualLightingSpec,
  type GlassOptics,
} from "./optics.ts";
import type { Tile } from "./overlay.ts";
import { roundedRectSdf } from "./sdf.ts";

export const MAX_UNION_CAPSULES = 8;

export interface UnionCapsule {
  readonly cx: number;
  readonly cy: number;
  readonly hw: number;
  readonly hh: number;
  readonly r: number;
}

export interface PolySminContour {
  readonly path: string;
  readonly gap: number;
  readonly saddleDepth: number;
}

export interface PolySminDisplacementResult {
  readonly tile: Tile;
  readonly dMax: number;
}

export interface PolySminOpticsParams {
  readonly optics: GlassOptics;
  readonly lighting: DualLightingSpec;
  readonly bodyRgb: RgbColor;
  readonly bodyAlpha: number;
  readonly rimAlphaMin: number;
  readonly scrimRgb: RgbColor;
  readonly scrimAlpha: number;
  readonly edgeRgb: RgbColor;
  readonly edgeAlpha: number;
  readonly borderWidth: number;
  /** Optional outer SDF contact shadow strength (0 omits shadow; >0 renders pure fringe-free outer shadow). */
  readonly shadowAlpha?: number;
  /** Optional outer canvas padding in CSS px when shadowAlpha > 0 (default 0). */
  readonly padCss?: number;
  /** Pixel scale: sheetScale(dpr) on every frame (never downgraded to 1x during motion). */
  readonly scale: number;
}

export interface CachedRimLut {
  readonly key: string;
  readonly bins: number;
  readonly cosA: number;
  readonly sinA: number;
  readonly bezel: number;
  readonly hA: Float32Array;
  readonly sA: Float32Array;
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function normalizeCapsules(capsules: readonly UnionCapsule[]): UnionCapsule[] {
  const out: UnionCapsule[] = [];
  const limit = Math.min(MAX_UNION_CAPSULES, capsules.length);
  for (let i = 0; i < limit; i++) {
    const c = capsules[i];
    if (c.hw <= 1 || c.hh <= 1) continue;
    out.push({
      cx: c.cx,
      cy: c.cy,
      hw: c.hw,
      hh: c.hh,
      r: Math.max(1, Math.min(c.r, c.hw, c.hh)),
    });
  }
  return out;
}

/** Smooth-minimum SDF across 1..8 capsules (exact match to Tier 0 `evalMorphGroupSdf`). */
export function evalCapsulesSmin(
  x: number,
  y: number,
  capsules: readonly UnionCapsule[],
  k: number,
): number {
  const n = Math.min(MAX_UNION_CAPSULES, capsules.length);
  if (n === 0) return 1e6;
  const c0 = capsules[0];
  let d = roundedRectSdf(x - c0.cx, y - c0.cy, c0.hw, c0.hh, c0.r).distance;
  for (let i = 1; i < n; i++) {
    const ci = capsules[i];
    const di = roundedRectSdf(x - ci.cx, y - ci.cy, ci.hw, ci.hh, ci.r).distance;
    d = polySmin(d, di, k);
  }
  return d;
}

/** Smooth-minimum SDF and exact analytical C1 gradient across 1..8 capsules. */
export function evalCapsulesSminWithGrad(
  x: number,
  y: number,
  capsules: readonly UnionCapsule[],
  k: number,
): { dist: number; gx: number; gy: number } {
  const n = Math.min(MAX_UNION_CAPSULES, capsules.length);
  if (n === 0) return { dist: 1e6, gx: 0, gy: -1 };
  const c0 = capsules[0];
  const s0 = roundedRectSdf(x - c0.cx, y - c0.cy, c0.hw, c0.hh, c0.r);
  let dist = s0.distance;
  let gx = s0.nx;
  let gy = s0.ny;
  for (let i = 1; i < n; i++) {
    const ci = capsules[i];
    const si = roundedRectSdf(x - ci.cx, y - ci.cy, ci.hw, ci.hh, ci.r);
    const di = si.distance;
    if (k <= 0.001) {
      if (di < dist) {
        dist = di;
        gx = si.nx;
        gy = si.ny;
      }
      continue;
    }
    const diff = Math.abs(dist - di);
    const h = Math.max(k - diff, 0) / k;
    const nextDist = Math.min(dist, di) - h * h * k * 0.25;
    const wCur = dist <= di ? 1 - 0.5 * h : 0.5 * h;
    const wNext = 1 - wCur;
    gx = wCur * gx + wNext * si.nx;
    gy = wCur * gy + wNext * si.ny;
    dist = nextDist;
  }
  return { dist, gx, gy };
}

/**
 * Returns true if at least one pair of capsules is close enough for `polySmin(..., k)`
 * to bridge into a liquid meniscus (saddle depth > 0.04 px), along with the tightest pair gap
 * and deepest saddle depth.
 */
export function probeCapsuleFusion(
  capsules: readonly UnionCapsule[],
  k: number,
): { readonly fused: boolean; readonly minGap: number; readonly maxSaddleDepth: number } {
  if (k <= 0.001 || capsules.length < 2) {
    return { fused: false, minGap: Infinity, maxSaddleDepth: 0 };
  }
  const caps = normalizeCapsules(capsules);
  if (caps.length < 2) return { fused: false, minGap: Infinity, maxSaddleDepth: 0 };

  let minGap = Infinity;
  let maxSaddleDepth = 0;

  for (let i = 0; i < caps.length; i++) {
    const a = caps[i];
    for (let j = i + 1; j < caps.length; j++) {
      const b = caps[j];
      // Closest point on box A to B's center and on box B to A's center.
      const ax = Math.max(a.cx - a.hw, Math.min(a.cx + a.hw, b.cx));
      const ay = Math.max(a.cy - a.hh, Math.min(a.cy + a.hh, b.cy));
      const bx = Math.max(b.cx - b.hw, Math.min(b.cx + b.hw, a.cx));
      const by = Math.max(b.cy - b.hh, Math.min(b.cy + b.hh, a.cy));
      const gap = Math.hypot(bx - ax, by - ay);
      if (gap < minGap) minGap = gap;

      const mx = 0.5 * (ax + bx);
      const my = 0.5 * (ay + by);
      const dA = roundedRectSdf(mx - a.cx, my - a.cy, a.hw, a.hh, a.r).distance;
      const dB = roundedRectSdf(mx - b.cx, my - b.cy, b.hw, b.hh, b.r).distance;
      const saddle = polySmin(dA, dB, k);
      if (-saddle > maxSaddleDepth) maxSaddleDepth = -saddle;
    }
  }

  return {
    fused: maxSaddleDepth > 0.04,
    minGap,
    maxSaddleDepth,
  };
}

function evalTwoCapsuleSminWithGrad(
  x: number,
  y: number,
  a: UnionCapsule,
  b: UnionCapsule,
  k: number,
): { dist: number; gx: number; gy: number } {
  const sA = roundedRectSdf(x - a.cx, y - a.cy, a.hw, a.hh, a.r);
  const sB = roundedRectSdf(x - b.cx, y - b.cy, b.hw, b.hh, b.r);
  const dA = sA.distance;
  const dB = sB.distance;
  if (k <= 0.001) {
    return dA <= dB
      ? { dist: dA, gx: sA.nx, gy: sA.ny }
      : { dist: dB, gx: sB.nx, gy: sB.ny };
  }
  const diff = Math.abs(dA - dB);
  const h = Math.max(k - diff, 0) / k;
  const dist = Math.min(dA, dB) - h * h * k * 0.25;
  const wA = dA <= dB ? 1 - 0.5 * h : 0.5 * h;
  const wB = 1 - wA;
  return {
    dist,
    gx: wA * sA.nx + wB * sB.nx,
    gy: wA * sA.ny + wB * sB.ny,
  };
}

function evalTwoCapsuleSmin(
  x: number,
  y: number,
  a: UnionCapsule,
  b: UnionCapsule,
  k: number,
): number {
  const dA = roundedRectSdf(x - a.cx, y - a.cy, a.hw, a.hh, a.r).distance;
  const dB = roundedRectSdf(x - b.cx, y - b.cy, b.hw, b.hh, b.r).distance;
  return polySmin(dA, dB, k);
}

/** Closed SVG path of the fused outline, or null when the capsules don't touch (gap >= k/2). */
export function buildPolySminPath(
  a: UnionCapsule,
  b: UnionCapsule,
  k: number,
  samples = 48,
): PolySminContour | null {
  if (k <= 0.001) return null;
  if (a.hw <= 1 || a.hh <= 1 || b.hw <= 1 || b.hh <= 1) return null;

  const left: UnionCapsule =
    a.cx <= b.cx
      ? { ...a, r: Math.min(a.r, a.hw, a.hh) }
      : { ...b, r: Math.min(b.r, b.hw, b.hh) };
  const right: UnionCapsule =
    a.cx <= b.cx
      ? { ...b, r: Math.min(b.r, b.hw, b.hh) }
      : { ...a, r: Math.min(a.r, a.hw, a.hh) };

  const leftRightEdge = left.cx + left.hw;
  const rightLeftEdge = right.cx - right.hw;
  const gap = rightLeftEdge - leftRightEdge;
  const xMid = (leftRightEdge + rightLeftEdge) * 0.5;
  const yMid = (left.cy + right.cy) * 0.5;

  const saddle = evalTwoCapsuleSmin(xMid, yMid, left, right, k);
  if (saddle >= -0.04) return null;

  const rL = left.r;
  const rR = right.r;
  const lx0 = left.cx - left.hw + rL;
  const lx1 = left.cx + left.hw - rL;
  const rx0 = right.cx - right.hw + rR;
  const rx1 = right.cx + right.hw - rR;

  const extraL = Math.max(0, k - rL * 0.75);
  const extraR = Math.max(0, k - rR * 0.75);
  const xJoinL = Math.max(lx0, Math.min(lx1, lx1 - extraL));
  const xJoinR = Math.min(rx1, Math.max(rx0, rx0 + extraR));

  if (xJoinR <= xJoinL + 0.5) return null;

  const yOutTop = Math.min(left.cy - left.hh, right.cy - right.hh) - Math.max(4, k * 0.35);
  const yOutBot = Math.max(left.cy + left.hh, right.cy + right.hh) + Math.max(4, k * 0.35);

  const n = Math.max(16, Math.round(samples));
  const topPts: { x: number; y: number }[] = [];
  const botPts: { x: number; y: number }[] = [];

  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s = 0.5 - 0.5 * Math.cos(Math.PI * t);
    const u = 0.35 * t + 0.65 * s;
    const x = xJoinL + (xJoinR - xJoinL) * u;
    const yIn = left.cy + (right.cy - left.cy) * clamp01(u);

    let loT = yOutTop;
    let hiT = yIn;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (loT + hiT) * 0.5;
      if (evalTwoCapsuleSmin(x, mid, left, right, k) > 0) loT = mid;
      else hiT = mid;
    }
    topPts.push({ x, y: (loT + hiT) * 0.5 });

    let loB = yIn;
    let hiB = yOutBot;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (loB + hiB) * 0.5;
      if (evalTwoCapsuleSmin(x, mid, left, right, k) < 0) loB = mid;
      else hiB = mid;
    }
    botPts.push({ x, y: (loB + hiB) * 0.5 });
  }

  const parts: string[] = [];
  const leftEdgeX = left.cx - left.hw;
  const rightEdgeX = right.cx + right.hw;
  parts.push(`M ${fmt(lx0)} ${fmt(left.cy + left.hh)}`);
  if (rL < left.hh - 0.05) {
    parts.push(`A ${fmt(rL)} ${fmt(rL)} 0 0 1 ${fmt(leftEdgeX)} ${fmt(left.cy + left.hh - rL)}`);
    parts.push(`L ${fmt(leftEdgeX)} ${fmt(left.cy - left.hh + rL)}`);
    parts.push(`A ${fmt(rL)} ${fmt(rL)} 0 0 1 ${fmt(lx0)} ${fmt(left.cy - left.hh)}`);
  } else {
    parts.push(`A ${fmt(rL)} ${fmt(rL)} 0 0 1 ${fmt(lx0)} ${fmt(left.cy - left.hh)}`);
  }
  if (xJoinL > lx0 + 0.05) {
    parts.push(`L ${fmt(xJoinL)} ${fmt(topPts[0].y)}`);
  }
  for (let i = 1; i < topPts.length; i++) {
    parts.push(`L ${fmt(topPts[i].x)} ${fmt(topPts[i].y)}`);
  }
  if (rx1 > xJoinR + 0.05) {
    parts.push(`L ${fmt(rx1)} ${fmt(right.cy - right.hh)}`);
  }
  if (rR < right.hh - 0.05) {
    parts.push(`A ${fmt(rR)} ${fmt(rR)} 0 0 1 ${fmt(rightEdgeX)} ${fmt(right.cy - right.hh + rR)}`);
    parts.push(`L ${fmt(rightEdgeX)} ${fmt(right.cy + right.hh - rR)}`);
    parts.push(`A ${fmt(rR)} ${fmt(rR)} 0 0 1 ${fmt(rx1)} ${fmt(right.cy + right.hh)}`);
  } else {
    parts.push(`A ${fmt(rR)} ${fmt(rR)} 0 0 1 ${fmt(rx1)} ${fmt(right.cy + right.hh)}`);
  }
  if (rx1 > xJoinR + 0.05) {
    parts.push(`L ${fmt(xJoinR)} ${fmt(botPts[botPts.length - 1].y)}`);
  }
  for (let i = botPts.length - 2; i >= 0; i--) {
    parts.push(`L ${fmt(botPts[i].x)} ${fmt(botPts[i].y)}`);
  }
  parts.push("Z");

  return {
    path: parts.join(" "),
    gap,
    saddleDepth: -saddle,
  };
}

/**
 * Closed SVG path(s) of the fused `polySmin` iso-contour (`d = 0`) for 2..8 capsules in any
 * 2D layout (horizontal rows, vertical toolbars, clusters). Returns null when no pair fuses.
 * Uses the exact analytical horizontal path for aligned pairs (byte-identical to `buildPolySminPath`)
 * and exact asymptotic-decider Marching Squares with O(E) edge-ID loop stitching otherwise.
 */
export function buildPolySminPathForCapsules(
  capsules: readonly UnionCapsule[],
  k: number,
  samples = 48,
): PolySminContour | null {
  const caps = normalizeCapsules(capsules);
  if (k <= 0.001 || caps.length < 2) return null;

  if (caps.length === 2) {
    const [a, b] = caps;
    if (Math.abs(a.cy - b.cy) < Math.min(a.hh, b.hh) && Math.abs(a.cx - b.cx) > 1) {
      const fast = buildPolySminPath(a, b, k, samples);
      if (fast) return fast;
    }
  }

  const probe = probeCapsuleFusion(caps, k);
  if (!probe.fused) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of caps) {
    minX = Math.min(minX, c.cx - c.hw);
    minY = Math.min(minY, c.cy - c.hh);
    maxX = Math.max(maxX, c.cx + c.hw);
    maxY = Math.max(maxY, c.cy + c.hh);
  }
  const pad = Math.max(4, k * 0.45);
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const step = Math.max(1.5, Math.min(2.5, Math.hypot(spanX, spanY) / 180));
  const nx = Math.max(4, Math.ceil(spanX / step) + 1);
  const ny = Math.max(4, Math.ceil(spanY / step) + 1);
  const dx = spanX / (nx - 1);
  const dy = spanY / (ny - 1);

  const field = new Float32Array(nx * ny);
  for (let gy = 0; gy < ny; gy++) {
    const y = minY + gy * dy;
    const row = gy * nx;
    for (let gx = 0; gx < nx; gx++) {
      field[row + gx] = evalCapsulesSmin(minX + gx * dx, y, caps, k);
    }
  }

  const hEdge = (gx: number, gy: number) => (gy * nx + gx) * 2;
  const vEdge = (gx: number, gy: number) => (gy * nx + gx) * 2 + 1;

  const edgePos = new Map<number, [number, number]>();
  const nextEdge = new Map<number, number>();

  const interpH = (gx: number, gy: number, d0: number, d1: number): number => {
    const id = hEdge(gx, gy);
    if (!edgePos.has(id)) {
      const denom = d0 - d1;
      const t = Math.abs(denom) > 1e-6 ? clamp01(d0 / denom) : 0.5;
      edgePos.set(id, [minX + (gx + t) * dx, minY + gy * dy]);
    }
    return id;
  };

  const interpV = (gx: number, gy: number, d0: number, d1: number): number => {
    const id = vEdge(gx, gy);
    if (!edgePos.has(id)) {
      const denom = d0 - d1;
      const t = Math.abs(denom) > 1e-6 ? clamp01(d0 / denom) : 0.5;
      edgePos.set(id, [minX + gx * dx, minY + (gy + t) * dy]);
    }
    return id;
  };

  const link = (from: number, to: number) => {
    nextEdge.set(from, to);
  };

  for (let gy = 0; gy < ny - 1; gy++) {
    const r0 = gy * nx;
    const r1 = (gy + 1) * nx;
    for (let gx = 0; gx < nx - 1; gx++) {
      const dTL = field[r0 + gx];
      const dTR = field[r0 + gx + 1];
      const dBR = field[r1 + gx + 1];
      const dBL = field[r1 + gx];
      const mask =
        (dTL <= 0 ? 8 : 0) |
        (dTR <= 0 ? 4 : 0) |
        (dBR <= 0 ? 2 : 0) |
        (dBL <= 0 ? 1 : 0);
      if (mask === 0 || mask === 15) continue;

      const eT = () => interpH(gx, gy, dTL, dTR);
      const eB = () => interpH(gx, gy + 1, dBL, dBR);
      const eL = () => interpV(gx, gy, dTL, dBL);
      const eR = () => interpV(gx + 1, gy, dTR, dBR);

      switch (mask) {
        case 1: link(eL(), eB()); break;
        case 2: link(eB(), eR()); break;
        case 3: link(eL(), eR()); break;
        case 4: link(eR(), eT()); break;
        case 5: {
          const dC = evalCapsulesSmin(minX + (gx + 0.5) * dx, minY + (gy + 0.5) * dy, caps, k);
          if (dC <= 0) {
            link(eL(), eT());
            link(eR(), eB());
          } else {
            link(eL(), eB());
            link(eR(), eT());
          }
          break;
        }
        case 6: link(eB(), eT()); break;
        case 7: link(eL(), eT()); break;
        case 8: link(eT(), eL()); break;
        case 9: link(eT(), eB()); break;
        case 10: {
          const dC = evalCapsulesSmin(minX + (gx + 0.5) * dx, minY + (gy + 0.5) * dy, caps, k);
          if (dC <= 0) {
            link(eT(), eR());
            link(eB(), eL());
          } else {
            link(eT(), eL());
            link(eB(), eR());
          }
          break;
        }
        case 11: link(eT(), eR()); break;
        case 12: link(eR(), eL()); break;
        case 13: link(eR(), eB()); break;
        case 14: link(eB(), eL()); break;
      }
    }
  }

  if (nextEdge.size === 0) return null;

  const visited = new Set<number>();
  const pathParts: string[] = [];

  for (const start of nextEdge.keys()) {
    if (visited.has(start)) continue;
    const rawPts: [number, number][] = [];
    let cur: number | undefined = start;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const pt = edgePos.get(cur);
      if (pt) rawPts.push(pt);
      cur = nextEdge.get(cur);
    }
    if (rawPts.length < 3) continue;

    // Drop near-collinear intermediate vertices along flat edges to keep SVG mask paths compact.
    const pts: [number, number][] = [];
    const m = rawPts.length;
    for (let i = 0; i < m; i++) {
      const prev = rawPts[(i - 1 + m) % m];
      const curr = rawPts[i];
      const next = rawPts[(i + 1) % m];
      const vx1 = curr[0] - prev[0];
      const vy1 = curr[1] - prev[1];
      const vx2 = next[0] - curr[0];
      const vy2 = next[1] - curr[1];
      const cross = Math.abs(vx1 * vy2 - vy1 * vx2);
      if (cross > 0.02 || pts.length === 0) pts.push(curr);
    }
    if (pts.length < 3) continue;

    pathParts.push(`M ${fmt(pts[0][0])} ${fmt(pts[0][1])}`);
    for (let i = 1; i < pts.length; i++) {
      pathParts.push(`L ${fmt(pts[i][0])} ${fmt(pts[i][1])}`);
    }
    pathParts.push("Z");
  }

  if (pathParts.length === 0) return null;
  return {
    path: pathParts.join(" "),
    gap: probe.minGap,
    saddleDepth: probe.maxSaddleDepth,
  };
}

/**
 * Single-capsule Snell displacement tile with alpha = 0 outside the capsule so
 * Tier 1 can compose static Bar + translating Orb `<feImage>` nodes at 120 FPS
 * during merge motion with ZERO PNG bakes per frame.
 */
export function buildCapsuleDisplacementMap(
  widthCss: number,
  heightCss: number,
  radiusCss: number,
  optics: GlassOptics,
  scale = 1,
): PolySminDisplacementResult {
  const hw = widthCss * 0.5;
  const hh = heightCss * 0.5;
  const r = Math.min(radiusCss, hw, hh);
  const effBezel = Math.max(2, Math.min(optics.bezel, r));
  const clampedOptics: GlassOptics = { ...optics, bezel: effBezel };
  const stats = buildClampTable(clampedOptics);
  const { dMax, clamped } = stats;
  const unit = dMax > 0 ? 1 / dMax : 0;
  const maxIdx = clamped.length - 1;

  const pw = Math.max(2, Math.round(widthCss * scale));
  const ph = Math.max(2, Math.round(heightCss * scale));
  const dxCss = widthCss / pw;
  const dyCss = heightCss / ph;
  const data = new Uint8ClampedArray(pw * ph * 4);

  for (let j = 0; j < ph; j++) {
    const y = (j + 0.5) * dyCss - hh;
    for (let i = 0; i < pw; i++) {
      const x = (i + 0.5) * dxCss - hw;
      const idx = (j * pw + i) * 4;
      const sample = roundedRectSdf(x, y, hw, hh, r);
      const s = -sample.distance;
      if (s <= 0) {
        data[idx] = NEUTRAL;
        data[idx + 1] = NEUTRAL;
        data[idx + 2] = NEUTRAL;
        data[idx + 3] = 0;
        continue;
      }
      if (s >= effBezel || unit === 0) {
        data[idx] = NEUTRAL;
        data[idx + 1] = NEUTRAL;
        data[idx + 2] = NEUTRAL;
        data[idx + 3] = 255;
        continue;
      }

      const at = (s / effBezel) * maxIdx;
      const ti = Math.min(maxIdx - 1, Math.floor(at));
      const tf = at - ti;
      const disp = (clamped[ti] * (1 - tf) + clamped[ti + 1] * tf) * unit;

      data[idx] = encodeDisplacement(-sample.nx * disp);
      data[idx + 1] = encodeDisplacement(-sample.ny * disp);
      data[idx + 2] = NEUTRAL;
      data[idx + 3] = 255;
    }
  }

  return {
    tile: { width: pw, height: ph, data },
    dMax,
  };
}

/**
 * Displacement tile for a fused 2..8 capsule `polySmin` shape (Tier 1). Interior pixels are
 * neutral 128, and saddles between shapes are damped to match the Tier 0 shader.
 */
export function buildPolySminDisplacementMapForCapsules(
  widthCss: number,
  heightCss: number,
  capsules: readonly UnionCapsule[],
  k: number,
  optics: GlassOptics,
  scale = 1,
): PolySminDisplacementResult {
  const caps = normalizeCapsules(capsules);
  if (caps.length === 0) {
    return {
      tile: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(NEUTRAL) },
      dMax: 0,
    };
  }
  let rMin = Infinity;
  for (const c of caps) rMin = Math.min(rMin, c.r, c.hw, c.hh);
  const effBezel = Math.max(2, Math.min(optics.bezel, rMin));
  const clampedOptics: GlassOptics = { ...optics, bezel: effBezel };
  const stats = buildClampTable(clampedOptics);
  const { dMax, clamped } = stats;
  const unit = dMax > 0 ? 1 / dMax : 0;
  const maxIdx = clamped.length - 1;

  const pw = Math.max(2, Math.round(widthCss * scale));
  const ph = Math.max(2, Math.round(heightCss * scale));
  const dxCss = widthCss / pw;
  const dyCss = heightCss / ph;
  const data = new Uint8ClampedArray(pw * ph * 4);

  const isTwo = caps.length === 2;
  const capA = caps[0];
  const capB = caps[1];

  for (let j = 0; j < ph; j++) {
    const y = (j + 0.5) * dyCss;
    for (let i = 0; i < pw; i++) {
      const x = (i + 0.5) * dxCss;
      const idx = (j * pw + i) * 4;
      const { dist, gx, gy } = isTwo
        ? evalTwoCapsuleSminWithGrad(x, y, capA, capB, k)
        : evalCapsulesSminWithGrad(x, y, caps, k);
      const s = -dist;
      if (s <= 0 || s >= effBezel || unit === 0) {
        data[idx] = NEUTRAL;
        data[idx + 1] = NEUTRAL;
        data[idx + 2] = NEUTRAL;
        data[idx + 3] = 255;
        continue;
      }

      const gLen = Math.hypot(gx, gy);
      const damp = Math.min(1, gLen);
      const nx = gLen > 1e-4 ? (gx / gLen) * damp : 0;
      const ny = gLen > 1e-4 ? (gy / gLen) * damp : 0;

      const at = (s / effBezel) * maxIdx;
      const ti = Math.min(maxIdx - 1, Math.floor(at));
      const tf = at - ti;
      const disp = (clamped[ti] * (1 - tf) + clamped[ti + 1] * tf) * unit;

      data[idx] = encodeDisplacement(-nx * disp);
      data[idx + 1] = encodeDisplacement(-ny * disp);
      data[idx + 2] = NEUTRAL;
      data[idx + 3] = 255;
    }
  }

  return {
    tile: { width: pw, height: ph, data },
    dMax,
  };
}

/**
 * Displacement tile for the fused 2-capsule shape (Tier 1). Interior pixels are neutral 128,
 * and the saddle between the shapes is damped to match the Tier 0 shader.
 */
export function buildPolySminDisplacementMap(
  widthCss: number,
  heightCss: number,
  a: UnionCapsule,
  b: UnionCapsule,
  k: number,
  optics: GlassOptics,
  scale = 1,
): PolySminDisplacementResult {
  return buildPolySminDisplacementMapForCapsules(widthCss, heightCss, [a, b], k, optics, scale);
}

const RIM_S_BINS = 64;
const RIM_D_BINS = 64;

const rimLutCache = new Map<string, CachedRimLut>();
const MAX_RIM_LUT_CACHE = 12;

/** Cached 65x65 LUT of dualRimTerms().box over (depth, N·L), shared by WebGL2 and CPU union renderers. */
export function getRimLut(
  optics: GlassOptics,
  lighting: DualLightingSpec,
  pixel: number,
): CachedRimLut {
  const key = [
    optics.profile,
    optics.bezel.toFixed(2),
    optics.thickness.toFixed(2),
    optics.ior.toFixed(4),
    lighting.angleDeg.toFixed(1),
    lighting.lift.toFixed(2),
    lighting.exponent.toFixed(2),
    lighting.backBounce.toFixed(2),
    lighting.highlight.a.toFixed(3),
    lighting.shade.a.toFixed(3),
    pixel.toFixed(3),
  ].join("|");

  const hit = rimLutCache.get(key);
  if (hit) return hit;

  const rim = dualRimTerms(optics, lighting, pixel);
  const rad = (lighting.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const halfPx = pixel * 0.5;
  const stride = RIM_D_BINS + 1;
  const hA = new Float32Array((RIM_S_BINS + 1) * stride);
  const sA = new Float32Array((RIM_S_BINS + 1) * stride);

  for (let di = 0; di <= RIM_D_BINS; di++) {
    const dot = -1 + (2 * di) / RIM_D_BINS;
    const perp = Math.sqrt(Math.max(0, 1 - dot * dot));
    const nx = dot * cosA - perp * sinA;
    const ny = dot * sinA + perp * cosA;
    for (let si = 0; si <= RIM_S_BINS; si++) {
      const s = (si / RIM_S_BINS) * optics.bezel;
      const t = rim.box(s - halfPx, s + halfPx, nx, ny);
      const kIdx = si * stride + di;
      hA[kIdx] = Math.min(1, rim.highlightGain * t.highlight);
      sA[kIdx] = Math.min(1, rim.shadeGain * t.shade);
    }
  }

  const entry: CachedRimLut = {
    key,
    bins: RIM_S_BINS,
    cosA,
    sinA,
    bezel: optics.bezel,
    hA,
    sA,
  };
  if (rimLutCache.size >= MAX_RIM_LUT_CACHE) {
    const oldest = rimLutCache.keys().next().value;
    if (oldest !== undefined) rimLutCache.delete(oldest);
  }
  rimLutCache.set(key, entry);
  return entry;
}

function gaussHalfPlane(d: number, sigma: number): number {
  const x = Math.max(-6, Math.min(6, d / sigma));
  const t = Math.tanh(0.79788456 * x * (1 + 0.044715 * x * x));
  return 0.5 - 0.5 * t;
}

/**
 * Pure-math unified SDF shadow + Beer–Lambert tint + scrim + Fresnel rim + edge ring
 * across 1..8 capsules. Evaluates outer contact shadow via exact Gaussian half-plane
 * convolution strictly for `1 - coverage` (zero `destination-out` dark staircase fringe).
 */
export function bakePolySminOpticsForCapsules(
  widthCss: number,
  heightCss: number,
  capsules: readonly UnionCapsule[],
  k: number,
  params: PolySminOpticsParams,
): Tile {
  const pad = Math.max(0, params.padCss ?? 0);
  const totalW = widthCss + pad * 2;
  const totalH = heightCss + pad * 2;
  const pw = Math.max(2, Math.round(totalW * params.scale));
  const ph = Math.max(2, Math.round(totalH * params.scale));
  const dxCss = totalW / pw;
  const dyCss = totalH / ph;
  const pixel = 0.5 * (dxCss + dyCss);
  const data = new Uint8ClampedArray(pw * ph * 4);

  const caps = normalizeCapsules(capsules);
  if (caps.length === 0) return { width: pw, height: ph, data };

  let rMin = Infinity;
  for (const c of caps) rMin = Math.min(rMin, c.r, c.hw, c.hh);
  const effBezel = Math.max(2, Math.min(params.optics.bezel, rMin));
  const effOptics: GlassOptics = { ...params.optics, bezel: effBezel };

  const lut = getRimLut(effOptics, params.lighting, pixel);
  const lutStride = RIM_D_BINS + 1;
  const invBezelS = RIM_S_BINS / effBezel;
  const halfDBins = RIM_D_BINS * 0.5;
  const sigma = absorptionFor(params.bodyAlpha, effOptics.thickness);
  const rimFloor = Math.min(params.rimAlphaMin, params.bodyAlpha);

  const {
    bodyRgb,
    scrimRgb,
    scrimAlpha,
    edgeRgb,
    edgeAlpha,
    borderWidth,
    lighting,
    shadowAlpha = 0,
  } = params;
  const hiRgb = lighting.highlight;
  const shRgb = lighting.shade;
  const hasShadow = shadowAlpha > 0.001;

  // Flat interior color, used for the bulk fill
  let flatR = bodyRgb.r;
  let flatG = bodyRgb.g;
  let flatB = bodyRgb.b;
  let flatA = Math.max(rimFloor, 1 - Math.exp(-sigma * effOptics.thickness));
  if (scrimAlpha > 0.005) {
    const outA = scrimAlpha + flatA * (1 - scrimAlpha);
    if (outA > 1e-6) {
      flatR = (scrimRgb.r * scrimAlpha + flatR * flatA * (1 - scrimAlpha)) / outA;
      flatG = (scrimRgb.g * scrimAlpha + flatG * flatA * (1 - scrimAlpha)) / outA;
      flatB = (scrimRgb.b * scrimAlpha + flatB * flatA * (1 - scrimAlpha)) / outA;
    }
    flatA = outA;
  }
  const flatByteR = Math.round(flatR);
  const flatByteG = Math.round(flatG);
  const flatByteB = Math.round(flatB);
  const flatByteA = Math.round(255 * clamp01(flatA));

  const halfPx = pixel * 0.5;
  const bezelLimit = effBezel + halfPx;
  const isTwo = caps.length === 2;
  const capA = caps[0];
  const capB = caps[1];

  for (let j = 0; j < ph; j++) {
    const y = (j + 0.5) * dyCss - pad;
    for (let i = 0; i < pw; i++) {
      const x = (i + 0.5) * dxCss - pad;
      const { dist, gx, gy } = isTwo
        ? evalTwoCapsuleSminWithGrad(x, y, capA, capB, k)
        : evalCapsulesSminWithGrad(x, y, caps, k);
      const coverage = clamp01(0.5 - dist / pixel);

      if (coverage <= 0) {
        if (!hasShadow || dist > 30) continue;
        const dNear = isTwo
          ? evalTwoCapsuleSmin(x, y - 1, capA, capB, k)
          : evalCapsulesSmin(x, y - 1, caps, k);
        const dFar = isTwo
          ? evalTwoCapsuleSmin(x, y - 6, capA, capB, k)
          : evalCapsulesSmin(x, y - 6, caps, k);
        const shNear = gaussHalfPlane(dNear, 1.5) * (shadowAlpha * 0.52);
        const shFar = gaussHalfPlane(dFar, 9) * (shadowAlpha * 0.72);
        const sA = clamp01(shNear + shFar * (1 - shNear));
        if (sA <= 1 / 510) continue;
        const idx = (j * pw + i) * 4;
        data[idx] = 15;
        data[idx + 1] = 20;
        data[idx + 2] = 32;
        data[idx + 3] = Math.round(255 * sA);
        continue;
      }

      const idx = (j * pw + i) * 4;
      const s = -dist;

      // Flat interior: no slope, so no Fresnel and a constant tint
      if (s >= bezelLimit && coverage >= 0.999) {
        data[idx] = flatByteR;
        data[idx + 1] = flatByteG;
        data[idx + 2] = flatByteB;
        data[idx + 3] = flatByteA;
        continue;
      }

      // Match exact W3C CSS stacking order inside .lgw-glass-surface (isolation: isolate):
      //   1. 1px border (bottom) -> 2. ::before body tint -> 3. .lgw-scrim -> 4. ::after Fresnel (top)
      let r = 0;
      let g = 0;
      let b = 0;
      let alpha = 0;

      // 1. 1px edge ring (bottom layer, matches .lgw-glass-surface border)
      if (borderWidth > 0 && edgeAlpha > 0.005 && s - halfPx < borderWidth) {
        const overlap =
          Math.max(0, Math.min(borderWidth, s + halfPx) - Math.max(0, s - halfPx)) / pixel;
        const eA = edgeAlpha * overlap;
        if (eA > 1e-5) {
          r = edgeRgb.r;
          g = edgeRgb.g;
          b = edgeRgb.b;
          alpha = eA;
        }
      }

      // 2. Body tint (::before, painted over border)
      const sBody = Math.min(Math.max(s, 0) + borderWidth, effBezel);
      const h = surfaceHeight(effOptics, sBody);
      const bodyA = Math.max(rimFloor, 1 - Math.exp(-sigma * h));
      if (bodyA > 1e-5) {
        const outA = bodyA + alpha * (1 - bodyA);
        if (outA > 1e-6) {
          r = (bodyRgb.r * bodyA + r * alpha * (1 - bodyA)) / outA;
          g = (bodyRgb.g * bodyA + g * alpha * (1 - bodyA)) / outA;
          b = (bodyRgb.b * bodyA + b * alpha * (1 - bodyA)) / outA;
        }
        alpha = outA;
      }

      // 3. Adaptive scrim (.lgw-scrim, painted over ::before)
      if (scrimAlpha > 0.005) {
        const outA = scrimAlpha + alpha * (1 - scrimAlpha);
        if (outA > 1e-6) {
          r = (scrimRgb.r * scrimAlpha + r * alpha * (1 - scrimAlpha)) / outA;
          g = (scrimRgb.g * scrimAlpha + g * alpha * (1 - scrimAlpha)) / outA;
          b = (scrimRgb.b * scrimAlpha + b * alpha * (1 - scrimAlpha)) / outA;
        }
        alpha = outA;
      }

      // 4. Fresnel rim from the cached LUT (::after, painted ON TOP of border + body + scrim)
      if (s < effBezel) {
        const gLen = Math.hypot(gx, gy);
        if (gLen > 1e-4) {
          const nx = gx / gLen;
          const ny = gy / gLen;
          const saddleDamp = gLen >= 0.75 ? 1 : gLen <= 0.15 ? 0 : (gLen - 0.15) / 0.6;
          const dot = Math.max(-1, Math.min(1, nx * lut.cosA + ny * lut.sinA));
          const sf = Math.max(0, Math.min(RIM_S_BINS - 1e-4, Math.max(0, s) * invBezelS));
          const df = Math.max(0, Math.min(RIM_D_BINS - 1e-4, (dot + 1) * halfDBins));
          const si = sf | 0;
          const di = df | 0;
          const ts = sf - si;
          const td = df - di;
          const k00 = si * lutStride + di;
          const k10 = k00 + lutStride;
          const h0 = lut.hA[k00] + (lut.hA[k00 + 1] - lut.hA[k00]) * td;
          const h1 = lut.hA[k10] + (lut.hA[k10 + 1] - lut.hA[k10]) * td;
          const s0 = lut.sA[k00] + (lut.sA[k00 + 1] - lut.sA[k00]) * td;
          const s1 = lut.sA[k10] + (lut.sA[k10 + 1] - lut.sA[k10]) * td;
          const hA = (h0 + (h1 - h0) * ts) * saddleDamp;
          const sA = (s0 + (s1 - s0) * ts) * saddleDamp;
          const rimA = hA + sA * (1 - hA);
          if (rimA > 1e-5) {
            const wh = hA;
            const ws = sA * (1 - hA);
            const sumW = wh + ws;
            const lR = (hiRgb.r * wh + shRgb.r * ws) / sumW;
            const lG = (hiRgb.g * wh + shRgb.g * ws) / sumW;
            const lB = (hiRgb.b * wh + shRgb.b * ws) / sumW;
            const outA = rimA + alpha * (1 - rimA);
            r = (lR * rimA + r * alpha * (1 - rimA)) / outA;
            g = (lG * rimA + g * alpha * (1 - rimA)) / outA;
            b = (lB * rimA + b * alpha * (1 - rimA)) / outA;
            alpha = outA;
          }
        }
      }

      const gA = clamp01(alpha * coverage);
      if (hasShadow && coverage < 0.999) {
        const dNear = isTwo
          ? evalTwoCapsuleSmin(x, y - 1, capA, capB, k)
          : evalCapsulesSmin(x, y - 1, caps, k);
        const dFar = isTwo
          ? evalTwoCapsuleSmin(x, y - 6, capA, capB, k)
          : evalCapsulesSmin(x, y - 6, caps, k);
        const shNear = gaussHalfPlane(dNear, 1.5) * (shadowAlpha * 0.52);
        const shFar = gaussHalfPlane(dFar, 9) * (shadowAlpha * 0.72);
        const sA = clamp01(shNear + shFar * (1 - shNear)) * (1 - coverage);
        const outA = clamp01(gA + sA);
        if (outA > 1e-6) {
          data[idx] = Math.round((r * gA + 15 * sA) / outA);
          data[idx + 1] = Math.round((g * gA + 20 * sA) / outA);
          data[idx + 2] = Math.round((b * gA + 32 * sA) / outA);
          data[idx + 3] = Math.round(255 * outA);
        }
      } else {
        data[idx] = Math.round(r);
        data[idx + 1] = Math.round(g);
        data[idx + 2] = Math.round(b);
        data[idx + 3] = Math.round(255 * gA);
      }
    }
  }

  return { width: pw, height: ph, data };
}

/**
 * Pure-math unified SDF shadow + Beer–Lambert tint + scrim + Fresnel rim + edge ring
 * for a 2-capsule union (thin wrapper over `bakePolySminOpticsForCapsules`).
 */
export function bakePolySminOptics(
  widthCss: number,
  heightCss: number,
  a: UnionCapsule,
  b: UnionCapsule,
  k: number,
  params: PolySminOpticsParams,
): Tile {
  return bakePolySminOpticsForCapsules(widthCss, heightCss, [a, b], k, params);
}

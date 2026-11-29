interface GlowCache {
  clientX: number;
  clientY: number;
  radiusPx: number;
  xCss: string;
  yCss: string;
  rCss: string;
}

const glowCache = new WeakMap<HTMLElement, GlowCache>();

/**
 * Updates the DOM `.lgw-touch-glow` radial highlight for Tiers 1–2 without
 * mutating layout or triggering `useLiquidGlass` re-bakes.
 * Caches pointer/radius CSS vars so pure opacity ramp frames touch only `opacity`.
 */
export function paintTouchGlow(
  glowEl: HTMLElement | null,
  hostEl: HTMLElement | null,
  clientX: number,
  clientY: number,
  radiusPx: number,
  intensity: number,
): void {
  if (!glowEl) return;
  const alpha = Math.max(0, Math.min(1, intensity));
  if (alpha <= 0.004 || !hostEl) {
    if (glowEl.style.opacity !== "0") glowEl.style.opacity = "0";
    glowCache.delete(glowEl);
    return;
  }

  const prev = glowCache.get(glowEl);
  const roundedRadius = Math.max(24, radiusPx);
  if (
    !prev ||
    Math.abs(prev.clientX - clientX) > 0.5 ||
    Math.abs(prev.clientY - clientY) > 0.5 ||
    Math.abs(prev.radiusPx - roundedRadius) > 0.5
  ) {
    const rect = hostEl.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) {
      if (glowEl.style.opacity !== "0") glowEl.style.opacity = "0";
      return;
    }
    const xPct =
      clientX !== 0 || clientY !== 0 ? ((clientX - rect.left) / rect.width) * 100 : 50;
    const yPct =
      clientX !== 0 || clientY !== 0 ? ((clientY - rect.top) / rect.height) * 100 : 50;
    const xCss = `${xPct.toFixed(1)}%`;
    const yCss = `${yPct.toFixed(1)}%`;
    const rCss = `${roundedRadius.toFixed(1)}px`;
    if (!prev || prev.xCss !== xCss) glowEl.style.setProperty("--lgw-glow-x", xCss);
    if (!prev || prev.yCss !== yCss) glowEl.style.setProperty("--lgw-glow-y", yCss);
    if (!prev || prev.rCss !== rCss) glowEl.style.setProperty("--lgw-glow-r", rCss);
    glowCache.set(glowEl, {
      clientX,
      clientY,
      radiusPx: roundedRadius,
      xCss,
      yCss,
      rCss,
    });
  }

  const nextOp = alpha.toFixed(3);
  if (glowEl.style.opacity !== nextOp) glowEl.style.opacity = nextOp;
}

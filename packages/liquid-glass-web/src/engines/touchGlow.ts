/**
 * Keeps `.lgw-touch-glow` inert at opacity 0 so pressed/dragged glass stays
 * optically clear (no milky spotlight wash on dark glass or over refracted labels).
 */
export function paintTouchGlow(
  glowEl: HTMLElement | null,
  _hostEl: HTMLElement | null,
  _clientX: number,
  _clientY: number,
  _radiusPx: number,
  _intensity: number,
): void {
  if (!glowEl) return;
  if (glowEl.style.opacity !== "0") glowEl.style.opacity = "0";
}

"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { clamp01 } from "../core/motion.ts";
import { useGlassStage } from "../primitives/context.tsx";

export interface GlassScrollEdgeProps {
  /** Edge the effect sits on (default "bottom"). */
  readonly position?: "bottom" | "top";
  /** Band height in CSS pixels (default 112). */
  readonly height?: number;
  /** CSS color of the tonal fade behind the blur bands. */
  readonly tintColor?: string;
  /** Keep the effect visible when scrolled all the way to the edge (default false). */
  readonly alwaysVisible?: boolean;
  /** Distance in px over which the effect fades near the scroll edge (default 72). */
  readonly fadeDistance?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * Progressive blur at a scroll edge that fades out as content reaches the boundary.
 * Turns off under prefers-reduced-transparency and forced-colors.
 */
export function GlassScrollEdge({
  position = "bottom",
  height = 112,
  tintColor = "var(--paper, #faf8f4)",
  alwaysVisible = false,
  fadeDistance = 72,
  className,
  style,
}: GlassScrollEdgeProps) {
  const stage = useGlassStage();
  const edgeRef = useRef<HTMLDivElement>(null);
  const [intensity, setIntensity] = useState(alwaysVisible ? 1 : 0);

  const safeHeight = Number.isFinite(height) && height > 0 ? height : 112;
  const safeFadeDistance = Number.isFinite(fadeDistance) && fadeDistance > 0 ? fadeDistance : 72;

  useEffect(() => {
    if (alwaysVisible) {
      setIntensity(1);
      return;
    }

    const resolveScrollHost = (): HTMLElement | null =>
      edgeRef.current
        ?.closest(".lgw-stage")
        ?.querySelector<HTMLElement>('[data-lgw-scroll-container="true"]') ??
      document.querySelector<HTMLElement>('[data-lgw-scroll-container="true"]');

    let raf = 0;
    const measure = () => {
      raf = 0;
      const host = resolveScrollHost();
      const useHost = Boolean(host && host.scrollHeight > host.clientHeight + 1);
      let remaining: number;
      if (useHost && host) {
        const scrollTop = host.scrollTop || 0;
        remaining =
          position === "bottom"
            ? Math.max(0, host.scrollHeight - host.clientHeight - scrollTop)
            : Math.max(0, scrollTop);
      } else {
        const doc = document.documentElement;
        const scrollTop = window.scrollY || doc.scrollTop || 0;
        remaining =
          position === "bottom"
            ? Math.max(0, doc.scrollHeight - window.innerHeight - scrollTop)
            : Math.max(0, scrollTop);
      }
      const next = remaining <= 4 ? 0 : clamp01((remaining - 4) / Math.max(16, safeFadeDistance));
      setIntensity((prev) => (Math.abs(prev - next) < 0.015 ? prev : next));
    };

    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(measure);
    };

    const host = resolveScrollHost();
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    host?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(document.documentElement);
    if (host) {
      ro.observe(host);
      if (host.firstElementChild) ro.observe(host.firstElementChild);
    }

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", schedule);
      host?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      ro.disconnect();
    };
  }, [alwaysVisible, safeFadeDistance, position, stage.tier, stage.layoutVersion]);

  const edgeStyle = {
    height: `${safeHeight}px`,
    "--lgw-edge-tint": tintColor,
    "--lgw-edge-opacity": intensity.toFixed(3),
    ...style,
  } as CSSProperties;

  return (
    <div
      ref={edgeRef}
      className={`lgw-scroll-edge lgw-scroll-edge--${position}${className ? ` ${className}` : ""}`}
      style={edgeStyle}
      data-lgw-scroll-edge={position}
      aria-hidden="true"
    >
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--far" />
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--mid" />
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--near" />
      <span className="lgw-scroll-edge__tint" />
    </div>
  );
}

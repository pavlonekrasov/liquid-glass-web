"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { animate, type AnimationPlaybackControls } from "motion/react";
import {
  blendSpringVelocity,
  gelatinousPull,
  glassDeformationForSize,
  velocityStretch,
} from "../core/motion.ts";
import { resolveGlassConfig, type GlassMaterialProps } from "../core/presets.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import { useLiquidGlass } from "../engines/useLiquidGlass.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { hasIcon, iconSlotContent, type GlassAccessibleName, type GlassIconInput } from "./iconSlot.ts";

export type GlassOrbSize = "sm" | "md" | "lg";

export interface GlassOrbProps
  extends GlassMaterialProps,
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children?: ReactNode;
  /** Merges the orb with sibling surfaces inside a GlassContainer. */
  merged?: boolean;
  /** Horizontal offset in px when merged on Tier 0 (default -11). */
  mergeOffsetPx?: number;
  /** Diameter: sm 52px, md 56px, lg 60px (default, matches the compact tab bar). */
  size?: GlassOrbSize;
}

/**
 * An orb drawn from an icon. The orb is icon-only, so it needs an accessible name: `aria-label`
 * or `aria-labelledby`. `children`, when given, win over `icon`.
 */
export type GlassOrbIconProps = GlassOrbProps & { readonly icon: GlassIconInput } & GlassAccessibleName;

const ORB_SIZES: Record<GlassOrbSize, number> = { sm: 52, md: 56, lg: 60 };

/** Circular action button that can merge with sibling surfaces inside <GlassContainer>. */
export function GlassOrb(props: GlassOrbIconProps): ReactElement;
export function GlassOrb(props: GlassOrbProps & { readonly icon?: undefined }): ReactElement;
export function GlassOrb({
  children,
  icon,
  merged = false,
  mergeOffsetPx = -11,
  size = "lg",
  variant,
  shapeProfile,
  refraction,
  dispersion,
  frost,
  interactive,
  adaptiveContrast,
  engine,
  motion,
  optics,
  className,
  style,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  ...rest
}: GlassOrbProps & { readonly icon?: GlassIconInput }): ReactElement {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const orbId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const glowRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [pressed, setPressed] = useState(false);

  const { hasStageSvg } = stage;
  const svgRef = hasStageSvg ? stage.svgHostRef : localSvgRef;

  const config = useMemo(
    () =>
      resolveGlassConfig(
        {
          variant,
          shapeProfile,
          refraction,
          dispersion,
          frost,
          interactive,
          adaptiveContrast,
          engine,
          motion,
          optics,
        },
        stage.config,
      ),
    [
      variant,
      shapeProfile,
      refraction,
      dispersion,
      frost,
      interactive,
      adaptiveContrast,
      engine,
      motion,
      optics,
      stage.config,
    ],
  );

  const useHic = Boolean(stage.hicBridge);
  const frostOnly = stage.tier === "frost" || config.engine === "frost";
  const diameter = ORB_SIZES[size];
  const deform = useMemo(
    () => glassDeformationForSize(diameter, diameter, config.pressCompression),
    [diameter, config.pressCompression],
  );

  useLiquidGlass(btnRef, svgRef, config, {
    role: "surface",
    enabled: !useHic,
    frostOnly,
  });

  const live = useRef({
    offsetX: merged ? mergeOffsetPx : 0,
    vx: 0,
    lastOffsetTime: 0,
    scale: 1,
    pullX: 0,
    pullY: 0,
    pullSx: 1,
    pullSy: 1,
    flightSx: 1,
    flightSy: 1,
    startX: 0,
    startY: 0,
    pressed: false,
    touchX: 0,
    touchY: 0,
    touchGlow: 0,
  });
  const offsetAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const scaleAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const pullAnimsRef = useRef<AnimationPlaybackControls[]>([]);
  const glowAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const releaseCleanupRef = useRef<(() => void) | null>(null);

  const { registerUnionElement, notifyUnionMove } = container;

  const paintOrb = useCallback(
    (syncChrome = false) => {
      const btn = btnRef.current;
      const {
        offsetX,
        scale,
        pullX,
        pullY,
        pullSx,
        pullSy,
        flightSx,
        flightSy,
        touchX,
        touchY,
        touchGlow,
      } = live.current;
      if (btn) {
        const tx = offsetX + pullX;
        const sx = scale * pullSx * flightSx;
        const sy = scale * pullSy * flightSy;
        btn.style.transform = `translate3d(${tx.toFixed(2)}px, ${pullY.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (!stage.hicBridge) {
        paintTouchGlow(
          glowRef.current,
          btn,
          touchX,
          touchY,
          deform.touchGlowRadius,
          config.interactive ? touchGlow : 0,
        );
        if (syncChrome) notifyUnionMove();
        return;
      }
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) {
        stage.hicBridge.removeSurface(`orb-${orbId}`);
        return;
      }
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      stage.hicBridge.upsertSurface(`orb-${orbId}`, {
        kind: "glass",
        morphGroup: container.morphGroup,
        mergeK: container.mergeRadius,
        applyScrim: false,
        cx,
        cy,
        w: r.width,
        h: r.height,
        radius: Math.min(r.width, r.height) / 2,
        touchX: touchX || cx,
        touchY: touchY || cy,
        touchGlow: config.interactive ? touchGlow : 0,
        touchRadius: deform.touchGlowRadius,
      });
      if (syncChrome) stage.hicBridge.requestPaint();
    },
    [
      config.interactive,
      container.mergeRadius,
      container.morphGroup,
      deform.touchGlowRadius,
      notifyUnionMove,
      orbId,
      stage.hicBridge,
    ],
  );

  const stopPullAnims = useCallback(() => {
    for (const c of pullAnimsRef.current) c.stop();
    pullAnimsRef.current = [];
  }, []);

  const animateGlow = useCallback(
    (target: number) => {
      if (!config.interactive) return;
      glowAnimRef.current?.stop();
      if (stage.reducedMotion) {
        live.current.touchGlow = target > 0.5 ? 0.6 : 0;
        paintOrb(false);
        return;
      }
      glowAnimRef.current = animate(live.current.touchGlow, target, {
        ...config.motion.springs.micro,
        onUpdate: (v) => {
          live.current.touchGlow = v;
          paintOrb(false);
        },
      });
    },
    [config.interactive, config.motion.springs.micro, paintOrb, stage.reducedMotion],
  );

  const springPullToRest = useCallback(() => {
    stopPullAnims();
    const l = live.current;
    if (
      Math.abs(l.pullX) < 0.01 &&
      Math.abs(l.pullY) < 0.01 &&
      Math.abs(l.pullSx - 1) < 0.0005 &&
      Math.abs(l.pullSy - 1) < 0.0005
    ) {
      return;
    }
    if (stage.reducedMotion) {
      l.pullX = 0;
      l.pullY = 0;
      l.pullSx = 1;
      l.pullSy = 1;
      paintOrb(true);
      return;
    }
    const sp = config.motion.springs.interactive;
    pullAnimsRef.current = [
      animate(l.pullX, 0, {
        ...sp,
        onUpdate: (v) => {
          l.pullX = v;
          paintOrb(true);
        },
      }),
      animate(l.pullY, 0, {
        ...sp,
        onUpdate: (v) => {
          l.pullY = v;
          paintOrb(true);
        },
      }),
      animate(l.pullSx, 1, {
        ...sp,
        onUpdate: (v) => {
          l.pullSx = v;
          paintOrb(true);
        },
      }),
      animate(l.pullSy, 1, {
        ...sp,
        onUpdate: (v) => {
          l.pullSy = v;
          paintOrb(true);
        },
      }),
    ];
  }, [config.motion.springs.interactive, paintOrb, stage.reducedMotion, stopPullAnims]);

  // Merge / detach spring with mid-flight velocity handoff and velocity-driven squash/stretch
  useEffect(() => {
    offsetAnimRef.current?.stop();
    offsetAnimRef.current = null;

    const targetOffset = merged ? mergeOffsetPx : 0;
    const l = live.current;

    if (stage.reducedMotion) {
      l.offsetX = targetOffset;
      l.vx = 0;
      l.flightSx = 1;
      l.flightSy = 1;
      paintOrb(true);
      return;
    }

    if (Math.abs(l.offsetX - targetOffset) < 0.05 && Math.abs(l.vx) < 5) {
      l.offsetX = targetOffset;
      l.vx = 0;
      l.flightSx = 1;
      l.flightSy = 1;
      paintOrb(true);
      return;
    }

    const initialVelocity = Math.abs(l.vx) > 20 ? l.vx : undefined;
    l.lastOffsetTime = performance.now();
    const maxFlightStretch = deform.maxVelocityStretch * config.motion.elasticity * 0.75;

    offsetAnimRef.current = animate(l.offsetX, targetOffset, {
      ...config.motion.springs.morph,
      ...(initialVelocity !== undefined ? { velocity: initialVelocity } : {}),
      onUpdate: (v) => {
        const now = performance.now();
        const dt = Math.max(8, now - l.lastOffsetTime);
        const vx = blendSpringVelocity(l.offsetX, v, dt);
        l.offsetX = v;
        l.vx = vx;
        l.lastOffsetTime = now;
        if (config.interactive && maxFlightStretch > 0) {
          const stretch = velocityStretch(vx / 1000, maxFlightStretch);
          l.flightSx = 1 + stretch;
          l.flightSy = 1 - stretch * deform.crossAxisRatio;
        } else {
          l.flightSx = 1;
          l.flightSy = 1;
        }
        paintOrb(true);
      },
      onComplete: () => {
        l.offsetX = targetOffset;
        l.vx = 0;
        l.flightSx = 1;
        l.flightSy = 1;
        paintOrb(true);
      },
    });
  }, [
    merged,
    mergeOffsetPx,
    config.interactive,
    config.motion.elasticity,
    config.motion.springs.morph,
    deform.crossAxisRatio,
    deform.maxVelocityStretch,
    stage.reducedMotion,
    useHic,
    paintOrb,
  ]);

  // Tactile press compression spring
  useEffect(() => {
    scaleAnimRef.current?.stop();
    scaleAnimRef.current = null;
    const targetScale =
      pressed && config.interactive && config.pressCompression ? deform.pressScale : 1;

    if (stage.reducedMotion) {
      live.current.scale = targetScale;
      paintOrb(true);
      return;
    }

    scaleAnimRef.current = animate(live.current.scale, targetScale, {
      ...config.motion.springs.micro,
      onUpdate: (v) => {
        live.current.scale = v;
        paintOrb(true);
      },
    });
  }, [
    pressed,
    config.interactive,
    config.pressCompression,
    config.motion.springs.micro,
    deform.pressScale,
    stage.reducedMotion,
    paintOrb,
  ]);

  const releasePress = useCallback(() => {
    if (!live.current.pressed) return;
    live.current.pressed = false;
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = null;
    setPressed(false);
    animateGlow(0);
    springPullToRest();
  }, [animateGlow, springPullToRest]);

  useEffect(() => {
    if (useHic || frostOnly || container.mergeRadius <= 0) return;
    const key = `orb-${orbId}`;
    registerUnionElement(key, btnRef.current);
    const raf = requestAnimationFrame(() => notifyUnionMove());
    return () => {
      cancelAnimationFrame(raf);
      registerUnionElement(key, null);
    };
  }, [useHic, frostOnly, container.mergeRadius, orbId, registerUnionElement, notifyUnionMove]);

  useEffect(() => {
    const bridge = stage.hicBridge;
    if (!bridge) return;
    const onResize = () => paintOrb(false);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      bridge.removeSurface(`orb-${orbId}`);
    };
  }, [stage.hicBridge, orbId, paintOrb]);

  useEffect(() => {
    if (!stage.hicBridge) return;
    paintOrb(false);
    const raf = requestAnimationFrame(() => paintOrb(false));
    return () => cancelAnimationFrame(raf);
  }, [stage.hicBridge, stage.layoutVersion, paintOrb]);

  useEffect(
    () => () => {
      releaseCleanupRef.current?.();
      releaseCleanupRef.current = null;
      offsetAnimRef.current?.stop();
      scaleAnimRef.current?.stop();
      stopPullAnims();
      glowAnimRef.current?.stop();
    },
    [stopPullAnims],
  );

  const scrimStyle: CSSProperties =
    config.adaptiveContrast && stage.legibility
      ? {
          backgroundColor: `rgb(${stage.legibility.scrimRgb[0]} ${stage.legibility.scrimRgb[1]} ${stage.legibility.scrimRgb[2]})`,
          opacity: stage.legibility.scrimAlpha > 0.005 ? stage.legibility.scrimAlpha : 0,
        }
      : { opacity: 0 };

  return (
    <button
      ref={btnRef}
      type="button"
      className={`lgw-glass-surface lgw-orb lgw-orb--${size}${className ? ` ${className}` : ""}`}
      style={style}
      aria-pressed={rest["aria-pressed"] ?? merged}
      onPointerDown={(e) => {
        live.current.pressed = true;
        live.current.startX = e.clientX;
        live.current.startY = e.clientY;
        live.current.touchX = e.clientX;
        live.current.touchY = e.clientY;
        stopPullAnims();
        setPressed(true);
        animateGlow(1);
        releaseCleanupRef.current?.();
        const onUp = () => releasePress();
        window.addEventListener("pointerup", onUp, { once: true });
        window.addEventListener("pointercancel", onUp, { once: true });
        releaseCleanupRef.current = () => {
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        };
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        if (live.current.pressed) {
          live.current.touchX = e.clientX;
          live.current.touchY = e.clientY;
          if (config.interactive && !stage.reducedMotion && config.motion.elasticity > 0) {
            const pull = gelatinousPull(
              e.clientX - live.current.startX,
              e.clientY - live.current.startY,
              diameter,
              diameter,
              config.motion.elasticity,
            );
            live.current.pullX = pull.tx;
            live.current.pullY = pull.ty;
            live.current.pullSx = pull.sx;
            live.current.pullSy = pull.sy;
          }
          paintOrb(true);
        }
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        releasePress();
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        releasePress();
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        releasePress();
        onPointerCancel?.(e);
      }}
      {...rest}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}
      <span className="lgw-scrim" style={scrimStyle} aria-hidden="true" />
      <span ref={glowRef} className="lgw-touch-glow" aria-hidden="true" />
      {children === undefined && hasIcon(icon) ? (
        <span className="lgw-orb__icon" aria-hidden="true" {...iconSlotContent(icon, `${orbId}-icon`)} />
      ) : (
        children
      )}
    </button>
  );
}

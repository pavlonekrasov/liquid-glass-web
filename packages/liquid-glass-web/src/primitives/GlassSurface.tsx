"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { animate, type AnimationPlaybackControls } from "motion/react";
import { gelatinousPull, glassDeformationForSize } from "../core/motion.ts";
import { resolveGlassConfig, type GlassMaterialProps } from "../core/presets.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import { useLiquidGlass, type LiquidGlassDiagnostics } from "../engines/useLiquidGlass.ts";
import { useGlassContainer, useGlassStage } from "./context.tsx";

export interface GlassSurfaceProps
  extends GlassMaterialProps,
    Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children?: ReactNode;
  /** Applies the stage's legibility scrim to this surface (default true). */
  applyScrim?: boolean;
  /** Corner radius in CSS px or CSS length (default "999px" capsule). */
  radius?: number | string;
  onDiagnostics?: (diag: LiquidGlassDiagnostics | null) => void;
}

/** Glass surface primitive. Works on every tier and merges inside GlassContainer. */
export function GlassSurface({
  children,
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
  applyScrim = true,
  radius,
  onDiagnostics,
  className,
  style,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  ...rest
}: GlassSurfaceProps) {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const surfaceId = useId();
  const elRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);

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

  const { diag } = useLiquidGlass(elRef, svgRef, config, {
    role: "surface",
    enabled: !useHic,
    frostOnly,
  });

  useEffect(() => {
    onDiagnostics?.(diag);
  }, [diag, onDiagnostics]);

  const touchRef = useRef({
    x: 0,
    y: 0,
    startX: 0,
    startY: 0,
    glow: 0,
    scale: 1,
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
    pressed: false,
  });
  const glowAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const deformAnimsRef = useRef<AnimationPlaybackControls[]>([]);
  const releaseCleanupRef = useRef<(() => void) | null>(null);
  const baseTransformRef = useRef<string>(style?.transform ?? "");
  baseTransformRef.current = style?.transform ?? "";

  const { registerUnionElement, notifyUnionMove } = container;

  const pushHic = useCallback(() => {
    const el = elRef.current;
    const t = touchRef.current;

    if (el) {
      const atRest =
        Math.abs(t.tx) < 0.01 &&
        Math.abs(t.ty) < 0.01 &&
        Math.abs(t.scale * t.sx - 1) < 0.0005 &&
        Math.abs(t.scale * t.sy - 1) < 0.0005;
      if (atRest) {
        if (el.style.transform !== baseTransformRef.current) {
          el.style.transform = baseTransformRef.current;
        }
      } else {
        const motionTransform = `translate3d(${t.tx.toFixed(2)}px, ${t.ty.toFixed(2)}px, 0) scale(${(t.scale * t.sx).toFixed(4)}, ${(t.scale * t.sy).toFixed(4)})`;
        el.style.transform = baseTransformRef.current
          ? `${baseTransformRef.current} ${motionTransform}`
          : motionTransform;
      }
    }

    const bridge = stage.hicBridge;
    if (!bridge) {
      if (el) {
        const deform = glassDeformationForSize(
          el.offsetWidth || 160,
          el.offsetHeight || 56,
          config.pressCompression,
        );
        paintTouchGlow(
          glowRef.current,
          el,
          t.x,
          t.y,
          deform.touchGlowRadius,
          config.interactive ? t.glow : 0,
        );
      }
      notifyUnionMove();
      return;
    }
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return;
    const cs = getComputedStyle(el);
    const firstR = cs.borderTopLeftRadius.trim().split(/\s+/)[0] ?? "";
    const parsedR = Number.parseFloat(firstR);
    const cssR = Number.isFinite(parsedR)
      ? firstR.endsWith("%")
        ? (parsedR / 100) * r.width
        : parsedR
      : Math.min(r.width, r.height) / 2;
    const effR = Math.max(0, Math.min(cssR, r.width / 2, r.height / 2));
    const deform = glassDeformationForSize(r.width, r.height, config.pressCompression);
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    bridge.upsertSurface(`surface-${surfaceId}`, {
      kind: "glass",
      morphGroup: container.morphGroup,
      mergeK: container.mergeRadius,
      applyScrim,
      cx,
      cy,
      w: r.width,
      h: r.height,
      radius: effR,
      touchX: t.x || cx,
      touchY: t.y || cy,
      touchGlow: config.interactive ? t.glow : 0,
      touchRadius: deform.touchGlowRadius,
    });
  }, [
    applyScrim,
    config.interactive,
    config.pressCompression,
    container.mergeRadius,
    container.morphGroup,
    notifyUnionMove,
    stage.hicBridge,
    surfaceId,
  ]);

  const styleBorderRadius = style?.borderRadius;
  const styleTopLeftRadius = style?.borderTopLeftRadius;
  const styleStartStartRadius = style?.borderStartStartRadius;

  useEffect(() => {
    if (useHic || frostOnly || container.mergeRadius <= 0) return;
    const key = `surface-${surfaceId}`;
    registerUnionElement(key, elRef.current);
    const raf = requestAnimationFrame(() => notifyUnionMove());
    return () => {
      cancelAnimationFrame(raf);
      registerUnionElement(key, null);
    };
  }, [useHic, frostOnly, container.mergeRadius, surfaceId, registerUnionElement, notifyUnionMove]);

  useEffect(() => {
    if (useHic || frostOnly || container.mergeRadius <= 0) return;
    notifyUnionMove();
  }, [
    useHic,
    frostOnly,
    container.mergeRadius,
    notifyUnionMove,
    radius,
    styleBorderRadius,
    styleTopLeftRadius,
    styleStartStartRadius,
    className,
  ]);

  useEffect(() => {
    const bridge = stage.hicBridge;
    if (!bridge) return;
    const el = elRef.current;
    const ro = el ? new ResizeObserver(pushHic) : null;
    if (el && ro) ro.observe(el);
    let mo: MutationObserver | null = null;
    if (el && typeof MutationObserver !== "undefined") {
      const readRadiusKey = () =>
        `${el.style.borderRadius}|${el.style.borderTopLeftRadius}|${el.style.getPropertyValue("border-start-start-radius")}|${el.className}`;
      let lastKey = readRadiusKey();
      mo = new MutationObserver(() => {
        const nextKey = readRadiusKey();
        if (nextKey !== lastKey) {
          lastKey = nextKey;
          pushHic();
        }
      });
      mo.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
    }
    window.addEventListener("resize", pushHic);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", pushHic);
      bridge.removeSurface(`surface-${surfaceId}`);
    };
  }, [stage.hicBridge, pushHic, surfaceId]);

  useEffect(() => {
    if (!stage.hicBridge) return;
    pushHic();
    const raf = requestAnimationFrame(pushHic);
    return () => cancelAnimationFrame(raf);
  }, [
    stage.hicBridge,
    stage.layoutVersion,
    pushHic,
    radius,
    styleBorderRadius,
    styleTopLeftRadius,
    styleStartStartRadius,
    className,
  ]);

  const stopDeformAnims = useCallback(() => {
    for (const c of deformAnimsRef.current) c.stop();
    deformAnimsRef.current = [];
  }, []);

  const animateGlow = useCallback(
    (target: number) => {
      if (!config.interactive) return;
      glowAnimRef.current?.stop();
      if (stage.reducedMotion) {
        touchRef.current.glow = target > 0.5 ? 0.5 : 0;
        pushHic();
        return;
      }
      glowAnimRef.current = animate(touchRef.current.glow, target, {
        ...config.motion.springs.micro,
        onUpdate: (v) => {
          touchRef.current.glow = v;
          pushHic();
        },
      });
    },
    [config.interactive, config.motion.springs.micro, pushHic, stage.reducedMotion],
  );

  const springDeformTo = useCallback(
    (targetScale: number, targetTx: number, targetTy: number, targetSx: number, targetSy: number, release: boolean) => {
      stopDeformAnims();
      const t = touchRef.current;
      if (stage.reducedMotion || !config.interactive) {
        t.scale = 1;
        t.tx = 0;
        t.ty = 0;
        t.sx = 1;
        t.sy = 1;
        pushHic();
        return;
      }
      const sp = release ? config.motion.springs.interactive : config.motion.springs.micro;
      deformAnimsRef.current = [
        animate(t.scale, targetScale, {
          ...sp,
          onUpdate: (v) => {
            t.scale = v;
            pushHic();
          },
        }),
        animate(t.tx, targetTx, {
          ...sp,
          onUpdate: (v) => {
            t.tx = v;
            pushHic();
          },
        }),
        animate(t.ty, targetTy, {
          ...sp,
          onUpdate: (v) => {
            t.ty = v;
            pushHic();
          },
        }),
        animate(t.sx, targetSx, {
          ...sp,
          onUpdate: (v) => {
            t.sx = v;
            pushHic();
          },
        }),
        animate(t.sy, targetSy, {
          ...sp,
          onUpdate: (v) => {
            t.sy = v;
            pushHic();
          },
        }),
      ];
    },
    [
      config.interactive,
      config.motion.springs.interactive,
      config.motion.springs.micro,
      pushHic,
      stage.reducedMotion,
      stopDeformAnims,
    ],
  );

  const releasePress = useCallback(() => {
    if (!touchRef.current.pressed) return;
    touchRef.current.pressed = false;
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = null;
    animateGlow(0);
    springDeformTo(1, 0, 0, 1, 1, true);
  }, [animateGlow, springDeformTo]);

  useEffect(
    () => () => {
      releaseCleanupRef.current?.();
      releaseCleanupRef.current = null;
      glowAnimRef.current?.stop();
      stopDeformAnims();
    },
    [stopDeformAnims],
  );

  const scrimStyle: CSSProperties =
    applyScrim && config.adaptiveContrast && stage.legibility
      ? {
          backgroundColor: `rgb(${stage.legibility.scrimRgb[0]} ${stage.legibility.scrimRgb[1]} ${stage.legibility.scrimRgb[2]})`,
          opacity: stage.legibility.scrimAlpha > 0.005 ? stage.legibility.scrimAlpha : 0,
        }
      : { opacity: 0 };

  const mergedStyle: CSSProperties = {
    ...(radius !== undefined
      ? { borderRadius: typeof radius === "number" ? `${radius}px` : radius }
      : {}),
    ...style,
  };

  return (
    <div
      ref={elRef}
      className={className ? `lgw-glass-surface ${className}` : "lgw-glass-surface"}
      style={mergedStyle}
      onPointerDown={(e) => {
        touchRef.current.pressed = true;
        touchRef.current.x = e.clientX;
        touchRef.current.y = e.clientY;
        touchRef.current.startX = e.clientX;
        touchRef.current.startY = e.clientY;
        animateGlow(1);
        if (config.interactive && config.pressCompression && !stage.reducedMotion) {
          const el = elRef.current;
          const deform = glassDeformationForSize(
            el?.offsetWidth || 160,
            el?.offsetHeight || 56,
            config.pressCompression,
          );
          springDeformTo(deform.pressScale, 0, 0, 1, 1, false);
        }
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
        if (touchRef.current.pressed) {
          touchRef.current.x = e.clientX;
          touchRef.current.y = e.clientY;
          if (config.interactive && !stage.reducedMotion && config.motion.elasticity > 0) {
            const el = elRef.current;
            const pull = gelatinousPull(
              e.clientX - touchRef.current.startX,
              e.clientY - touchRef.current.startY,
              el?.offsetWidth || 160,
              el?.offsetHeight || 56,
              config.motion.elasticity,
            );
            touchRef.current.tx = pull.tx;
            touchRef.current.ty = pull.ty;
            touchRef.current.sx = pull.sx;
            touchRef.current.sy = pull.sy;
          }
          pushHic();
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
      {applyScrim && <span className="lgw-scrim" style={scrimStyle} aria-hidden="true" />}
      <span ref={glowRef} className="lgw-touch-glow" aria-hidden="true" />
      {children}
    </div>
  );
}

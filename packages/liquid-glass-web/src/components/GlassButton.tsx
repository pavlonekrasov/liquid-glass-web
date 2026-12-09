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
import { gelatinousPull, glassDeformationForSize } from "../core/motion.ts";
import { resolveGlassConfig, type GlassMaterialProps } from "../core/presets.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import { useLiquidGlass } from "../engines/useLiquidGlass.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { hasIcon, iconSlotContent, type GlassAccessibleName, type GlassIconInput } from "./iconSlot.ts";

export type GlassButtonSize = "sm" | "md" | "lg";

export interface GlassButtonProps
  extends GlassMaterialProps,
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children?: ReactNode;
  size?: GlassButtonSize;
  /** Icon before the label: a React node or a `GlassIconDescriptor`. */
  leadingIcon?: GlassIconInput;
  /** Icon after the label. */
  trailingIcon?: GlassIconInput;
}

/**
 * A square, icon-only button. Its icon is `aria-hidden`, so it needs an accessible name:
 * `aria-label` or `aria-labelledby`.
 */
export type GlassIconOnlyButtonProps = GlassButtonProps & { readonly iconOnly: true } & GlassAccessibleName;

/** Capsule button with a 44px minimum touch target and press feedback. */
export function GlassButton(props: GlassIconOnlyButtonProps): ReactElement;
export function GlassButton(props: GlassButtonProps & { readonly iconOnly?: false }): ReactElement;
export function GlassButton({
  children,
  size = "md",
  leadingIcon,
  trailingIcon,
  iconOnly = false,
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
}: GlassButtonProps & { readonly iconOnly?: boolean }): ReactElement {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const btnId = useId();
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

  useLiquidGlass(btnRef, svgRef, config, {
    role: "surface",
    enabled: !useHic,
    frostOnly,
  });

  const live = useRef({
    scale: 1,
    pullX: 0,
    pullY: 0,
    pullSx: 1,
    pullSy: 1,
    startX: 0,
    startY: 0,
    pressed: false,
    touchX: 0,
    touchY: 0,
    touchGlow: 0,
  });
  const scaleAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const pullAnimsRef = useRef<AnimationPlaybackControls[]>([]);
  const glowAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const releaseCleanupRef = useRef<(() => void) | null>(null);

  const { registerUnionElement, notifyUnionMove } = container;

  const paintBtn = useCallback(
    (syncChrome = false) => {
      const btn = btnRef.current;
      const { scale, pullX, pullY, pullSx, pullSy, touchX, touchY, touchGlow } = live.current;
      if (btn) {
        const sx = scale * pullSx;
        const sy = scale * pullSy;
        btn.style.transform = `translate3d(${pullX.toFixed(2)}px, ${pullY.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (!stage.hicBridge) {
        if (btn) {
          const deform = glassDeformationForSize(
            btn.offsetWidth || 120,
            btn.offsetHeight || 46,
            config.pressCompression,
          );
          paintTouchGlow(
            glowRef.current,
            btn,
            touchX,
            touchY,
            deform.touchGlowRadius,
            config.interactive ? touchGlow : 0,
          );
        }
        if (syncChrome) notifyUnionMove();
        return;
      }
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) {
        stage.hicBridge.removeSurface(`btn-${btnId}`);
        return;
      }
      const deform = glassDeformationForSize(r.width, r.height, config.pressCompression);
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      stage.hicBridge.upsertSurface(`btn-${btnId}`, {
        kind: "glass",
        morphGroup: container.morphGroup,
        mergeK: container.mergeRadius,
        applyScrim: true,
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
      btnId,
      config.interactive,
      config.pressCompression,
      container.mergeRadius,
      container.morphGroup,
      notifyUnionMove,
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
        live.current.touchGlow = target > 0.5 ? 0.55 : 0;
        paintBtn(false);
        return;
      }
      glowAnimRef.current = animate(live.current.touchGlow, target, {
        ...config.motion.springs.micro,
        onUpdate: (v) => {
          live.current.touchGlow = v;
          paintBtn(false);
        },
      });
    },
    [config.interactive, config.motion.springs.micro, paintBtn, stage.reducedMotion],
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
      paintBtn(true);
      return;
    }
    const sp = config.motion.springs.interactive;
    pullAnimsRef.current = [
      animate(l.pullX, 0, {
        ...sp,
        onUpdate: (v) => {
          l.pullX = v;
          paintBtn(true);
        },
      }),
      animate(l.pullY, 0, {
        ...sp,
        onUpdate: (v) => {
          l.pullY = v;
          paintBtn(true);
        },
      }),
      animate(l.pullSx, 1, {
        ...sp,
        onUpdate: (v) => {
          l.pullSx = v;
          paintBtn(true);
        },
      }),
      animate(l.pullSy, 1, {
        ...sp,
        onUpdate: (v) => {
          l.pullSy = v;
          paintBtn(true);
        },
      }),
    ];
  }, [config.motion.springs.interactive, paintBtn, stage.reducedMotion, stopPullAnims]);

  useEffect(() => {
    scaleAnimRef.current?.stop();
    const btn = btnRef.current;
    const deform = glassDeformationForSize(
      btn?.offsetWidth || 120,
      btn?.offsetHeight || 46,
      config.pressCompression,
    );
    const target = pressed && config.interactive && config.pressCompression ? deform.pressScale : 1;
    if (stage.reducedMotion) {
      live.current.scale = target;
      paintBtn(true);
      return;
    }
    scaleAnimRef.current = animate(live.current.scale, target, {
      ...config.motion.springs.micro,
      onUpdate: (v) => {
        live.current.scale = v;
        paintBtn(true);
      },
    });
  }, [
    pressed,
    config.interactive,
    config.pressCompression,
    config.motion.springs.micro,
    stage.reducedMotion,
    paintBtn,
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
    const key = `btn-${btnId}`;
    registerUnionElement(key, btnRef.current);
    const raf = requestAnimationFrame(() => notifyUnionMove());
    return () => {
      cancelAnimationFrame(raf);
      registerUnionElement(key, null);
    };
  }, [useHic, frostOnly, container.mergeRadius, btnId, registerUnionElement, notifyUnionMove]);

  useEffect(() => {
    const bridge = stage.hicBridge;
    if (!bridge) return;
    const onResize = () => paintBtn(false);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      bridge.removeSurface(`btn-${btnId}`);
    };
  }, [stage.hicBridge, btnId, paintBtn]);

  useEffect(() => {
    if (!stage.hicBridge) return;
    paintBtn(false);
    const raf = requestAnimationFrame(() => paintBtn(false));
    return () => cancelAnimationFrame(raf);
  }, [stage.hicBridge, stage.layoutVersion, paintBtn]);

  useEffect(
    () => () => {
      releaseCleanupRef.current?.();
      releaseCleanupRef.current = null;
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

  const showLeading = hasIcon(leadingIcon);
  // An icon-only button shows one icon: the leading one, else the trailing one.
  const showTrailing = hasIcon(trailingIcon) && !(iconOnly && showLeading);
  const iconClasses = `${showLeading || showTrailing ? " lgw-button--has-icon" : ""}${iconOnly ? " lgw-button--icon-only" : ""}`;

  return (
    <button
      ref={btnRef}
      type={rest.type ?? "button"}
      className={`lgw-glass-surface lgw-button lgw-button--${size}${iconClasses}${className ? ` ${className}` : ""}`}
      style={style}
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
            const btn = btnRef.current;
            const pull = gelatinousPull(
              e.clientX - live.current.startX,
              e.clientY - live.current.startY,
              btn?.offsetWidth || 120,
              btn?.offsetHeight || 46,
              config.motion.elasticity,
            );
            live.current.pullX = pull.tx;
            live.current.pullY = pull.ty;
            live.current.pullSx = pull.sx;
            live.current.pullSy = pull.sy;
          }
          paintBtn(true);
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
      {showLeading && (
        <span
          className="lgw-button__icon lgw-button__icon--leading"
          aria-hidden="true"
          {...iconSlotContent(leadingIcon, `${btnId}-lead`)}
        />
      )}
      {children}
      {showTrailing && (
        <span
          className="lgw-button__icon lgw-button__icon--trailing"
          aria-hidden="true"
          {...iconSlotContent(trailingIcon, `${btnId}-trail`)}
        />
      )}
    </button>
  );
}

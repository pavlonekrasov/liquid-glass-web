"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { animate, type AnimationPlaybackControls } from "motion/react";
import {
  blendSpringVelocity,
  clamp01,
  decayDragVelocity,
  GLASS_PHYSICS,
  glassDeformationForSize,
  resolveGlassTransitionMode,
  rubberband,
  smoothDragVelocity,
  smoothstep,
  stepDragStretch,
  velocityStretch,
  type InteractionSource,
} from "../core/motion.ts";
import {
  resolveGlassConfig,
  type GlassMaterialProps,
  type ResolvedGlassConfig,
} from "../core/presets.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import { useLiquidGlass } from "../engines/useLiquidGlass.ts";
import { useGlassStage } from "../primitives/context.tsx";
import { hasIcon, iconSlotContent, type GlassIconInput } from "./iconSlot.ts";

const TRACK_W = 156;
const TRACK_H = 6;
const THUMB_W = 32;
const THUMB_H = 20;
const LOUPE_W = 46;
const LOUPE_H = 32;
const MIN_CX = THUMB_W / 2;
const MAX_CX = TRACK_W - THUMB_W / 2;
const TRAVEL_X = MAX_CX - MIN_CX;

const HANDOFF_HI = 0.36;
const HANDOFF_LO = 0.04;

export interface GlassSliderProps extends GlassMaterialProps {
  /** Slider value in [min, max] (defaults to normalized [0, 1]). */
  readonly value: number;
  readonly onValueChange: (next: number) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly "aria-label"?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  /**
   * Glyph before the track (a quiet speaker, a dim sun). Decorative unless `onMinIconClick` is
   * given. With either icon, `className` and `style` go on the row that holds icons and slider.
   */
  readonly minIcon?: GlassIconInput;
  /** Glyph after the track (a loud speaker, a bright sun). Decorative unless `onMaxIconClick` is given. */
  readonly maxIcon?: GlassIconInput;
  /** Makes the min icon a button that sets the value to `min`, then calls this. */
  readonly onMinIconClick?: () => void;
  /** Makes the max icon a button that sets the value to `max`, then calls this. */
  readonly onMaxIconClick?: () => void;
  /** Accessible name of the min icon button. Default: `Minimum ${aria-label}`. */
  readonly minIconLabel?: string;
  /** Accessible name of the max icon button. Default: `Maximum ${aria-label}`. */
  readonly maxIconLabel?: string;
}

/**
 * Glass slider (role="slider"). The thumb rests as a white pill and lifts into a
 * refracting bead while you drag.
 */
export function GlassSlider({
  value,
  onValueChange,
  min = 0,
  max = 1,
  step,
  "aria-label": ariaLabel = "Slider",
  disabled = false,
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
  minIcon,
  maxIcon,
  onMinIconClick,
  onMaxIconClick,
  minIconLabel,
  maxIconLabel,
}: GlassSliderProps) {
  const stage = useGlassStage();
  const instanceId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const loupeGlowRef = useRef<HTMLSpanElement>(null);
  const ghostTrackRef = useRef<HTMLDivElement>(null);
  const ghostFillRef = useRef<HTMLDivElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);

  const { hasStageSvg } = stage;
  const svgRef = hasStageSvg ? stage.svgHostRef : localSvgRef;

  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max >= safeMin ? max : safeMin;
  const safeValue = Number.isFinite(value)
    ? Math.min(safeMax, Math.max(safeMin, value))
    : safeMin;
  const span = Math.max(1e-6, safeMax - safeMin);
  const normalized = safeMax > safeMin ? clamp01((safeValue - safeMin) / span) : 0;
  const emitNormalized = useCallback(
    (norm: number) => {
      let next = safeMin + clamp01(norm) * (safeMax - safeMin);
      if (step && Number.isFinite(step) && step > 0) {
        next = Math.round((next - safeMin) / step) * step + safeMin;
      }
      onValueChange(Math.min(safeMax, Math.max(safeMin, Number(next.toFixed(6)))));
    },
    [safeMax, safeMin, onValueChange, step],
  );

  const [pressed, setPressed] = useState(false);

  const baseConfig = useMemo(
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
  const frostOnly = stage.tier === "frost" || baseConfig.engine === "frost";
  const useContentPath =
    !useHic &&
    !frostOnly &&
    (stage.tier === "svg-content" || baseConfig.engine === "svg-content" || baseConfig.engine === "gpu-scene");

  const deform = useMemo(
    () => glassDeformationForSize(THUMB_W, THUMB_H, baseConfig.pressCompression),
    [baseConfig.pressCompression],
  );

  const sliderConfig = useMemo<ResolvedGlassConfig>(
    () => ({
      ...baseConfig,
      loupeBezel: Math.min(10, baseConfig.loupeBezel),
      loupeThickness: Math.min(15, baseConfig.loupeThickness),
      loupeDispersion: baseConfig.loupeDispersion * 0.85,
      edgeRingAlpha: Math.max(0.14, baseConfig.edgeRingAlpha),
      edgeRingLight: baseConfig.edgeRingLight,
    }),
    [baseConfig],
  );

  useLiquidGlass(loupeRef, svgRef, sliderConfig, {
    role: "loupe",
    enabled: !useHic,
    contentPath: useContentPath,
    frostOnly,
    scaleMultiplier: 1.0,
    blurOverride: 0,
    tintAlphaOverride: 0.03,
  });

  const live = useRef({
    cx: MIN_CX + normalized * TRAVEL_X,
    vx: 0,
    lastCxTime: 0,
    fill: normalized,
    lift: 0,
    stretchX: 1,
    stretchY: 1,
    touchX: 0,
    touchY: 0,
    touchGlow: 0,
  });
  const anims = useRef<AnimationPlaybackControls[]>([]);
  const glowAnim = useRef<AnimationPlaybackControls | null>(null);
  const dragStretchRafRef = useRef(0);
  const dragStretchLastRef = useRef(0);
  const releaseVelocityRef = useRef(0);
  const lastSourceRef = useRef<InteractionSource>("pointer");

  const dragRef = useRef({
    active: false,
    pointerId: -1,
    grabOffsetX: 0,
    lastX: 0,
    lastTime: 0,
    vxPxPerSec: 0,
  });

  const paint = useCallback(() => {
    const { cx, fill, lift, stretchX, stretchY, touchX, touchY, touchGlow } = live.current;
    const restSx = THUMB_W / LOUPE_W;
    const restSy = THUMB_H / LOUPE_H;
    const safeLift = Math.max(-0.04, lift);
    const sx = (restSx + (1 - restSx) * safeLift) * stretchX;
    const sy = (restSy + (1 - restSy) * safeLift) * stretchY;

    const loupeOp = stage.reducedMotion ? 0 : smoothstep(HANDOFF_LO, HANDOFF_HI, lift);
    const thumbOp = stage.reducedMotion ? 1 : 1 - smoothstep(0.02, HANDOFF_HI * 0.9, lift);

    if (loupeRef.current) {
      loupeRef.current.style.transform = `translate3d(${cx.toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      loupeRef.current.style.opacity = loupeOp.toFixed(3);
    }

    const thumbSx = (LOUPE_W * sx) / THUMB_W;
    const thumbSy = (LOUPE_H * sy) / THUMB_H;
    if (thumbRef.current) {
      thumbRef.current.style.transform = `translate3d(${cx.toFixed(2)}px, 0, 0) scale(${thumbSx.toFixed(4)}, ${thumbSy.toFixed(4)})`;
      thumbRef.current.style.opacity = thumbOp.toFixed(3);
    }

    const fillPct = `${(clamp01(fill) * 100).toFixed(2)}%`;
    if (fillRef.current) fillRef.current.style.width = fillPct;

    if (ghostTrackRef.current && useContentPath) {
      const lx = loupeRef.current?.clientLeft ?? 0;
      const ly = loupeRef.current?.clientTop ?? 0;
      const ox = -(cx - LOUPE_W / 2) - lx;
      const oy = (LOUPE_H - TRACK_H) / 2 - ly;
      ghostTrackRef.current.style.marginLeft = `${ox.toFixed(2)}px`;
      ghostTrackRef.current.style.marginTop = `${oy.toFixed(2)}px`;
    }
    if (ghostFillRef.current && useContentPath) {
      ghostFillRef.current.style.width = fillPct;
    }

    const activeGlow = baseConfig.interactive ? touchGlow : 0;
    if (!stage.hicBridge) {
      paintTouchGlow(
        loupeGlowRef.current,
        loupeRef.current,
        touchX,
        touchY,
        deform.touchGlowRadius,
        activeGlow * loupeOp,
      );
      return;
    }

    if (trackRef.current) {
      const r = trackRef.current.getBoundingClientRect();
      const knobViewportX = r.left + cx;
      const trackCy = r.top + r.height / 2;
      const glowX = touchX || knobViewportX;
      const glowY = touchY || trackCy;

      stage.hicBridge.upsertSurface(`slider-${instanceId}`, {
        kind: "slider-track",
        cx: r.left + r.width / 2,
        cy: trackCy,
        w: TRACK_W,
        h: TRACK_H,
        radius: TRACK_H / 2,
        fill: clamp01(fill),
        knobCx: knobViewportX,
        knobW: THUMB_W,
        knobH: THUMB_H,
        knobScaleX: thumbSx,
        knobScaleY: thumbSy,
        knobAlpha: thumbOp,
        touchX: glowX,
        touchY: glowY,
        touchGlow: activeGlow,
        touchRadius: deform.touchGlowRadius,
      });

      stage.hicBridge.upsertLoupe(`slider-loupe-${instanceId}`, {
        cx: knobViewportX,
        cy: trackCy,
        nativeW: LOUPE_W,
        nativeH: LOUPE_H,
        scaleX: sx,
        scaleY: sy,
        alpha: loupeOp,
        pressGain: deform.pressOpticalGain,
        bezel: Math.min(10, baseConfig.loupeBezel),
        thickness: Math.min(15, baseConfig.loupeThickness),
        dispersionScale: 0.85,
        tintAlpha: 0.03,
        ringAlpha: Math.max(0.16, baseConfig.edgeRingAlpha + 0.04),
        touchX: glowX,
        touchY: glowY,
        touchGlow: activeGlow,
        touchRadius: deform.touchGlowRadius,
      });
    }
  }, [
    baseConfig.edgeRingAlpha,
    baseConfig.interactive,
    baseConfig.loupeBezel,
    baseConfig.loupeThickness,
    deform.pressOpticalGain,
    deform.touchGlowRadius,
    instanceId,
    stage.hicBridge,
    stage.reducedMotion,
    useContentPath,
  ]);

  const stopDragStretch = useCallback(() => {
    if (dragStretchRafRef.current) {
      cancelAnimationFrame(dragStretchRafRef.current);
      dragStretchRafRef.current = 0;
    }
  }, []);

  const stopAnims = useCallback(() => {
    stopDragStretch();
    for (const c of anims.current) c.stop();
    anims.current = [];
  }, [stopDragStretch]);

  const animateTouchGlow = useCallback(
    (target: number) => {
      if (!baseConfig.interactive) return;
      glowAnim.current?.stop();
      if (stage.reducedMotion) {
        live.current.touchGlow = target > 0.5 ? 0.6 : 0;
        paint();
        return;
      }
      glowAnim.current = animate(live.current.touchGlow, target, {
        ...baseConfig.motion.springs.micro,
        onUpdate: (v) => {
          live.current.touchGlow = v;
          paint();
        },
      });
    },
    [baseConfig.interactive, baseConfig.motion.springs.micro, paint, stage.reducedMotion],
  );

  useLayoutEffect(() => {
    live.current.cx = MIN_CX + normalized * TRAVEL_X;
    live.current.fill = normalized;
    live.current.lift = 0;
    live.current.stretchX = 1;
    live.current.stretchY = 1;
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useContentPath, useHic]);

  useEffect(() => {
    const bridge = stage.hicBridge;
    if (!bridge) return;
    const onResize = () => paint();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      bridge.removeSurface(`slider-${instanceId}`);
      bridge.removeLoupe(`slider-loupe-${instanceId}`);
    };
  }, [stage.hicBridge, instanceId, paint]);

  useEffect(() => {
    if (!stage.hicBridge) return;
    paint();
    const raf = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(raf);
  }, [stage.hicBridge, stage.layoutVersion, paint]);

  useEffect(() => {
    if (dragRef.current.active) return;

    const targetCx = MIN_CX + normalized * TRAVEL_X;
    const springs = baseConfig.motion.springs;
    const prevFlightVx = live.current.vx;
    const releaseVel = releaseVelocityRef.current;
    releaseVelocityRef.current = 0;
    const mode = resolveGlassTransitionMode(lastSourceRef.current, stage.reducedMotion);
    stopAnims();

    if (mode === "instant") {
      live.current.cx = targetCx;
      live.current.vx = 0;
      live.current.fill = normalized;
      live.current.lift = 0;
      live.current.stretchX = 1;
      live.current.stretchY = 1;
      paint();
      return;
    }

    if (mode === "reduced") {
      // Reduce Motion: no lift or stretch, but the thumb and fill still move on the
      // critically damped snappy spring instead of jumping.
      live.current.vx = 0;
      live.current.lift = 0;
      live.current.stretchX = 1;
      live.current.stretchY = 1;
      anims.current = [
        animate(live.current.cx, targetCx, {
          ...springs.snappy,
          onUpdate: (v) => {
            live.current.cx = v;
            live.current.fill = clamp01((v - MIN_CX) / TRAVEL_X);
            paint();
          },
          onComplete: () => {
            live.current.cx = targetCx;
            live.current.fill = normalized;
            paint();
          },
        }),
      ];
      paint();
      return;
    }

    if (pressed) {
      anims.current = [
        animate(live.current.lift, 1, {
          ...springs.loupeLift,
          onUpdate: (v) => {
            live.current.lift = v;
            paint();
          },
        }),
      ];
      return;
    }

    const incomingVelocity =
      Math.abs(releaseVel) > 40
        ? releaseVel
        : mode === "full-liquid" && Math.abs(prevFlightVx) > 40
          ? prevFlightVx
          : 0;
    const hasMomentum = Math.abs(incomingVelocity) > 40;
    const settleSpring =
      mode === "snappy-no-loupe"
        ? springs.snappy
        : hasMomentum
          ? { ...springs.interactive, velocity: incomingVelocity }
          : springs.interactive;
    live.current.lastCxTime = performance.now();

    anims.current = [
      animate(live.current.cx, targetCx, {
        ...settleSpring,
        onUpdate: (v) => {
          const now = performance.now();
          const dt = Math.max(8, now - live.current.lastCxTime);
          live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
          live.current.lastCxTime = now;
          live.current.cx = v;
          live.current.fill = clamp01((v - MIN_CX) / TRAVEL_X);
          paint();
        },
        onComplete: () => {
          live.current.vx = 0;
        },
      }),
      animate(live.current.lift, 0, {
        ...springs.loupeSettle,
        onUpdate: (v) => {
          live.current.lift = v;
          paint();
        },
      }),
      animate(live.current.stretchX, 1, {
        ...springs.snappy,
        onUpdate: (v) => {
          live.current.stretchX = v;
          paint();
        },
      }),
      animate(live.current.stretchY, 1, {
        ...springs.snappy,
        onUpdate: (v) => {
          live.current.stretchY = v;
          paint();
        },
      }),
    ];
  }, [normalized, pressed, stage.reducedMotion, baseConfig.motion.springs, paint, stopAnims]);

  useEffect(
    () => () => {
      stopAnims();
      glowAnim.current?.stop();
    },
    [stopAnims],
  );

  const updateFromClientX = (clientX: number, clientY: number, isMove: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    const r = track.getBoundingClientRect();
    const rawLocalX = clientX - r.left + dragRef.current.grabOffsetX;

    const clampedCx =
      rawLocalX < MIN_CX
        ? MIN_CX + rubberband(rawLocalX - MIN_CX, GLASS_PHYSICS.controlRubberbandDim)
        : rawLocalX > MAX_CX
          ? MAX_CX + rubberband(rawLocalX - MAX_CX, GLASS_PHYSICS.controlRubberbandDim)
          : rawLocalX;

    const nextNorm = clamp01((rawLocalX - MIN_CX) / TRAVEL_X);

    if (isMove) {
      const now = performance.now();
      const dt = Math.max(8, now - dragRef.current.lastTime);
      const vxPxPerMs = (clientX - dragRef.current.lastX) / dt;
      dragRef.current.vxPxPerSec = smoothDragVelocity(dragRef.current.vxPxPerSec, vxPxPerMs * 1000);
      dragRef.current.lastX = clientX;
      dragRef.current.lastTime = now;

      if (!stage.reducedMotion && baseConfig.interactive) {
        const targetStretch = velocityStretch(
          dragRef.current.vxPxPerSec / 1000,
          deform.maxVelocityStretch * baseConfig.motion.elasticity,
        );
        const nextStretch = stepDragStretch(live.current.stretchX - 1, targetStretch, dt);
        live.current.stretchX = 1 + nextStretch;
        live.current.stretchY = 1 - nextStretch * deform.crossAxisRatio;

        if (!dragStretchRafRef.current) {
          dragStretchLastRef.current = now;
          const tickStretch = (ts: number) => {
            dragStretchRafRef.current = 0;
            const dr = dragRef.current;
            if (!dr.active) return;
            const stepDt = Math.max(4, ts - dragStretchLastRef.current);
            dragStretchLastRef.current = ts;
            const idleMs = ts - dr.lastTime;
            const effVx = decayDragVelocity(dr.vxPxPerSec, idleMs);
            if (idleMs > 20) dr.vxPxPerSec = effVx;
            const goal = velocityStretch(
              effVx / 1000,
              deform.maxVelocityStretch * baseConfig.motion.elasticity,
            );
            const cur = live.current.stretchX - 1;
            const next = stepDragStretch(cur, goal, stepDt);
            if (Math.abs(next - cur) > 1e-5) {
              live.current.stretchX = 1 + next;
              live.current.stretchY = 1 - next * deform.crossAxisRatio;
              paint();
            }
            if (Math.abs(next) > 0.0005 || Math.abs(dr.vxPxPerSec) > 8) {
              dragStretchRafRef.current = requestAnimationFrame(tickStretch);
            }
          };
          dragStretchRafRef.current = requestAnimationFrame(tickStretch);
        }
      }
    }

    live.current.cx = clampedCx;
    live.current.fill = nextNorm;
    live.current.touchX = clientX;
    live.current.touchY = clientY;
    paint();
    emitNormalized(nextNorm);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    lastSourceRef.current = "pointer";
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic PointerEvents in test harnesses have no active browser pointerId
    }
    setPressed(true);
    const track = trackRef.current;
    const rawDownX = track ? e.clientX - track.getBoundingClientRect().left : live.current.cx;
    const deltaFromThumb = live.current.cx - rawDownX;
    const grabOffsetX = Math.abs(deltaFromThumb) <= THUMB_W / 2 + 4 ? deltaFromThumb : 0;
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      grabOffsetX,
      lastX: e.clientX,
      lastTime: performance.now(),
      vxPxPerSec: 0,
    };
    stopAnims();
    live.current.touchX = e.clientX;
    live.current.touchY = e.clientY;
    animateTouchGlow(1);
    updateFromClientX(e.clientX, e.clientY, false);

    if (!stage.reducedMotion) {
      anims.current = [
        animate(live.current.lift, 1, {
          ...baseConfig.motion.springs.loupeLift,
          onUpdate: (v) => {
            live.current.lift = v;
            paint();
          },
        }),
      ];
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    updateFromClientX(e.clientX, e.clientY, true);
  };

  const finishPointer = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    stopDragStretch();
    const stale = performance.now() - d.lastTime > 120;
    releaseVelocityRef.current = stale ? 0 : d.vxPxPerSec;
    d.active = false;
    d.grabOffsetX = 0;
    d.vxPxPerSec = 0;
    setPressed(false);
    animateTouchGlow(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const baseStep = step ? step / span : 0.05;
    const delta = e.shiftKey ? baseStep * 2 : baseStep;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = clamp01(normalized + delta);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = clamp01(normalized - delta);
    else if (e.key === "PageUp") next = clamp01(normalized + 0.15);
    else if (e.key === "PageDown") next = clamp01(normalized - 0.15);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 1;
    if (next === null) return;
    e.preventDefault();
    lastSourceRef.current = "keyboard";
    emitNormalized(next);
  };

  const pct = Math.round(normalized * 100);

  const showMin = hasIcon(minIcon);
  const showMax = hasIcon(maxIcon);
  const withIcons = showMin || showMax;

  const slider = (
    <div
      ref={wrapRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      aria-valuenow={Number(safeValue.toFixed(3))}
      aria-valuetext={`${pct}%`}
      className={className && !withIcons ? `lgw-slider ${className}` : "lgw-slider"}
      style={withIcons ? undefined : style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onKeyDown={onKeyDown}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}
      <div ref={trackRef} className="lgw-slider__track" aria-hidden="true">
        <div ref={fillRef} className="lgw-slider__fill" />
      </div>

      <div ref={thumbRef} className="lgw-slider__thumb" aria-hidden="true" />

      <div ref={loupeRef} className="lgw-glass-surface lgw-slider__loupe" aria-hidden="true">
        <span ref={loupeGlowRef} className="lgw-touch-glow" aria-hidden="true" />
        {useContentPath && (
          <div className="lgw-slider__content-clip" aria-hidden="true">
            <div ref={ghostTrackRef} className="lgw-slider__ghost-track" aria-hidden="true">
              <div ref={ghostFillRef} className="lgw-slider__fill" />
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (!withIcons) return slider;

  // Icons sit outside the slider's own box, so the track, thumb travel and value mapping are the
  // same with or without them. Each icon box is 44 px, the minimum hit area, clickable or not, so
  // making an icon a button never shifts the layout.
  const iconBox = (end: "min" | "max", icon: GlassIconInput, onClick: (() => void) | undefined, label: string | undefined) => {
    const content = iconSlotContent(icon, `${instanceId}-${end}`);
    const cls = `lgw-slider__icon lgw-slider__icon--${end}`;
    if (!onClick) return <span className={cls} aria-hidden="true" {...content} />;
    return (
      <button
        type="button"
        className={cls}
        aria-label={label ?? `${end === "min" ? "Minimum" : "Maximum"} ${ariaLabel}`}
        disabled={disabled}
        onClick={() => {
          onValueChange(end === "min" ? safeMin : safeMax);
          onClick();
        }}
      >
        <span className="lgw-slider__icon-glyph" aria-hidden="true" {...content} />
      </button>
    );
  };

  return (
    <div className={className ? `lgw-slider-control ${className}` : "lgw-slider-control"} style={style}>
      {showMin && iconBox("min", minIcon, onMinIconClick, minIconLabel)}
      {slider}
      {showMax && iconBox("max", maxIcon, onMaxIconClick, maxIconLabel)}
    </div>
  );
}

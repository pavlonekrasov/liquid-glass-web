"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  createSliderController,
  type SliderControllerOptions,
} from "../controllers/sliderController.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import { useGlassStage } from "../primitives/context.tsx";
import { useStageController } from "../primitives/stageControllerContext.ts";
import { hasIcon, iconSlotContent, type GlassIconInput } from "./iconSlot.ts";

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
 * A React caller of `createSliderController` (`./controllers`): the controller lives as long as the
 * component, resolves the config and the value while rendering, and runs the paint, springs, drag,
 * keys and loupe bake where this component's layout effect, effects and handlers ran them.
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
  const stageController = useStageController();
  // Two ids, in the order GlassSlider and then its glass hook called useId before, so both keep
  // their values: the bridge key (and icon ids) and the loupe's filter id seed.
  const instanceId = useId();
  const glassId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const loupeGlowRef = useRef<HTMLSpanElement>(null);
  const ghostTrackRef = useRef<HTMLDivElement>(null);
  const ghostFillRef = useRef<HTMLDivElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: SliderControllerOptions = {
    value,
    onValueChange,
    min,
    max,
    step,
    disabled,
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
    stageView: stage,
  };

  const [sl] = useState(() =>
    createSliderController(
      {
        root: () => wrapRef.current,
        track: () => trackRef.current,
        fill: () => fillRef.current,
        thumb: () => thumbRef.current,
        loupe: () => loupeRef.current,
        loupeGlow: () => loupeGlowRef.current,
        ghostTrack: () => ghostTrackRef.current,
        ghostFill: () => ghostFillRef.current,
        localSvg: () => localSvgRef.current,
      },
      stageController,
      input,
      { instanceId, idBase: glassId, hostRenders: true, requestFlush },
    ),
  );
  const { useContentPath, min: safeMin, max: safeMax, valueNow, valueText } = sl.render(input);

  useLayoutEffect(() => {
    sl.layout(input);
  });
  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => sl.disconnect(), [sl]);
  useEffect(() => {
    sl.update(input);
  });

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
      aria-valuenow={valueNow}
      aria-valuetext={valueText}
      className={className && !withIcons ? `lgw-slider ${className}` : "lgw-slider"}
      style={withIcons ? undefined : style}
      onPointerDown={(e) => sl.pointerDown(e)}
      onPointerMove={(e) => sl.pointerMove(e)}
      onPointerUp={(e) => sl.pointerUp(e)}
      onPointerCancel={(e) => sl.pointerCancel(e)}
      onKeyDown={(e) => sl.keyDown(e)}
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
          sl.iconClick(end);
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

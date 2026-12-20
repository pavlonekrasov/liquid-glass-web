"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  createSwitchController,
  type SwitchControllerOptions,
} from "../controllers/switchController.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import { useGlassStage } from "../primitives/context.tsx";
import { useStageController } from "../primitives/stageControllerContext.ts";
import { hasIcon, iconSlotContent, type GlassIconInput } from "./iconSlot.ts";

export interface GlassSwitchProps extends GlassMaterialProps {
  readonly checked: boolean;
  readonly onCheckedChange: (next: boolean) => void;
  readonly "aria-label"?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  /**
   * Glyph on the "on" side of the track, in place of the built-in bar. Off by default, as on iOS,
   * where On/Off glyphs appear only with the On/Off Labels setting. The thumb covers whichever
   * glyph is inactive.
   */
  readonly onIcon?: GlassIconInput;
  /** Glyph on the "off" side of the track, in place of the built-in ring. */
  readonly offIcon?: GlassIconInput;
}

/**
 * Glass switch (role="switch"). The thumb rests as a white pill and lifts into a
 * refracting droplet on press or drag.
 * A React caller of `createSwitchController` (`./controllers`): the controller lives as long as the
 * component, resolves the config while rendering, and runs the paint, springs, drag and loupe bake
 * where this component's layout effect, effects and handlers ran them.
 */
export function GlassSwitch({
  checked,
  onCheckedChange,
  "aria-label": ariaLabel = "Toggle switch",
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
  onIcon,
  offIcon,
}: GlassSwitchProps) {
  const stage = useGlassStage();
  const stageController = useStageController();
  // Two ids, in the order GlassSwitch and then its glass hook called useId before, so both keep
  // their values: the bridge key (and glyph ids) and the loupe's filter id seed.
  const instanceId = useId();
  const glassId = useId();
  const wrapRef = useRef<HTMLButtonElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const loupeGlowRef = useRef<HTMLSpanElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const trackFillRef = useRef<HTMLDivElement>(null);
  const ghostTrackRef = useRef<HTMLDivElement>(null);
  const ghostFillRef = useRef<HTMLDivElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: SwitchControllerOptions = {
    checked,
    onCheckedChange,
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

  const [sw] = useState(() =>
    createSwitchController(
      {
        root: () => wrapRef.current,
        trackFill: () => trackFillRef.current,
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
  const { useContentPath } = sw.render(input);

  useLayoutEffect(() => {
    sw.layout(input);
  });
  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => sw.disconnect(), [sw]);
  useEffect(() => {
    sw.update(input);
  });

  // The track's On/Off markers. A glyph replaces its built-in marker (bar or ring) and keeps the
  // marker's show/hide rule, so the base track and the loupe ghost always draw the same thing.
  const markers = (idScope: string) => (
    <span className="lgw-switch__markers">
      {hasIcon(onIcon) ? (
        <span className="lgw-switch__glyph lgw-switch__glyph--on" {...iconSlotContent(onIcon, `${idScope}-on`)} />
      ) : (
        <span className="lgw-switch__marker-on" />
      )}
      {hasIcon(offIcon) ? (
        <span className="lgw-switch__glyph lgw-switch__glyph--off" {...iconSlotContent(offIcon, `${idScope}-off`)} />
      ) : (
        <span className="lgw-switch__marker-off" />
      )}
    </span>
  );

  return (
    <button
      ref={wrapRef}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className={className ? `lgw-switch ${className}` : "lgw-switch"}
      style={style}
      onPointerDown={(e) => sw.pointerDown(e)}
      onPointerMove={(e) => sw.pointerMove(e)}
      onPointerUp={(e) => sw.pointerUp(e)}
      onPointerCancel={(e) => sw.pointerCancel(e)}
      onKeyDown={(e) => sw.keyDown(e)}
      onClick={() => sw.click()}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}
      <span className="lgw-switch__track" aria-hidden="true">
        <span ref={trackFillRef} className="lgw-switch__track-fill" />
        {markers(instanceId)}
      </span>

      <span ref={thumbRef} className="lgw-switch__thumb" aria-hidden="true" />

      <div ref={loupeRef} className="lgw-glass-surface lgw-switch__loupe" aria-hidden="true">
        <span ref={loupeGlowRef} className="lgw-touch-glow" aria-hidden="true" />
        {useContentPath && (
          <div className="lgw-switch__content-clip" aria-hidden="true">
            <div ref={ghostTrackRef} className="lgw-switch__ghost-track" aria-hidden="true">
              <span ref={ghostFillRef} className="lgw-switch__track-fill" />
              {markers(`${instanceId}-ghost`)}
            </div>
          </div>
        )}
      </div>
    </button>
  );
}

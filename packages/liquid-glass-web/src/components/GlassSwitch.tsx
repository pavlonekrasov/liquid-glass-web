"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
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
  /** Controlled state. Omit and use `defaultChecked` for uncontrolled state. */
  readonly checked?: boolean;
  /** Initial state when uncontrolled (default false). Restored on native `form.reset()`. */
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (next: boolean) => void;
  /** Form field name. When set, emits a sibling hidden `<input>` when checked and enabled. */
  readonly name?: string;
  /** Form field value submitted when checked (default "on"). */
  readonly value?: string;
  readonly id?: string;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly "aria-describedby"?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly ref?: Ref<HTMLButtonElement>;
  /** Glyph on the "on" side of the track (off by default, matching iOS On/Off Labels). */
  readonly onIcon?: GlassIconInput;
  /** Glyph on the "off" side of the track. */
  readonly offIcon?: GlassIconInput;
}

/** Glass switch (`role="switch"`): resting white pill that lifts into a refracting droplet on press/drag. */
export function GlassSwitch({
  checked,
  defaultChecked = false,
  onCheckedChange,
  name,
  value = "on",
  id,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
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
  ref,
  onIcon,
  offIcon,
}: GlassSwitchProps) {
  const stage = useGlassStage();
  const stageController = useStageController();
  const isControlled = checked !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked);
  const currentChecked = isControlled ? checked : uncontrolledChecked;

  // Keep original useId call order so bridge keys and filter ids stay stable across hydration.
  const instanceId = useId();
  const glassId = useId();
  const wrapRef = useRef<HTMLButtonElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const loupeGlowRef = useRef<HTMLSpanElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const trackFillRef = useRef<HTMLSpanElement>(null);
  const ghostTrackRef = useRef<HTMLDivElement>(null);
  const ghostFillRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const setButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      wrapRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: HTMLButtonElement | null }).current = node;
    },
    [ref],
  );

  const handleCheckedChange = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledChecked(next);
      onCheckedChange?.(next);
    },
    [isControlled, onCheckedChange],
  );

  const handleFormReset = useCallback(() => {
    setUncontrolledChecked(defaultChecked);
  }, [defaultChecked]);

  const { hasStageSvg } = stage;

  const input: SwitchControllerOptions = {
    checked: currentChecked,
    onCheckedChange: handleCheckedChange,
    onFormReset: isControlled ? undefined : handleFormReset,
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
  useEffect(() => () => sw.disconnect(), [sw]);
  useEffect(() => {
    sw.update(input);
  });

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

  const resolvedAriaLabel = ariaLabel ?? (ariaLabelledBy ? undefined : "Toggle switch");

  const button = (
    <button
      ref={setButtonRef}
      id={id}
      type="button"
      role="switch"
      aria-checked={currentChecked}
      aria-label={resolvedAriaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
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

  if (name === undefined) return button;

  return (
    <>
      {button}
      {currentChecked && !disabled && <input type="hidden" name={name} value={value} />}
    </>
  );
}

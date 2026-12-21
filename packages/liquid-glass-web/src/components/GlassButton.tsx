"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  createButtonController,
  type ButtonControllerOptions,
} from "../controllers/buttonController.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { useContainerController } from "../primitives/containerControllerContext.ts";
import { useStageController } from "../primitives/stageControllerContext.ts";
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

/**
 * Capsule button with a 44px minimum touch target and press feedback.
 * A React caller of `createButtonController` (`./controllers`): the controller lives as long as the
 * component, resolves the config while rendering, and runs the bake, press springs, pull, union and
 * Tier 0 work where this component's effects and handlers ran them.
 */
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
  const stageController = useStageController();
  const containerController = useContainerController();
  // Two ids, in the order GlassButton and then its glass hook called useId before, so both keep
  // their values: the bridge/union key (and icon ids) and the filter id seed.
  const btnId = useId();
  const glassId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const glowRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: ButtonControllerOptions = {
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
    containerView: container,
  };

  const [button] = useState(() =>
    createButtonController(
      {
        root: () => btnRef.current,
        glow: () => glowRef.current,
        localSvg: () => localSvgRef.current,
      },
      stageController,
      containerController,
      input,
      { instanceId: btnId, idBase: glassId, hostRenders: true, requestFlush },
    ),
  );
  const { config } = button.render(input);

  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => button.disconnect(), [button]);
  useEffect(() => {
    button.update(input);
  });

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
        button.pointerDown(e);
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        button.pointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        button.release();
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        button.release();
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        button.release();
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

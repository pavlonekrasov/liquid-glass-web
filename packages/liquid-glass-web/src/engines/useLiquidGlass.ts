"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import type { ResolvedGlassConfig } from "../core/presets.ts";
import {
  createGlassController,
  type GlassControllerOptions,
  type LiquidGlassController,
  type LiquidGlassDiagnostics,
  type LiquidGlassOptions,
} from "../controllers/glassController.ts";

export type { LiquidGlassDiagnostics } from "../controllers/glassController.ts";

// The public name stays an interface (declaration merging), with the controller's fields.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface UseLiquidGlassOptions extends LiquidGlassOptions {}

export interface UseLiquidGlassHandle {
  readonly diag: LiquidGlassDiagnostics | null;
  readonly setLiveScale: (multiplier: number) => void;
}

/**
 * Bakes the lighting, tint and refraction filters for Tier 1 and Tier 2. Does nothing on Tier 0.
 * A React caller of `createGlassController` (`./controllers`): the controller lives as long as the
 * component, and every commit hands it this render's options. When the controller's own state
 * changes (a resize, a media query, the mirror), it asks for a render, so the bake still runs in
 * React's effect phase, exactly when the hook's effects ran.
 */
export function useLiquidGlass(
  elRef: RefObject<HTMLElement | null>,
  svgHostRef: RefObject<SVGSVGElement | null>,
  config: ResolvedGlassConfig,
  options?: UseLiquidGlassOptions,
): UseLiquidGlassHandle {
  const rawId = useId();
  const [diag, setDiag] = useState<LiquidGlassDiagnostics | null>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);
  const svgHost = useMemo(() => () => svgHostRef.current, [svgHostRef]);
  const controllerRef = useRef<LiquidGlassController | null>(null);

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: GlassControllerOptions = {
    config,
    svgHost,
    role: options?.role,
    scaleMultiplier: options?.scaleMultiplier,
    contentPath: options?.contentPath,
    contentInk: options?.contentInk,
    mirrorBackdrop: options?.mirrorBackdrop,
    frostOnly: options?.frostOnly,
    blurOverride: options?.blurOverride,
    tintAlphaOverride: options?.tintAlphaOverride,
    enabled: options?.enabled,
  };
  const inputRef = useRef(input);
  inputRef.current = input;
  // The commit that creates the controller has already committed this render's options. What
  // the controller measures while it starts (its size, the media queries) is the hook's next
  // render, so the first bake still lands one commit later, as the hook's own effects did.
  const createdThisCommitRef = useRef(false);

  useEffect(() => {
    const { config: initialConfig, svgHost: initialSvgHost, ...initialOptions } = inputRef.current;
    const controller = createGlassController(() => elRef.current, initialSvgHost, initialConfig, {
      ...initialOptions,
      idBase: rawId,
      onDiagnostics: setDiag,
      requestFlush,
    });
    controllerRef.current = controller;
    createdThisCommitRef.current = true;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [elRef, rawId, requestFlush]);

  useEffect(() => {
    if (createdThisCommitRef.current) {
      createdThisCommitRef.current = false;
      return;
    }
    controllerRef.current?.update(input);
  });

  const setLiveScale = useCallback((multiplier: number) => {
    controllerRef.current?.setLiveScale(multiplier);
  }, []);

  return { diag, setLiveScale };
}

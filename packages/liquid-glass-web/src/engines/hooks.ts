"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import {
  createBackdropMirrorController,
  type BackdropMirrorController,
} from "../controllers/backdropMirrorController.ts";
import {
  createGlassController,
  type GlassControllerOptions,
  type LiquidGlassController,
  type LiquidGlassDiagnostics,
  type LiquidGlassOptions,
} from "../controllers/glassController.ts";
import type { ResolvedGlassConfig } from "../core/presets.ts";
import { getGlassTelemetry, type GlassTelemetryReport } from "../core/telemetry.ts";
import type { BackdropMirrorOptics, BackdropMirrorState } from "./backdropMirror.ts";

export type { LiquidGlassDiagnostics } from "../controllers/glassController.ts";

// Keep public name as an interface (declaration merging) with the controller's fields.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface UseLiquidGlassOptions extends LiquidGlassOptions {}

export interface UseLiquidGlassHandle {
  readonly diag: LiquidGlassDiagnostics | null;
  readonly setLiveScale: (multiplier: number) => void;
}

/** Bakes lighting, tint, and refraction filters for Tier 1 and Tier 2 via `createGlassController`. */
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

/** Drives Tier 2 GPU scene/backdrop refraction (`svg-content`) via `createBackdropMirrorController`. */
export function useBackdropMirror(
  elRef: RefObject<HTMLElement | null>,
  eligible: boolean,
  optics: BackdropMirrorOptics,
  allowOnChromium = false,
): BackdropMirrorState {
  const [state, setState] = useState<BackdropMirrorState>({
    active: false,
    needsSvgFilter: false,
  });
  const controllerRef = useRef<BackdropMirrorController | null>(null);
  const inputRef = useRef({ eligible, optics, allowOnChromium });
  inputRef.current = { eligible, optics, allowOnChromium };

  useEffect(() => {
    const controller = createBackdropMirrorController(() => elRef.current, inputRef.current, {
      onState: setState,
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [elRef]);

  useEffect(() => {
    controllerRef.current?.update({ eligible, optics, allowOnChromium });
  });

  return eligible ? state : { active: false, needsSvgFilter: false };
}

/** Subscribes to live rendering telemetry while at least one subscriber is mounted. */
export function useGlassTelemetry(enabled = true): GlassTelemetryReport | null {
  const [report, setReport] = useState<GlassTelemetryReport | null>(null);

  useEffect(() => {
    if (!enabled) {
      setReport(null);
      return;
    }
    const telemetry = getGlassTelemetry();
    const prevEnabled = telemetry.enabled;
    telemetry.setEnabled(true);
    const unsubscribe = telemetry.subscribe(setReport);
    return () => {
      unsubscribe();
      if (!prevEnabled) telemetry.setEnabled(false);
    };
  }, [enabled]);

  return report;
}

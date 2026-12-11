"use client";

import { useEffect, useRef, type ReactNode } from "react";
import {
  createHicStageController,
  type HicStageController,
  type HicStageControllerOptions,
} from "../controllers/hicStageController.ts";
import type { ResolvedGlassConfig } from "../core/presets.ts";
import type { HicGlassBridge } from "./hicBridge.ts";

const HIC_CANVAS_ATTRS = {
  content: "drawable",
  layoutsubtree: "",
} as Record<string, string>;

const HIC_DRAWABLE_ATTRS = {
  drawable: "",
} as Record<string, string>;

export interface HicStageProps {
  config: ResolvedGlassConfig;
  bridge: HicGlassBridge;
  continuousScene?: boolean;
  sceneKey?: string;
  className?: string;
  sceneClassName?: string;
  chromeClassName?: string;
  onFallbackNeeded: () => void;
  sceneChildren: ReactNode;
  chromeChildren: ReactNode;
}

/**
 * Tier 0: the HTML-in-canvas canvas GlassStage renders while the tier is `html-in-canvas`. A React
 * caller of `createHicStageController` (`./controllers`), which owns the WebGL2 renderer: the
 * controller lives as long as this canvas, and every commit hands it this render's props.
 */
export function HicStage({
  config,
  bridge,
  continuousScene = false,
  sceneKey,
  className,
  sceneClassName,
  chromeClassName,
  onFallbackNeeded,
  sceneChildren,
  chromeChildren,
}: HicStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<HicStageController | null>(null);
  const input: HicStageControllerOptions = { config, bridge, continuousScene, sceneKey, onFallbackNeeded };
  const inputRef = useRef(input);
  inputRef.current = input;

  useEffect(() => {
    const controller = createHicStageController(
      { canvas: () => canvasRef.current, scene: () => sceneRef.current, chrome: () => chromeRef.current },
      inputRef.current,
    );
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  // Equal props run nothing: the controller compares each effect's dependencies, as React did.
  useEffect(() => {
    controllerRef.current?.update(input);
  });

  return (
    <canvas
      ref={canvasRef}
      className={className ? `lgw-hic-canvas ${className}` : "lgw-hic-canvas"}
      {...HIC_CANVAS_ATTRS}
    >
      <div
        ref={sceneRef}
        className={sceneClassName ? `lgw-hic-scene ${sceneClassName}` : "lgw-hic-scene"}
        data-lgw-scroll-container="true"
        {...HIC_DRAWABLE_ATTRS}
      >
        {sceneChildren}
      </div>
      <div
        ref={chromeRef}
        className={chromeClassName ? `lgw-hic-chrome ${chromeClassName}` : "lgw-hic-chrome"}
        {...HIC_DRAWABLE_ATTRS}
      >
        {chromeChildren}
      </div>
    </canvas>
  );
}

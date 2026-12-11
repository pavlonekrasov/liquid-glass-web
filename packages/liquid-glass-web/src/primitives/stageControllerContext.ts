"use client";

import { createContext, useContext } from "react";
import type { StageController } from "../controllers/stageController.ts";
import type { ResolvedGlassConfig } from "../core/presets.ts";

/**
 * The stage's L2 controller, for the React components that become thin callers of their own
 * controllers (F-1 rows after the stage): they hand it to `create*Controller` instead of reading
 * behaviour from `GlassStageContext`. Internal: not exported from the package root.
 */
export const GlassStageControllerContext = createContext<StageController | null>(null);

/** The enclosing GlassStage's controller, or null outside a stage. */
export function useStageController(): StageController | null {
  return useContext(GlassStageControllerContext);
}

/**
 * The enclosing GlassStage's own material (`StageSnapshot.baseConfig`): its props resolved, before
 * any child synced its config. A child that syncs (GlassTabBar) resolves from this, so the stage
 * handing that config back doesn't make it resolve again. Internal; null outside a stage.
 */
export const GlassStageBaseConfigContext = createContext<ResolvedGlassConfig | null>(null);

/** The enclosing GlassStage's own material, or null outside a stage. */
export function useStageBaseConfig(): ResolvedGlassConfig | null {
  return useContext(GlassStageBaseConfigContext);
}

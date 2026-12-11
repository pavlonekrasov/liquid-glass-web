import type { AdaptiveLegibilityResult, LegibilityPolarity } from "../core/legibility.ts";
import { DEFAULT_GLASS_CONFIG, type ResolvedGlassConfig } from "../core/presets.ts";
import type { GlassCapabilities, ResolvedGlassTier } from "../engines/capabilities.ts";
import type { HicGlassBridge } from "../engines/hicBridge.ts";
import type { StageController } from "./stageController.ts";

/**
 * What a child (container, surface, control) reads from its stage while rendering. A React child
 * passes the `GlassStageContext` value of its own render, so it matches the stage's current render;
 * a vanilla child leaves it out and reads the stage's last commit (`stage.getDiagnostics()`).
 */
export interface StageView {
  readonly tier: ResolvedGlassTier;
  readonly capabilities: GlassCapabilities;
  readonly config: ResolvedGlassConfig;
  readonly hicBridge: HicGlassBridge | null;
  readonly reducedMotion: boolean;
  readonly legibility: AdaptiveLegibilityResult | null;
  readonly effectiveFg: LegibilityPolarity;
  readonly layoutVersion: number;
  readonly registerMorphGroup: (containerId: string) => number;
}

/** What a child sees with no stage around it: the same values as `GlassStageContext`'s default. */
export const NO_STAGE_VIEW: StageView = {
  tier: "frost",
  capabilities: {
    htmlInCanvasWebGL: false,
    chromiumSvgBackdrop: false,
    reducedMotion: false,
    reducedTransparency: false,
    moreContrast: false,
    forcedColors: false,
  },
  config: DEFAULT_GLASS_CONFIG,
  hicBridge: null,
  reducedMotion: false,
  legibility: null,
  effectiveFg: DEFAULT_GLASS_CONFIG.foreground,
  layoutVersion: 0,
  registerMorphGroup: () => 0,
};

export function readStageView(stage: StageController | null, given: StageView | undefined): StageView {
  return given ?? stage?.getDiagnostics() ?? NO_STAGE_VIEW;
}

/**
 * What a glass child reads from its container (`GlassContainerContext`'s value): its morph group
 * and merge radius, and where it registers the element that joins the union.
 */
export interface ContainerView {
  readonly id: string | null;
  readonly morphGroup: number;
  readonly mergeRadius: number;
  readonly registerUnionElement: (key: string, el: HTMLElement | null) => void;
  readonly notifyUnionMove: () => void;
}

/** What a child sees with no container around it: the same values as `GlassContainerContext`'s default. */
export const NO_CONTAINER_VIEW: ContainerView = {
  id: null,
  morphGroup: 0,
  mergeRadius: 0,
  registerUnionElement: () => {},
  notifyUnionMove: () => {},
};

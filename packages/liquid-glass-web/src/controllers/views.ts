import type { AdaptiveLegibilityResult, LegibilityPolarity } from "../core/legibility.ts";
import { DEFAULT_GLASS_CONFIG, type ResolvedGlassConfig } from "../core/presets.ts";
import type { GlassCapabilities, ResolvedGlassTier } from "../engines/capabilities.ts";
import type { HicGlassBridge } from "../engines/hicBridge.ts";
import type { StageController } from "./stageController.ts";

/** Stage snapshot read by child controllers (`GlassStageContext` or `stage.getDiagnostics()`). */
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

/** Fallback stage snapshot when mounted outside `<GlassStage>`. */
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

/** Container snapshot read by child controllers for union registration. */
export interface ContainerView {
  readonly id: string | null;
  readonly morphGroup: number;
  readonly mergeRadius: number;
  readonly registerUnionElement: (key: string, el: HTMLElement | null) => void;
  readonly notifyUnionMove: () => void;
}

/** Fallback container snapshot when mounted outside `<GlassContainer>`. */
export const NO_CONTAINER_VIEW: ContainerView = {
  id: null,
  morphGroup: 0,
  mergeRadius: 0,
  registerUnionElement: () => {},
  notifyUnionMove: () => {},
};

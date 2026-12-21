/**
 * `@pavlonekrasov/liquid-glass-web/controllers`: the L2 headless controllers. Framework-free (no
 * React in the import graph) and SSR-safe (no DOM or `window` at import time). Web Components,
 * Vue, Svelte and Angular bindings drive the same engines through these; the React components are
 * thin callers of them too.
 */
export type { GlassController, GlassControllerScheduling, GlassNodeSource } from "./contract.ts";
export {
  createGlassController,
  type GlassControllerHooks,
  type GlassControllerOptions,
  type LiquidGlassController,
  type LiquidGlassDiagnostics,
  type LiquidGlassOptions,
} from "./glassController.ts";
export {
  createBackdropMirrorController,
  type BackdropMirrorController,
  type BackdropMirrorControllerHooks,
  type BackdropMirrorControllerOptions,
} from "./backdropMirrorController.ts";
export type { BackdropMirrorOptics, BackdropMirrorState } from "../engines/backdropMirror.ts";
export {
  createStageController,
  type StageController,
  type StageControllerHooks,
  type StageControllerOptions,
  type StageDiagnostics,
  type StageSnapshot,
} from "./stageController.ts";
export {
  createHicStageController,
  type HicStageController,
  type HicStageControllerOptions,
  type HicStageDiagnostics,
  type HicStageNodes,
} from "./hicStageController.ts";
export type { GlassCapabilities, ResolvedGlassTier } from "../engines/capabilities.ts";
export type { HicGlassBridge } from "../engines/hicBridge.ts";
export {
  createContainerController,
  type ContainerController,
  type ContainerControllerHooks,
  type ContainerControllerOptions,
  type ContainerDiagnostics,
  type ContainerNodes,
  type ContainerSnapshot,
} from "./containerController.ts";
export {
  createSurfaceController,
  type SurfaceController,
  type SurfaceControllerHooks,
  type SurfaceControllerOptions,
  type SurfacePoint,
  type SurfaceSnapshot,
} from "./surfaceController.ts";
export {
  createSwitchController,
  type SwitchController,
  type SwitchControllerHooks,
  type SwitchControllerOptions,
  type SwitchDiagnostics,
  type SwitchNodes,
  type SwitchPointer,
  type SwitchSnapshot,
} from "./switchController.ts";
export { NO_CONTAINER_VIEW, NO_STAGE_VIEW, type ContainerView, type StageView } from "./views.ts";
export {
  createOrbController,
  type OrbController,
  type OrbControllerHooks,
  type OrbControllerOptions,
  type OrbDiagnostics,
  type OrbNodes,
  type OrbPoint,
  type OrbSize,
  type OrbSnapshot,
} from "./orbController.ts";
export {
  createTabBarController,
  type TabBarController,
  type TabBarControllerHooks,
  type TabBarControllerOptions,
  type TabBarDiagnostics,
  type TabBarGlassDiagnostics,
  type TabBarItem,
  type TabBarNodes,
  type TabBarPointer,
  type TabBarSize,
  type TabBarSnapshot,
  type TabBarStageView,
} from "./tabBarController.ts";
// F-1.9 ScrollEdge: GlassScrollEdge's scroll tracking, with its stage passed in explicitly.
export {
  createScrollEdgeController,
  type ScrollEdgeController,
  type ScrollEdgeControllerHooks,
  type ScrollEdgeControllerOptions,
  type ScrollEdgeDiagnostics,
  type ScrollEdgeNodes,
  type ScrollEdgeSnapshot,
} from "./scrollEdgeController.ts";
export {
  createButtonController,
  type ButtonController,
  type ButtonControllerHooks,
  type ButtonControllerOptions,
  type ButtonDiagnostics,
  type ButtonNodes,
  type ButtonPoint,
  type ButtonSnapshot,
} from "./buttonController.ts";

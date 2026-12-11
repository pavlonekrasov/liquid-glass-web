/**
 * Messages between the main thread's `WorkerRenderHost` and the render worker (`renderWorker.ts`).
 * Every message carries ids, numbers, typed arrays and transferred objects (`OffscreenCanvas`,
 * `ImageBitmap`, `ArrayBuffer`) only.
 */

import type { Run } from "../../core/displayList.ts";
import type { GlassTelemetryCounters } from "../../core/telemetry.ts";
import type { UnionCapsule } from "../../core/union.ts";
import type { AtlasPageSize } from "../gpu/atlasPages.ts";
import type { CompactionPlan, Placement } from "../gpu/atlasPlanner.ts";
import type { PaintView } from "../gpu/itemPainter.ts";
import type { SceneBackdropRef } from "../gpu/sceneGpu.ts";
import type { LensRenderOutcome, LensRenderParams } from "../lensWebgl.ts";

export interface WorkerLensJob {
  readonly surface: string;
  /** Either a Canvas 2D crop transferred as an ImageBitmap, or a GPU-scene target ref painted in the worker. */
  readonly backdrop: ImageBitmap | SceneBackdropRef;
  readonly params: LensRenderParams;
  readonly sourceSignature: string;
}

export interface WorkerStageSync {
  readonly instances: { readonly data: Float32Array; readonly runs: readonly Run[] } | null;
  readonly clips: { readonly data: Float32Array; readonly count: number } | null;
  readonly offsets: Float32Array;
}

export type ToWorker =
  | { readonly type: "start" }
  | {
      readonly type: "attach";
      readonly id: string;
      readonly canvas: OffscreenCanvas;
      readonly desynchronized?: boolean;
    }
  | { readonly type: "detach"; readonly id: string }
  | { readonly type: "clear"; readonly id: string }
  | {
      readonly type: "blit";
      readonly id: string;
      readonly bitmap: ImageBitmap;
      readonly sx: number;
      readonly sy: number;
      readonly sw: number;
      readonly sh: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: "frame";
      readonly seq: number;
      readonly jobs: readonly WorkerLensJob[];
      /** Whether the page's telemetry is on (the worker counts and reports back only then). */
      readonly telemetry: boolean;
    }
  | {
      readonly type: "union";
      readonly seq: number;
      readonly surface: string;
      readonly backdrop: ImageBitmap | SceneBackdropRef;
      readonly capsules: readonly UnionCapsule[];
      readonly mergeK: number;
      readonly params: LensRenderParams;
      readonly sourceSignature: string;
      readonly telemetry: boolean;
    }
  // W4: GPU Scene protocol (runs inside the worker's single shared WebGL2 context)
  | { readonly type: "scene-compile" }
  | { readonly type: "atlas-sync"; readonly pages: readonly AtlasPageSize[] }
  | { readonly type: "atlas-upload"; readonly place: Placement; readonly bitmap: ImageBitmap }
  | { readonly type: "atlas-compact"; readonly plan: CompactionPlan }
  | { readonly type: "atlas-dispose" }
  | { readonly type: "scene-create-stage"; readonly stage: number }
  | { readonly type: "scene-dispose-stage"; readonly stage: number }
  | { readonly type: "scene-sync-stage"; readonly stage: number; readonly sync: WorkerStageSync }
  | {
      readonly type: "scene-paint";
      readonly mirror: string;
      readonly stage: number;
      readonly width: number;
      readonly height: number;
      readonly view: PaintView;
      readonly telemetry: boolean;
    }
  | { readonly type: "scene-release"; readonly mirror: string }
  | { readonly type: "scene-read"; readonly id: number; readonly mirror: string };

export type FromWorker =
  /** `start` arrived: the worker runs and is making its WebGL2 context. */
  | { readonly type: "booting" }
  /** WebGL2 made, the lens program compiled and drawn once, read back: the worker can draw. */
  | { readonly type: "ready"; readonly ms: number; readonly maxTexture: number }
  | { readonly type: "failed"; readonly reason: string }
  | {
      readonly type: "done";
      readonly seq: number;
      readonly outcomes: readonly LensRenderOutcome[];
      /** Counters since the last report (merged into the page's telemetry), or null. */
      readonly telemetry: GlassTelemetryCounters | null;
    }
  | {
      readonly type: "union-done";
      readonly seq: number;
      readonly outcome: LensRenderOutcome;
      readonly telemetry: GlassTelemetryCounters | null;
    }
  | { readonly type: "scene-compiled" }
  | {
      readonly type: "scene-read-result";
      readonly id: number;
      readonly width: number;
      readonly height: number;
      readonly pixels: ArrayBuffer | null;
    }
  /** The worker's context was lost or restored (or compaction failed): repaint everything. */
  | { readonly type: "reset" }
  | { readonly type: "error"; readonly message: string };

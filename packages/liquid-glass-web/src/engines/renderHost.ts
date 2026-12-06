/**
 * Where Tier 2 GPU work runs. The mirror orchestrator (`backdropMirror.ts`) and the GPU scene's DOM
 * half (`gpuScene.ts`) stay on the main thread and reach everything that touches the lens context
 * or a mirror's canvas through a `RenderHost`: the lens pass, the GPU scene's GL side
 * (`SceneGpuPort`), and the mirror canvases themselves (surfaces), including clears and the SVG
 * fallback's blits. Calls carry ids, numbers, typed arrays and bitmap sources only.
 *
 * `LocalRenderHost` runs that work in the realm that calls it: on the main thread, or inside the
 * render worker (`worker/renderWorker.ts`), where `WorkerRenderHost` (`workerHost.ts`) forwards the
 * same calls. Outcomes come back through a callback, which the local host calls before it returns,
 * so on the main thread the orchestrator behaves exactly as when it called the lens renderer itself.
 *
 * The dual-host split (one renderer, run on the main thread or in a worker) follows
 * Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/client.ts` and `render/worker.ts`.
 */

import type { UnionCapsule } from "../core/union.ts";
import { SceneGpu, type SceneBackdropRef, type SceneGpuPort } from "./gpu/sceneGpu.ts";
import {
  getSharedLensRenderer,
  onSharedLensContextRestored,
  type BatchLensJob,
  type LensBackdropSource,
  type LensBitmapContext,
  type LensRenderOutcome,
  type LensRenderParams,
  type LensSurfaceCanvas,
  type LensSurfaceContext,
} from "./lensWebgl.ts";

/**
 * Inside a Gecko (Firefox) Web Worker, transferred OffscreenCanvas 2D contexts hit a one-time
 * 30-70 ms accelerated-surface promotion stall per mirror (~450 ms across 12 mirrors during
 * initial scroll). Using `bitmaprenderer` + one `glCanvas.transferToImageBitmap()` + parallel
 * `createImageBitmap` slices eliminates all promotion stalls (~7.2 ms/frame). WebKit's 2D copy
 * is GPU-to-GPU (~0.12 ms/frame) and supports `{ desynchronized: true }` for ProMotion 120 Hz,
 * so WebKit, Chromium, and main-thread hosts keep `"2d"`.
 */
function shouldUseWorkerBitmapRenderer(): boolean {
  if (typeof document !== "undefined") return false;
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap !== "function") return false;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /Gecko\/\d/i.test(ua) && !/AppleWebKit|Chrome|Chromium/i.test(ua);
}

export interface HostLensJob {
  /** The mirror: its surface, and the key of its pooled backdrop texture and frost. */
  readonly surface: string;
  /** A Canvas 2D crop to upload, or the backdrop the GPU scene painted for this mirror this frame. */
  readonly backdrop: LensBackdropSource | SceneBackdropRef;
  readonly params: LensRenderParams;
  readonly sourceSignature: string;
}

export interface SurfaceAttachOptions {
  /** Low-latency direct-present 2D context (opted in by `<GlassStage proMotion120Hz>` on iOS). */
  readonly desynchronized?: boolean;
}

export interface RenderHost {
  readonly kind: "local" | "worker";
  /** Still starting: draw nothing yet (mirrors stay as they are), and ask again next frame. */
  pending(): boolean;
  /** Frames sent and not yet drawn are at the limit: skip this frame, try the next. */
  busy(): boolean;
  /** `listener` runs when everything must be repainted: a context restored, or a new host. */
  onReset(listener: () => void): () => void;
  /** Whether the GPU lens can run (a live WebGL2 context); makes the context on first call. */
  lensReady(): boolean;
  /** The GPU scene's GL side in the current context, or null without one. */
  scene(): SceneGpuPort | null;
  /** Take over a mirror's canvas. False if it has no 2D context. */
  attachSurface(id: string, canvas: HTMLCanvasElement, options?: SurfaceAttachOptions): boolean;
  /** Forget a mirror's canvas and free its pooled backdrop texture and frost. */
  detachSurface(id: string): void;
  clearSurface(id: string): void;
  /** Size the surface to `width` x `height` and draw `source`'s (sx, sy, sw, sh) over all of it. */
  blitSurface(
    id: string,
    source: LensBackdropSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    width: number,
    height: number,
  ): void;
  /** Refract every job into its surface in one packed pass; `done` gets one outcome per job. */
  renderBatch(jobs: readonly HostLensJob[], done: (outcomes: readonly LensRenderOutcome[]) => void): void;
  /** Refract a fused multi-capsule union (1..8 shapes) into its attached surface. */
  renderUnion(
    surface: string,
    backdrop: LensBackdropSource | SceneBackdropRef,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    sourceSignature: string,
    done: (outcome: LensRenderOutcome) => void,
  ): void;
}

interface Surface {
  readonly canvas: LensSurfaceCanvas;
  readonly ctx: LensSurfaceContext | null;
  readonly bitmapCtx: LensBitmapContext | null;
  gen: number;
}

export class LocalRenderHost implements RenderHost {
  readonly kind = "local" as const;
  private readonly surfaces = new Map<string, Surface>();
  private sceneGpu: SceneGpu | null = null;
  private blitScratch: OffscreenCanvas | null = null;
  private blitScratchCtx: OffscreenCanvasRenderingContext2D | null = null;

  pending(): boolean {
    return false;
  }

  busy(): boolean {
    return false;
  }

  onReset(listener: () => void): () => void {
    return onSharedLensContextRestored(listener);
  }

  lensReady(): boolean {
    return getSharedLensRenderer() !== null;
  }

  scene(): SceneGpuPort | null {
    const lens = getSharedLensRenderer();
    if (!lens) return null;
    if (this.sceneGpu?.gl !== lens.gl) {
      // First use, or a new context after a loss: everything made on the old one is gone.
      this.sceneGpu?.retire();
      try {
        this.sceneGpu = new SceneGpu(lens.gl);
      } catch {
        this.sceneGpu = null;
      }
    }
    return this.sceneGpu;
  }

  attachSurface(id: string, canvas: LensSurfaceCanvas, options?: SurfaceAttachOptions): boolean {
    if (
      !options?.desynchronized &&
      shouldUseWorkerBitmapRenderer() &&
      typeof OffscreenCanvas !== "undefined" &&
      canvas instanceof OffscreenCanvas
    ) {
      try {
        const bitmapCtx = canvas.getContext("bitmaprenderer") as LensBitmapContext | null;
        if (bitmapCtx) {
          this.surfaces.set(id, { canvas, ctx: null, bitmapCtx, gen: 0 });
          return true;
        }
      } catch {
        // Fall back to standard 2D context below.
      }
    }
    let ctx: LensSurfaceContext | null = null;
    if (options?.desynchronized) {
      try {
        ctx = canvas.getContext("2d", { desynchronized: true }) as LensSurfaceContext | null;
      } catch {
        ctx = null;
      }
    }
    ctx ??= canvas.getContext("2d") as LensSurfaceContext | null;
    if (!ctx) return false;
    this.surfaces.set(id, { canvas, ctx, bitmapCtx: null, gen: 0 });
    return true;
  }

  detachSurface(id: string): void {
    this.surfaces.delete(id);
    getSharedLensRenderer()?.releaseKey(id);
  }

  clearSurface(id: string): void {
    const surface = this.surfaces.get(id);
    if (!surface) return;
    surface.gen += 1;
    if (surface.bitmapCtx) {
      try {
        surface.bitmapCtx.transferFromImageBitmap(null);
      } catch {
        // Older implementations may reject null; zero-size reset is safe fallback.
      }
      return;
    }
    surface.ctx?.clearRect(0, 0, surface.canvas.width, surface.canvas.height);
  }

  blitSurface(
    id: string,
    source: LensBackdropSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    width: number,
    height: number,
  ): void {
    const surface = this.surfaces.get(id);
    if (!surface) return;
    surface.gen += 1;
    const { canvas, ctx, bitmapCtx } = surface;
    if (bitmapCtx && typeof OffscreenCanvas !== "undefined") {
      if (!this.blitScratch) {
        this.blitScratch = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
        this.blitScratchCtx = this.blitScratch.getContext("2d");
      }
      if (!this.blitScratchCtx) return;
      const w = Math.max(1, width);
      const h = Math.max(1, height);
      if (this.blitScratch.width !== w) this.blitScratch.width = w;
      if (this.blitScratch.height !== h) this.blitScratch.height = h;
      this.blitScratchCtx.clearRect(0, 0, w, h);
      this.blitScratchCtx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const bmp = this.blitScratch.transferToImageBitmap();
      try {
        bitmapCtx.transferFromImageBitmap(bmp);
      } finally {
        bmp.close();
      }
      return;
    }
    if (!ctx) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
  }

  renderBatch(jobs: readonly HostLensJob[], done: (outcomes: readonly LensRenderOutcome[]) => void): void {
    const outcomes: LensRenderOutcome[] = jobs.map(() => "unavailable");
    const lens = getSharedLensRenderer();
    if (!lens) {
      done(outcomes);
      return;
    }
    const batch: BatchLensJob[] = [];
    const order: number[] = [];
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const surface = this.surfaces.get(job.surface);
      if (!surface) continue;
      let backdrop: BatchLensJob["backdrop"];
      if ("scene" in job.backdrop) {
        const target = this.sceneGpu?.target(job.backdrop.scene);
        if (!target) continue;
        backdrop = { texture: target.texture, width: job.backdrop.width, height: job.backdrop.height };
      } else {
        backdrop = job.backdrop;
      }
      surface.gen += 1;
      const expectedGen = surface.gen;
      const surfaceId = job.surface;
      batch.push({
        key: surfaceId,
        backdrop,
        destCanvas: surface.canvas,
        destCtx: surface.ctx,
        destBitmapCtx: surface.bitmapCtx,
        canCommit: () => this.surfaces.get(surfaceId) === surface && surface.gen === expectedGen,
        params: job.params,
        sourceSignature: job.sourceSignature,
      });
      order.push(i);
    }
    if (batch.length === 0) {
      done(outcomes);
      return;
    }
    const usesBitmap = batch.some((job) => Boolean(job.destBitmapCtx));
    if (usesBitmap) {
      lens.renderBatchAsync(batch, (results) => {
        for (let k = 0; k < results.length; k++) outcomes[order[k]] = results[k];
        done(outcomes);
      });
      return;
    }
    const results = lens.renderBatch(batch);
    for (let k = 0; k < results.length; k++) outcomes[order[k]] = results[k];
    done(outcomes);
  }

  renderUnion(
    surfaceId: string,
    backdropSource: LensBackdropSource | SceneBackdropRef,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    sourceSignature: string,
    done: (outcome: LensRenderOutcome) => void,
  ): void {
    const lens = getSharedLensRenderer();
    const surface = this.surfaces.get(surfaceId);
    if (!lens || !surface) {
      done("unavailable");
      return;
    }
    let backdrop: BatchLensJob["backdrop"];
    if ("scene" in backdropSource) {
      const target = this.sceneGpu?.target(backdropSource.scene);
      if (!target) {
        done("unavailable");
        return;
      }
      backdrop = { texture: target.texture, width: backdropSource.width, height: backdropSource.height };
    } else {
      backdrop = backdropSource;
    }
    surface.gen += 1;
    const expectedGen = surface.gen;
    lens.renderUnionCapsulesAsync(
      backdrop,
      surface.canvas,
      surface.ctx,
      surface.bitmapCtx,
      capsules,
      mergeK,
      params,
      surfaceId,
      sourceSignature,
      () => this.surfaces.get(surfaceId) === surface && surface.gen === expectedGen,
      done,
    );
  }
}

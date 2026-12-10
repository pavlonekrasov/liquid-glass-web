/**
 * Which render host the Tier 2 mirrors use, and the one that runs all Tier 2 GPU work
 * (lens pass, multi-shape union pass, and Phase 2 GPU scene atlas + instanced painter) in an
 * inline Web Worker.
 *
 * `WorkerRenderHost` starts the render worker from a Blob URL (its code is built into this bundle,
 * see `tsup.config.ts`), transfers each mirror canvas to it (`transferControlToOffscreen`), sends
 * GPU-scene uploads and Canvas 2D backdrops as zero-copy `ImageBitmap`s, and keeps at most
 * `MAX_IN_FLIGHT` frames unanswered. It counts as started only once the worker has made its
 * WebGL2 context, compiled the lens program and drawn with it (`ready`).
 *
 * `SwitchingHost` is what the mirrors hold. It falls back to the main-thread `LocalRenderHost`
 * when the worker can't start (no `transferControlToOffscreen`, no WebGL2 in a worker — e.g.
 * iOS 16 WebKit Bug 254071, a CSP that blocks blob workers, no sign of life within
 * `BOOT_TIMEOUT_MS`, or no `ready` within `READY_TIMEOUT_MS` of that) or fails later: transferred
 * canvases can't be drawn from the main thread again, so it swaps in fresh ones and asks for a
 * repaint.
 */

import { getGlassTelemetry } from "../core/telemetry.ts";
import type { UnionCapsule } from "../core/union.ts";
import type { AtlasPageSize, AtlasSource } from "./gpu/atlasPages.ts";
import type { CompactionPlan, Placement } from "./gpu/atlasPlanner.ts";
import type { PaintView } from "./gpu/itemPainter.ts";
import type { AtlasPagesPort, SceneBackdropRef, SceneGpuPort, StageSync } from "./gpu/sceneGpu.ts";
import type { LensBackdropSource, LensRenderOutcome, LensRenderParams } from "./lensWebgl.ts";
import {
  type HostLensJob,
  LocalRenderHost,
  type RenderHost,
  type SurfaceAttachOptions,
} from "./renderHost.ts";
import type { FromWorker, ToWorker, WorkerLensJob, WorkerStageSync } from "./worker/protocol.ts";
import RENDER_WORKER_SOURCE from "./worker/renderWorker.ts?worker-source";

/** The worker must answer `start` (`booting`) within this long, or the main thread draws instead. */
const BOOT_TIMEOUT_MS = 2500;
/**
 * Once it has answered, the worker has this long to make WebGL2 and compile the lens program. A
 * slow but live worker still wins: falling back would pay the same WebGL2 cost on the main thread,
 * and a fixed deadline near the worker's boot time made each load race between two render paths.
 */
const READY_TIMEOUT_MS = 10000;
/** Keep at most 1 worker frame in flight so slow readback batches never pile up in Gecko's OffscreenCanvas IPC queue or add 2-frame drag lag. */
const MAX_IN_FLIGHT = 1;

/** Bitmaps keep the canvas's own straight values: no premultiply, no color conversion. */
const BITMAP_OPTIONS: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };

interface WorkerEvents {
  ready(): void;
  failed(reason: string): void;
  reset(): void;
}

type ReadResult = { width: number; height: number; pixels: Uint8Array<ArrayBuffer> } | null;

type SendBuilder = () =>
  | { message: ToWorker; transfer: Transferable[] }
  | null
  | Promise<{ message: ToWorker; transfer: Transferable[] } | null>;

/** Safely snapshot a source into a straight-alpha ImageBitmap, returning null if tainted/unready. */
function snapshotBitmap(source: AtlasSource | LensBackdropSource): Promise<ImageBitmap | null> {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    if (!source.complete || source.naturalWidth === 0 || source.naturalHeight === 0) {
      return Promise.resolve(null);
    }
  }
  try {
    return createImageBitmap(source, BITMAP_OPTIONS).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

class WorkerAtlasPagesPort implements AtlasPagesPort {
  compactions = 0;
  /** Worker uploads straight-alpha ImageBitmaps which `AtlasPages` premultiplies on the GPU. */
  readonly straightAlpha = true;
  private readonly enqueue: (build: SendBuilder) => void;
  private readonly isActive: () => boolean;

  constructor(enqueue: (build: SendBuilder) => void, isActive: () => boolean) {
    this.enqueue = enqueue;
    this.isActive = isActive;
  }

  sync(pages: readonly AtlasPageSize[]): void {
    if (!this.isActive()) return;
    const copy: AtlasPageSize[] = pages.map((p) => (p ? { width: p.width, height: p.height } : null));
    this.enqueue(() => ({ message: { type: "atlas-sync", pages: copy }, transfer: [] }));
  }

  execute(plan: CompactionPlan): boolean {
    if (!this.isActive()) return false;
    this.compactions += 1;
    this.enqueue(() => ({ message: { type: "atlas-compact", plan }, transfer: [] }));
    return true;
  }

  upload(place: Placement, source: AtlasSource): void {
    if (!this.isActive() || place.width <= 0 || place.height <= 0) return;
    // Snapshot immediately so callers reusing a scratch canvas (sceneCapture.drain) can't race.
    const pending = snapshotBitmap(source);
    const placeCopy: Placement = { ...place };
    this.enqueue(async () => {
      const bitmap = await pending;
      if (!bitmap || !this.isActive()) {
        bitmap?.close();
        return null;
      }
      return { message: { type: "atlas-upload", place: placeCopy, bitmap }, transfer: [bitmap] };
    });
  }

  dispose(): void {
    if (!this.isActive()) return;
    this.enqueue(() => ({ message: { type: "atlas-dispose" }, transfer: [] }));
  }
}

class WorkerSceneGpuPort implements SceneGpuPort {
  readonly maxTexture: number;
  readonly pages: WorkerAtlasPagesPort;
  private readonly enqueue: (build: SendBuilder) => void;
  private readonly requestRead: (mirror: string) => Promise<ReadResult>;
  private readonly mirrorIds = new Set<string>();
  private program: "idle" | "compiling" | "ready" = "idle";
  private onCompiled: (() => void) | null = null;
  private retired = false;

  constructor(
    maxTexture: number,
    enqueue: (build: SendBuilder) => void,
    requestRead: (mirror: string) => Promise<ReadResult>,
  ) {
    this.maxTexture = maxTexture;
    this.enqueue = enqueue;
    this.requestRead = requestRead;
    this.pages = new WorkerAtlasPagesPort(enqueue, () => !this.retired);
  }

  get mirrors(): number {
    return this.mirrorIds.size;
  }

  isLost(): boolean {
    return this.retired;
  }

  retire(): void {
    this.retired = true;
    this.onCompiled = null;
    this.mirrorIds.clear();
  }

  markCompiled(): void {
    if (this.retired) return;
    this.program = "ready";
    const cb = this.onCompiled;
    this.onCompiled = null;
    cb?.();
  }

  compiled(onReady: () => void): boolean {
    if (this.retired) return false;
    if (this.program === "ready") return true;
    this.onCompiled = onReady;
    if (this.program === "compiling") return false;
    this.program = "compiling";
    this.enqueue(() => ({ message: { type: "scene-compile" }, transfer: [] }));
    return false;
  }

  createStage(stage: number): boolean {
    if (this.retired) return false;
    this.enqueue(() => ({ message: { type: "scene-create-stage", stage }, transfer: [] }));
    return true;
  }

  disposeStage(stage: number): void {
    if (this.retired) return;
    this.enqueue(() => ({ message: { type: "scene-dispose-stage", stage }, transfer: [] }));
  }

  syncStage(stage: number, sync: StageSync): void {
    if (this.retired) return;
    // Slice every Float32Array so DisplayList's reused buffers on the main thread stay intact.
    const transfer: Transferable[] = [];
    let instances: WorkerStageSync["instances"] = null;
    if (sync.instances) {
      const data = new Float32Array(sync.instances.data);
      transfer.push(data.buffer);
      instances = { data, runs: sync.instances.runs.map((r) => ({ ...r })) };
    }
    let clips: WorkerStageSync["clips"] = null;
    if (sync.clips) {
      const data = new Float32Array(sync.clips.data);
      transfer.push(data.buffer);
      clips = { data, count: sync.clips.count };
    }
    const offsets = new Float32Array(sync.offsets);
    transfer.push(offsets.buffer);
    const payload: WorkerStageSync = { instances, clips, offsets };
    this.enqueue(() => ({
      message: { type: "scene-sync-stage", stage, sync: payload },
      transfer,
    }));
  }

  paint(mirror: string, stage: number, width: number, height: number, view: PaintView): SceneBackdropRef | null {
    if (this.retired) return null;
    this.mirrorIds.add(mirror);
    const viewCopy: PaintView = {
      originX: view.originX,
      originY: view.originY,
      scaleX: view.scaleX,
      scaleY: view.scaleY,
      clear: [view.clear[0], view.clear[1], view.clear[2], view.clear[3]],
    };
    const telemetry = getGlassTelemetry().enabled;
    this.enqueue(() => ({
      message: { type: "scene-paint", mirror, stage, width, height, view: viewCopy, telemetry },
      transfer: [],
    }));
    return { scene: mirror, width, height };
  }

  release(mirror: string): void {
    this.mirrorIds.delete(mirror);
    if (this.retired) return;
    this.enqueue(() => ({ message: { type: "scene-release", mirror }, transfer: [] }));
  }

  read(): ReadResult {
    return null;
  }

  readAsync(mirror: string): Promise<ReadResult> {
    if (this.retired) return Promise.resolve(null);
    return this.requestRead(mirror);
  }
}

export class WorkerRenderHost implements RenderHost {
  readonly kind = "worker" as const;
  private state: "starting" | "ready" | "failed" = "starting";
  private worker: Worker | null = null;
  private url: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private readSeq = 0;
  private maxTexture = 4096;
  private scenePort: WorkerSceneGpuPort | null = null;
  private readonly inFlight = new Map<number, (outcomes: readonly LensRenderOutcome[]) => void>();
  private readonly unionInFlight = new Map<number, (outcome: LensRenderOutcome) => void>();
  private readonly pendingReads = new Map<number, (result: ReadResult) => void>();
  /** Messages go out in order, each after the bitmaps it carries are made. */
  private chain: Promise<void> = Promise.resolve();
  private readonly events: WorkerEvents;
  /** How long the worker took to become ready (ms), for the gates. */
  readyMs: number | null = null;

  constructor(events: WorkerEvents) {
    this.events = events;
  }

  /** Start the worker. False if it couldn't even be created (then nothing else happens). */
  start(): boolean {
    try {
      this.url = URL.createObjectURL(new Blob([RENDER_WORKER_SOURCE], { type: "text/javascript" }));
      const worker = new Worker(this.url);
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<FromWorker>) => this.receive(event.data);
      worker.onerror = (event) => {
        event.preventDefault();
        this.fail(`error: ${event.message || "worker"}`);
      };
      worker.onmessageerror = () => this.fail("messageerror");
    } catch {
      this.stop();
      this.state = "failed";
      return false;
    }
    this.timer = setTimeout(() => this.fail("timeout"), BOOT_TIMEOUT_MS);
    this.post({ type: "start" });
    return true;
  }

  pending(): boolean {
    return this.state === "starting";
  }

  busy(): boolean {
    return this.inFlight.size >= MAX_IN_FLIGHT;
  }

  onReset(): () => void {
    // `SwitchingHost` hears resets through `WorkerEvents`.
    return () => {};
  }

  lensReady(): boolean {
    return this.state === "ready";
  }

  scene(): SceneGpuPort | null {
    if (this.state !== "ready") return null;
    if (!this.scenePort || this.scenePort.isLost()) {
      this.scenePort = new WorkerSceneGpuPort(
        this.maxTexture,
        (build) => this.send(build),
        (mirror) => this.readSceneMirror(mirror),
      );
    }
    return this.scenePort;
  }

  attachSurface(id: string, canvas: HTMLCanvasElement, options?: SurfaceAttachOptions): boolean {
    if (this.state === "failed" || typeof canvas.transferControlToOffscreen !== "function") return false;
    let offscreen: OffscreenCanvas;
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch {
      return false;
    }
    const desynchronized = Boolean(options?.desynchronized);
    this.send(() => ({
      message: { type: "attach", id, canvas: offscreen, ...(desynchronized ? { desynchronized: true } : {}) },
      transfer: [offscreen],
    }));
    return true;
  }

  detachSurface(id: string): void {
    this.send(() => ({ message: { type: "detach", id }, transfer: [] }));
  }

  clearSurface(id: string): void {
    this.send(() => ({ message: { type: "clear", id }, transfer: [] }));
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
    const pending = snapshotBitmap(source);
    this.send(async () => {
      const ready = await pending;
      if (!ready) return null;
      return { message: { type: "blit", id, bitmap: ready, sx, sy, sw, sh, width, height }, transfer: [ready] };
    });
  }

  renderBatch(jobs: readonly HostLensJob[], done: (outcomes: readonly LensRenderOutcome[]) => void): void {
    if (this.state !== "ready" || jobs.length === 0) {
      done(jobs.map(() => "unavailable"));
      return;
    }
    const seq = ++this.seq;
    // Start all Canvas 2D snapshots synchronously before returning; GPU-scene refs transfer 0 pixels.
    const bitmaps = jobs.map((job) =>
      "scene" in job.backdrop ? null : snapshotBitmap(job.backdrop),
    );
    const sentIndices: number[] = [];
    this.inFlight.set(seq, (outcomes) => {
      const all: LensRenderOutcome[] = jobs.map(() => "tainted");
      for (let k = 0; k < sentIndices.length; k++) {
        all[sentIndices[k]] = outcomes[k] ?? "unavailable";
      }
      done(all);
    });
    const telemetry = getGlassTelemetry().enabled;
    this.send(async () => {
      const sent: WorkerLensJob[] = [];
      const transfer: Transferable[] = [];
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        if ("scene" in job.backdrop) {
          sentIndices.push(i);
          sent.push({
            surface: job.surface,
            backdrop: job.backdrop,
            params: job.params,
            sourceSignature: job.sourceSignature,
          });
          continue;
        }
        const pending = bitmaps[i];
        const backdrop = pending ? await pending : null;
        if (!backdrop) continue;
        sentIndices.push(i);
        sent.push({
          surface: job.surface,
          backdrop,
          params: job.params,
          sourceSignature: job.sourceSignature,
        });
        transfer.push(backdrop);
      }
      if (sent.length === 0) {
        const cb = this.inFlight.get(seq);
        this.inFlight.delete(seq);
        cb?.([]);
        return null;
      }
      return { message: { type: "frame", seq, jobs: sent, telemetry }, transfer };
    });
  }

  renderUnion(
    surface: string,
    backdrop: LensBackdropSource | SceneBackdropRef,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    sourceSignature: string,
    done: (outcome: LensRenderOutcome) => void,
  ): void {
    if (this.state !== "ready" || capsules.length === 0) {
      done("unavailable");
      return;
    }
    const seq = ++this.seq;
    const pending = "scene" in backdrop ? null : snapshotBitmap(backdrop);
    const capsCopy = capsules.map((c) => ({ ...c }));
    const telemetry = getGlassTelemetry().enabled;
    this.unionInFlight.set(seq, done);
    this.send(async () => {
      if ("scene" in backdrop) {
        return {
          message: {
            type: "union",
            seq,
            surface,
            backdrop,
            capsules: capsCopy,
            mergeK,
            params,
            sourceSignature,
            telemetry,
          },
          transfer: [],
        };
      }
      const bitmap = pending ? await pending : null;
      if (!bitmap) {
        const cb = this.unionInFlight.get(seq);
        this.unionInFlight.delete(seq);
        cb?.("tainted");
        return null;
      }
      return {
        message: {
          type: "union",
          seq,
          surface,
          backdrop: bitmap,
          capsules: capsCopy,
          mergeK,
          params,
          sourceSignature,
          telemetry,
        },
        transfer: [bitmap],
      };
    });
  }

  /** Stop the worker for good. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.scenePort?.retire();
    this.scenePort = null;
    this.worker?.terminate();
    this.worker = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.inFlight.clear();
    this.unionInFlight.clear();
    for (const resolve of this.pendingReads.values()) resolve(null);
    this.pendingReads.clear();
  }

  private readSceneMirror(mirror: string): Promise<ReadResult> {
    if (this.state !== "ready") return Promise.resolve(null);
    const id = ++this.readSeq;
    return new Promise((resolve) => {
      this.pendingReads.set(id, resolve);
      this.send(() => ({ message: { type: "scene-read", id, mirror }, transfer: [] }));
    });
  }

  private post(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer);
  }

  private send(build: SendBuilder): void {
    if (this.state === "failed") return;
    this.chain = this.chain
      .then(async () => {
        const built = await build();
        if (!built) return;
        if (this.state !== "failed") {
          this.post(built.message, built.transfer);
        } else {
          for (const item of built.transfer) {
            if (typeof ImageBitmap !== "undefined" && item instanceof ImageBitmap) item.close();
          }
        }
      })
      .catch((error: unknown) => this.fail(`send: ${error instanceof Error ? error.message : String(error)}`));
  }

  private receive(message: FromWorker): void {
    switch (message.type) {
      case "booting":
        if (this.state !== "starting") return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.fail("timeout"), READY_TIMEOUT_MS);
        return;
      case "ready":
        if (this.state !== "starting") return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (this.url) URL.revokeObjectURL(this.url);
        this.url = null;
        this.maxTexture = message.maxTexture || 4096;
        this.state = "ready";
        this.readyMs = message.ms;
        this.events.ready();
        return;
      case "failed":
        this.fail(message.reason);
        return;
      case "error":
        this.fail(`error: ${message.message}`);
        return;
      case "scene-compiled":
        this.scenePort?.markCompiled();
        return;
      case "scene-read-result": {
        const resolve = this.pendingReads.get(message.id);
        this.pendingReads.delete(message.id);
        if (!resolve) return;
        if (!message.pixels || message.width <= 0 || message.height <= 0) {
          resolve(null);
        } else {
          resolve({
            width: message.width,
            height: message.height,
            pixels: new Uint8Array(message.pixels),
          });
        }
        return;
      }
      case "reset":
        // Retire the previous GPU scene port so `gpuScene.ts` sees a fresh port and re-uploads.
        this.scenePort?.retire();
        this.scenePort = null;
        this.events.reset();
        return;
      case "done": {
        if (message.telemetry) getGlassTelemetry().merge(message.telemetry);
        const done = this.inFlight.get(message.seq);
        this.inFlight.delete(message.seq);
        done?.(message.outcomes);
        return;
      }
      case "union-done": {
        if (message.telemetry) getGlassTelemetry().merge(message.telemetry);
        const done = this.unionInFlight.get(message.seq);
        this.unionInFlight.delete(message.seq);
        done?.(message.outcome);
        return;
      }
    }
  }

  private fail(reason: string): void {
    if (this.state === "failed") return;
    this.state = "failed";
    this.stop();
    this.events.failed(reason);
  }
}

/**
 * What the mirrors hold: the worker host while it works, else the main-thread one. Remembers each
 * mirror's canvas so a fallback can give the new host fresh ones.
 */
class SwitchingHost implements RenderHost {
  private current: RenderHost;
  private readonly canvases = new Map<string, HTMLCanvasElement>();
  private readonly surfaceOptions = new Map<string, SurfaceAttachOptions>();
  private readonly listeners = new Set<() => void>();
  private readonly drawCounts = new Map<string, number>();
  private unsubscribe: () => void;
  /** Why the worker isn't used, for the gates: "off", "unsupported", or what failed. */
  workerStatus: string;

  constructor(wanted: boolean) {
    this.workerStatus = wanted ? "starting" : "off";
    this.current = new LocalRenderHost();
    if (wanted && workerCapable()) {
      const worker = new WorkerRenderHost({
        ready: () => {
          this.workerStatus = "ready";
          this.notify();
        },
        failed: (reason) => this.fallBack(reason),
        reset: () => this.notify(),
      });
      if (worker.start()) this.current = worker;
      else this.workerStatus = "failed: create";
    } else if (wanted) {
      this.workerStatus = "unsupported";
    }
    this.unsubscribe = this.current.onReset(() => this.notify());
    exposeStatus(this);
  }

  get kind(): RenderHost["kind"] {
    return this.current.kind;
  }

  /** The worker host, while it is the one in use. */
  get worker(): WorkerRenderHost | null {
    return this.current instanceof WorkerRenderHost ? this.current : null;
  }

  pending(): boolean {
    return this.current.pending();
  }

  busy(): boolean {
    return this.current.busy();
  }

  onReset(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  lensReady(): boolean {
    return this.current.lensReady();
  }

  scene(): SceneGpuPort | null {
    return this.current.scene();
  }

  attachSurface(id: string, canvas: HTMLCanvasElement, options?: SurfaceAttachOptions): boolean {
    this.canvases.set(id, canvas);
    if (options) this.surfaceOptions.set(id, options);
    else this.surfaceOptions.delete(id);
    return this.current.attachSurface(id, canvas, options);
  }

  detachSurface(id: string): void {
    this.canvases.delete(id);
    this.surfaceOptions.delete(id);
    this.current.detachSurface(id);
  }

  clearSurface(id: string): void {
    this.current.clearSurface(id);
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
    if (getGlassTelemetry().enabled) {
      this.drawCounts.set(id, (this.drawCounts.get(id) ?? 0) + 1);
    }
    this.current.blitSurface(id, source, sx, sy, sw, sh, width, height);
  }

  renderBatch(jobs: readonly HostLensJob[], done: (outcomes: readonly LensRenderOutcome[]) => void): void {
    if (getGlassTelemetry().enabled) {
      for (const job of jobs) {
        this.drawCounts.set(job.surface, (this.drawCounts.get(job.surface) ?? 0) + 1);
      }
    }
    this.current.renderBatch(jobs, done);
  }

  renderUnion(
    surface: string,
    backdrop: LensBackdropSource | SceneBackdropRef,
    capsules: readonly UnionCapsule[],
    mergeK: number,
    params: LensRenderParams,
    sourceSignature: string,
    done: (outcome: LensRenderOutcome) => void,
  ): void {
    if (getGlassTelemetry().enabled) {
      this.drawCounts.set(surface, (this.drawCounts.get(surface) ?? 0) + 1);
    }
    this.current.renderUnion(surface, backdrop, capsules, mergeK, params, sourceSignature, done);
  }

  draws(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, n] of this.drawCounts) out[id] = n;
    return out;
  }

  resetDraws(): void {
    this.drawCounts.clear();
  }

  surfaceCanvas(id: string): HTMLCanvasElement | null {
    return this.canvases.get(id) ?? null;
  }

  private fallBack(reason: string): void {
    if (!(this.current instanceof WorkerRenderHost)) return;
    this.workerStatus = `failed: ${reason}`;
    this.unsubscribe();
    const local = new LocalRenderHost();
    this.current = local;
    this.unsubscribe = local.onReset(() => this.notify());
    for (const [id, old] of this.canvases) {
      const fresh = document.createElement("canvas");
      fresh.className = old.className;
      fresh.hidden = old.hidden;
      fresh.width = 1;
      fresh.height = 1;
      old.replaceWith(fresh);
      this.canvases.set(id, fresh);
      local.attachSurface(id, fresh, this.surfaceOptions.get(id));
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Whether this browser can draw from a worker into a page canvas. */
export function workerCapable(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof createImageBitmap === "function" &&
    typeof URL.createObjectURL === "function" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function"
  );
}

/**
 * Whether to run Tier 2 rendering in the inline Web Worker when the browser supports it.
 * Enabled by default on worker-capable browsers (Firefox, Safari 17+); browsers without
 * WebGL2-in-Worker (iOS 16 WebKit Bug 254071) or blocked by CSP fall back cleanly to
 * `LocalRenderHost`. Explicit override: `?lgwWorker=0|1`, then `window.__lgwWorker`.
 */
function workerWanted(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const param = new URLSearchParams(window.location.search).get("lgwWorker");
    if (param === "0") return false;
    if (param === "1") return true;
  } catch {
    // No usable location: fall through to the global.
  }
  const flag = (window as unknown as { __lgwWorker?: unknown }).__lgwWorker;
  if (flag === false) return false;
  if (flag === true) return true;
  return true;
}

function exposeStatus(host: SwitchingHost): void {
  if (typeof window === "undefined") return;
  (window as unknown as Record<string, unknown>).__lgwRenderHost = {
    kind: () => host.kind,
    status: () => host.workerStatus,
    readyMs: () => host.worker?.readyMs ?? null,
    draws: () => host.draws(),
    resetDraws: () => host.resetDraws(),
    surfaceCanvas: (id: string) => host.surfaceCanvas(id),
  };
}

let host: SwitchingHost | null = null;

/** The render host the Tier 2 mirrors use. Starts the worker, if wanted, on first call. */
export function getRenderHost(): RenderHost {
  host ??= new SwitchingHost(workerWanted());
  return host;
}

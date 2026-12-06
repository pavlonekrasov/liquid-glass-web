/**
 * The GL half of the Tier 2 GPU scene: the atlas page textures, one item painter per stage and
 * one backdrop target per mirror, all in the lens renderer's context. `gpuScene.ts` keeps the DOM
 * half (eligibility, capture, display list, atlas planning) and drives this through
 * `SceneGpuPort`, whose calls carry only ids, numbers, typed arrays and bitmap sources, so the
 * same class can run on the main thread or in a render worker.
 */

import type { Run } from "../../core/displayList.ts";
import { AtlasPages, type AtlasPageSize, type AtlasSource } from "./atlasPages.ts";
import type { CompactionPlan, Placement } from "./atlasPlanner.ts";
import { createTarget, deleteTarget, type GL, type Target } from "./gl.ts";
import { ItemPainter, type PaintView, startItemProgram } from "./itemPainter.ts";

/** The atlas page operations `GpuAtlas` forwards (its planner stays with the capture). */
export interface AtlasPagesPort {
  /** Compactions run so far (telemetry and the G3 gate read it). */
  readonly compactions: number;
  readonly straightAlpha: boolean | null;
  sync(pages: readonly AtlasPageSize[]): void;
  execute(plan: CompactionPlan): boolean;
  upload(place: Placement, source: AtlasSource): void;
  dispose(): void;
}

/** What changed in a stage's display list since it was last sent. */
export interface StageSync {
  /** `DisplayList.instances` when it rebuilt them, else null. */
  readonly instances: { readonly data: Float32Array; readonly runs: readonly Run[] } | null;
  /** `DisplayList.clipData` when instances rebuilt or its clip version moved, else null. */
  readonly clips: { readonly data: Float32Array; readonly count: number } | null;
  /** This frame's scroll offsets (`DisplayList.scrollOffsets`). */
  readonly offsets: Float32Array;
}

/** A mirror backdrop the GPU scene painted, by mirror id; the render host resolves it to a texture. */
export interface SceneBackdropRef {
  readonly scene: string;
  readonly width: number;
  readonly height: number;
}

export interface SceneGpuPort {
  /** The context's MAX_TEXTURE_SIZE, for the atlas planner. */
  readonly maxTexture: number;
  readonly pages: AtlasPagesPort;
  /** Backdrop targets held. */
  readonly mirrors: number;
  isLost(): boolean;
  /** Whether the item program has compiled; starts it, and calls `onReady` once it has. */
  compiled(onReady: () => void): boolean;
  createStage(stage: number): boolean;
  disposeStage(stage: number): void;
  syncStage(stage: number, sync: StageSync): void;
  /** Paint `stage` into the mirror's `width` x `height` backdrop target. */
  paint(mirror: string, stage: number, width: number, height: number, view: PaintView): SceneBackdropRef | null;
  release(mirror: string): void;
  /** The mirror's backdrop texels, premultiplied, row 0 = CSS top. For the verification gates. */
  read(mirror: string): { width: number; height: number; pixels: Uint8Array<ArrayBuffer> } | null;
  /** Async variant when the GPU scene runs in a render worker. */
  readAsync?(mirror: string): Promise<{ width: number; height: number; pixels: Uint8Array<ArrayBuffer> } | null>;
}

export class SceneGpu implements SceneGpuPort {
  readonly gl: GL;
  readonly pages: AtlasPages;
  readonly maxTexture: number;
  private readonly painters = new Map<number, ItemPainter>();
  private readonly targets = new Map<string, Target>();
  /** The item shader: not asked for yet, compiling in the background, or ready to use. */
  private program: "idle" | "compiling" | "ready" = "idle";
  /** Called when the compile finishes, so waiting mirrors redraw on the GPU scene. */
  private onCompiled: (() => void) | null = null;
  /** Set once a newer context replaced this one: pending compile polls stop. */
  private retired = false;

  constructor(gl: GL) {
    this.gl = gl;
    this.maxTexture = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096;
    this.pages = new AtlasPages(gl);
  }

  get mirrors(): number {
    return this.targets.size;
  }

  isLost(): boolean {
    return this.retired || this.gl.isContextLost();
  }

  /** Stop using this context (a new one replaced it after a loss). */
  retire(): void {
    this.retired = true;
  }

  /**
   * Whether the item program has compiled. Until then mirrors keep the Canvas 2D scene painter:
   * compiling it, waiting for it and walking the whole scene inside the first frame that showed
   * glass stalled that frame 642-773 ms in Firefox (395 ms before the GPU scene). Firefox has no
   * KHR_parallel_shader_compile, but a fence polled between tasks costs ~0 ms there and signals
   * when the compile is done (119-146 ms); then the link check waits 0 ms.
   */
  compiled(onReady: () => void): boolean {
    if (this.program === "ready") return true;
    this.onCompiled = onReady;
    if (this.program === "compiling") return false;
    this.program = "compiling";
    const done = () => {
      this.program = "ready";
      const ready = this.onCompiled;
      this.onCompiled = null;
      ready?.();
    };
    const gl = this.gl;
    // Submit after this frame's copies: Firefox runs a context's GL commands one at a time on its
    // GPU process, so a compile queued before them made this frame's copies wait for it.
    setTimeout(() => {
      if (this.isLost()) return;
      let fence: WebGLSync | null = null;
      try {
        startItemProgram(gl);
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
      } catch {
        fence = null;
      }
      if (!fence) {
        // Can't tell when it is done: let the stage wait for it, as before.
        done();
        return;
      }
      const sync = fence;
      const poll = () => {
        if (this.isLost()) return;
        if (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
          setTimeout(poll, 16);
          return;
        }
        gl.deleteSync(sync);
        done();
      };
      setTimeout(poll, 16);
    }, 0);
    return false;
  }

  createStage(stage: number): boolean {
    this.disposeStage(stage);
    try {
      const painter = new ItemPainter(this.gl);
      const warmTarget = createTarget(this.gl, 2, 2);
      if (warmTarget) {
        painter.warm(warmTarget);
        deleteTarget(this.gl, warmTarget);
      }
      this.painters.set(stage, painter);
      return true;
    } catch {
      return false;
    }
  }

  disposeStage(stage: number): void {
    const painter = this.painters.get(stage);
    if (!painter) return;
    this.painters.delete(stage);
    if (!this.gl.isContextLost()) painter.dispose();
  }

  syncStage(stage: number, sync: StageSync): void {
    const painter = this.painters.get(stage);
    if (!painter) return;
    if (sync.instances) painter.setInstances(sync.instances.data, sync.instances.runs);
    if (sync.clips) painter.setClips(sync.clips.data, sync.clips.count);
    painter.setScroll(sync.offsets);
  }

  paint(mirror: string, stage: number, width: number, height: number, view: PaintView): SceneBackdropRef | null {
    const painter = this.painters.get(stage);
    if (!painter || this.gl.isContextLost()) return null;
    let target = this.targets.get(mirror);
    if (!target || target.width !== width || target.height !== height) {
      deleteTarget(this.gl, target);
      target = createTarget(this.gl, width, height) ?? undefined;
      if (!target) {
        this.targets.delete(mirror);
        return null;
      }
      this.targets.set(mirror, target);
    }
    painter.paint(target, view, this.pages);
    return { scene: mirror, width, height };
  }

  /** The texture behind a `SceneBackdropRef`. */
  target(mirror: string): Target | null {
    return this.targets.get(mirror) ?? null;
  }

  release(mirror: string): void {
    const target = this.targets.get(mirror);
    this.targets.delete(mirror);
    if (target && !this.gl.isContextLost()) deleteTarget(this.gl, target);
  }

  read(mirror: string): { width: number; height: number; pixels: Uint8Array<ArrayBuffer> } | null {
    const target = this.targets.get(mirror);
    if (!target || this.gl.isContextLost()) return null;
    const gl = this.gl;
    const pixels = new Uint8Array(target.width * target.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { width: target.width, height: target.height, pixels };
  }
}

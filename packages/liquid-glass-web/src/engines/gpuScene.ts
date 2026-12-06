/**
 * Tier 2 GPU scene (Phase 2 of the approved GPU plan): one retained display list per
 * `<GlassStage>` scene, repainted on the GPU into each mirror's backdrop texture in the shared
 * lens WebGL2 context. The lens pass then samples that texture directly: no Canvas 2D repaint
 * and no texture upload per mirror per frame.
 *
 * Per frame, a stage does at most:
 * - read each captured scroller's scroll position (no DOM walk) and upload one offsets table;
 * - refresh playing video / canvas bitmaps in place;
 * - paint each dirty mirror's crop from the retained display list (instanced quads).
 * The DOM is walked (`SceneCapture.capture`) only when the capture epoch moves (mutations,
 * resize, pointer, loads, visibility: see backdropMirror.ts), when a sticky element's scroller
 * moved, or when scrolling nears the edge of the captured window.
 *
 * A mirror uses the Canvas 2D `scenePainter` instead when this path cannot reproduce what it
 * would: explicit `data-lgw-backdrop` media, glass inside its own scene, overlays stacked
 * between the scene and the glass, `mix-blend-mode`, or cross-origin pixels. It also does while
 * the item shader compiles on first use, so the first frame that shows glass doesn't wait for it,
 * and while a stage's first capture is still being spread over the tasks between frames.
 */

import type { Box } from "../core/backdrop.ts";
import { DisplayList } from "../core/displayList.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";
import { GpuAtlas } from "./gpu/atlas.ts";
import type { SceneBackdropRef, SceneGpuPort } from "./gpu/sceneGpu.ts";
import { type CaptureOutcome, SceneCapture } from "./sceneCapture.ts";
import { findExplicitBackdrop, findInterveningOverlays } from "./scenePainter.ts";

/** A backdrop texture in the lens context (what the lens renderer samples for a GPU-scene mirror). */
export interface GpuBackdropTexture {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

export interface GpuSceneBackdrop {
  /** Changes whenever what this mirror's crop shows may have changed. */
  readonly sourceKey: string;
  readonly isLive: boolean;
  /** Paint the crop into this mirror's backdrop texture. */
  paint(): SceneBackdropRef | null;
}

export interface GpuSceneRequest {
  readonly mirrorId: string;
  readonly glass: HTMLElement;
  readonly glassBox: Box;
  /** Padded crop, viewport CSS px. */
  readonly crop: Box;
  readonly dpr: number;
  /** Bumped by everything that may change the scene except scrolling. */
  readonly captureEpoch: number;
  /** The mirror tick's frame number: per-stage work runs once per frame. */
  readonly frame: number;
  /** The render host's GPU scene side (`RenderHost.scene`), asked for once the mirror is eligible. */
  readonly gpu: () => SceneGpuPort | null;
  readonly onAsyncLoad: () => void;
  /** Redraw the mirrors without a recapture: a stage's first capture finished between frames. */
  readonly onReady: () => void;
}

interface StageState {
  readonly id: number;
  readonly stage: HTMLElement;
  readonly scene: HTMLElement;
  readonly list: DisplayList;
  readonly capture: SceneCapture;
  epoch: number;
  scale: number;
  outcome: CaptureOutcome | null;
  deltasAtCapture: Float32Array;
  frame: number;
  syncedFrame: number;
  /** The display list's clip version last sent to the GPU side. */
  clipVersion: number;
  offsets: Float32Array;
  offsetsSig: string;
  liveFrame: number;
  /** The first capture is running between frames (see `warmed`). */
  warming: boolean;
  /** The newest request for this stage, for the first capture's scale, epoch and callback. */
  request: GpuSceneRequest;
}

interface Host {
  readonly gpu: SceneGpuPort;
  readonly atlas: GpuAtlas;
}

let host: Host | null = null;
const stages = new Map<HTMLElement, StageState>();
const eligibility = new Map<string, { epoch: number; ok: boolean }>();
/** Each painted mirror's glass and padded crop, for `readGpuSceneBackdrop`. */
const painted = new Map<string, { glass: HTMLElement; crop: Box }>();
let nextStageId = 1;
let sweptFrame = -1;

function ensureHost(gpu: SceneGpuPort): Host | null {
  if (host && host.gpu === gpu) return host;
  // First use, or a new context after a loss: everything made on the old one is gone.
  stages.clear();
  eligibility.clear();
  painted.clear();
  try {
    host = { gpu, atlas: new GpuAtlas(gpu.maxTexture, gpu.pages) };
  } catch {
    host = null;
  }
  exposeStats();
  return host;
}

function eligible(req: GpuSceneRequest, scene: HTMLElement): boolean {
  const cached = eligibility.get(req.mirrorId);
  if (cached && cached.epoch === req.captureEpoch) return cached.ok;
  let ok = false;
  try {
    const cs = getComputedStyle(scene);
    ok =
      cs.display !== "none" &&
      cs.visibility !== "hidden" &&
      !scene.contains(req.glass) &&
      !findExplicitBackdrop(req.glass, req.glassBox) &&
      findInterveningOverlays(req.glass, scene, req.glassBox).length === 0;
  } catch {
    ok = false;
  }
  eligibility.set(req.mirrorId, { epoch: req.captureEpoch, ok });
  return ok;
}

function stageFor(h: Host, stage: HTMLElement, scene: HTMLElement, req: GpuSceneRequest): StageState | null {
  const existing = stages.get(stage);
  if (existing && existing.scene === scene) return existing;
  if (existing) disposeStage(existing);
  try {
    const list = new DisplayList();
    const id = nextStageId++;
    if (!h.gpu.createStage(id)) return null;
    const state: StageState = {
      id,
      stage,
      scene,
      list,
      capture: new SceneCapture(stage, scene, h.atlas, list, req.onAsyncLoad),
      epoch: -1,
      scale: 0,
      outcome: null,
      deltasAtCapture: new Float32Array(0),
      frame: -1,
      syncedFrame: -1,
      clipVersion: -1,
      offsets: new Float32Array(4),
      offsetsSig: "",
      liveFrame: 0,
      warming: false,
      request: req,
    };
    stages.set(stage, state);
    return state;
  } catch {
    return null;
  }
}

function disposeStage(state: StageState): void {
  stages.delete(state.stage);
  if (host && !host.gpu.isLost()) {
    state.capture.dispose();
    host.gpu.disposeStage(state.id);
  }
}

/** Most ms one task of a stage's first capture spends drawing bitmaps. */
const WARM_SLICE_MS = 8;

/**
 * Run `step` between frames, with a time budget in ms: in idle time where the browser has
 * `requestIdleCallback` (with a 250 ms timeout, as Glass-HQ/liquid-glass (MIT) schedules its
 * capture in `packages/liquid-glass/src/capture/index.ts`), else in a task right after the next
 * frame. Safari has no idle callback; Glass-HQ's 50 ms timer there, one per slice, put the
 * switch-over 1.3-1.75 s after the first glass frame in WebKit.
 */
function betweenFrames(step: (budgetMs: number) => void): void {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback((deadline) => step(Math.min(WARM_SLICE_MS, Math.max(2, deadline.timeRemaining()))), {
      timeout: 250,
    });
  } else {
    requestAnimationFrame(() => setTimeout(() => step(WARM_SLICE_MS), 0));
  }
}

/**
 * Whether the stage has been captured. Its first capture rasterises every bitmap (~40 text,
 * gradient and icon bitmaps on /lab): run in the frame that switched over, it took 129-215 ms
 * in Firefox. So it runs between frames instead: one task walks the scene (new bitmaps are
 * queued), then tasks draw and upload them for a few ms each. Mirrors keep the scene painter
 * meanwhile and switch over, without another walk, once the queue is empty.
 */
function warmed(state: StageState, req: GpuSceneRequest): boolean {
  if (state.outcome) return true;
  state.request = req;
  if (state.warming) return false;
  state.warming = true;
  let walked: { outcome: CaptureOutcome; epoch: number; scale: number; deltas: Float32Array } | null = null;
  const step = (budgetMs: number) => {
    if (stages.get(state.stage) !== state) return; // disposed, or a new context started over
    if (!host || host.gpu.isLost()) {
      state.warming = false; // let the next request try again
      return;
    }
    const latest = state.request;
    let outcome: CaptureOutcome;
    if (!walked) {
      outcome = state.capture.capture(latest.dpr, true);
      walked = { outcome, epoch: latest.captureEpoch, scale: latest.dpr, deltas: state.capture.scrollDeltas() };
    } else {
      const unsupported = state.capture.drain(budgetMs);
      outcome = unsupported ? { ...walked.outcome, supported: false, reason: unsupported, items: 0 } : walked.outcome;
    }
    if (outcome.supported && state.capture.queued > 0) {
      betweenFrames(step);
      return;
    }
    state.outcome = outcome;
    state.epoch = walked.epoch;
    state.scale = walked.scale;
    state.deltasAtCapture = walked.deltas;
    state.warming = false;
    latest.onReady();
  };
  betweenFrames(step);
  return false;
}

/** Largest distance any scroller moved between two delta snapshots of the same capture. */
function drift(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return Infinity;
  let most = 0;
  for (let i = 0; i < a.length; i += 3) {
    most = Math.max(most, Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
  }
  return most;
}

/** Per-stage work for this frame: recapture if needed, scroll offsets, live media. */
function advance(state: StageState, req: GpuSceneRequest): CaptureOutcome | null {
  if (state.frame === req.frame && state.outcome) return state.outcome;
  state.frame = req.frame;
  let deltas = state.outcome ? state.capture.scrollDeltas() : new Float32Array(0);
  const moved = drift(deltas, state.deltasAtCapture);
  const viewport = Math.min(window.innerWidth || 0, window.innerHeight || 0) || 600;
  const recapture =
    !state.outcome ||
    state.epoch !== req.captureEpoch ||
    state.scale !== req.dpr ||
    (state.outcome.sticky && moved > 0) ||
    // The captured window reaches one viewport past each edge; recapture before content runs out.
    moved > viewport * 0.5;
  if (recapture) {
    state.outcome = state.capture.capture(req.dpr);
    state.epoch = req.captureEpoch;
    state.scale = req.dpr;
    deltas = state.capture.scrollDeltas();
    state.deltasAtCapture = deltas;
  }
  if (state.outcome?.supported && state.outcome.live && state.capture.refreshLive()) state.liveFrame += 1;
  state.offsets = state.list.scrollOffsets(deltas);
  let sig = "";
  for (let i = 0; i < state.offsets.length; i += 4) {
    sig += `${state.offsets[i].toFixed(2)},${state.offsets[i + 1].toFixed(2)};`;
  }
  state.offsetsSig = sig;
  return state.outcome;
}

function sweep(frame: number): void {
  if (sweptFrame === frame) return;
  sweptFrame = frame;
  for (const state of [...stages.values()]) {
    if (!state.stage.isConnected || !state.scene.isConnected) disposeStage(state);
  }
}

/**
 * The GPU scene backdrop for one mirror this frame, or null when the mirror should use the
 * Canvas 2D scene painter (see the header for when).
 */
export function prepareGpuSceneBackdrop(req: GpuSceneRequest): GpuSceneBackdrop | null {
  const stage = req.glass.closest<HTMLElement>(".lgw-stage");
  const scene = stage?.querySelector<HTMLElement>(":scope > .lgw-scene") ?? null;
  if (!stage || !scene) return null;
  if (!eligible(req, scene)) return null;
  const gpu = req.gpu();
  if (!gpu || gpu.isLost()) return null;
  const h = ensureHost(gpu);
  if (!h) return null;
  if (!gpu.compiled(req.onAsyncLoad)) return null;
  sweep(req.frame);
  const state = stageFor(h, stage, scene, req);
  if (!state || !warmed(state, req)) return null;
  const outcome = advance(state, req);
  // Nothing drawn: the scene painter decides, as it does when it paints no layer.
  if (!outcome?.supported || outcome.items === 0) return null;

  const { crop, dpr } = req;
  const pw = Math.max(2, Math.round(crop.width * dpr));
  const ph = Math.max(2, Math.round(crop.height * dpr));
  const stamp = state.list.pageStamp([crop.x, crop.y, crop.x + crop.width, crop.y + crop.height], state.offsets);
  const floor = outcome.floor.map((c) => c.toFixed(4)).join(",");
  const sourceKey =
    `gpu|${state.id}|${pw}x${ph}|${crop.x.toFixed(2)},${crop.y.toFixed(2)},${crop.width.toFixed(2)},${crop.height.toFixed(2)}` +
    `|s:${stamp}|o:${state.offsetsSig}|f:${floor}|c:${state.capture.contentVersion}|l:${outcome.live ? state.liveFrame : 0}`;

  return {
    sourceKey,
    isLive: outcome.live,
    paint() {
      if (gpu.isLost()) return null;
      const telemetry = getGlassTelemetry();
      const t0 = telemetry.enabled ? performance.now() : 0;
      if (state.syncedFrame !== req.frame) {
        const { data, runs, rebuilt } = state.list.instances(h.atlas);
        const clipsMoved = rebuilt || state.list.clipVersion !== state.clipVersion;
        const clips = clipsMoved ? state.list.clipData() : null;
        gpu.syncStage(state.id, {
          instances: rebuilt ? { data, runs } : null,
          clips: clips ? { data: clips.data, count: clips.count } : null,
          offsets: state.offsets,
        });
        if (clipsMoved) state.clipVersion = state.list.clipVersion;
        state.syncedFrame = req.frame;
      }
      const backdrop = gpu.paint(req.mirrorId, state.id, pw, ph, {
        originX: -crop.x,
        originY: -crop.y,
        scaleX: pw / Math.max(1e-6, crop.width),
        scaleY: ph / Math.max(1e-6, crop.height),
        clear: outcome.floor,
      });
      if (!backdrop) return null;
      if (telemetry.enabled) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2SceneDraw, performance.now() - t0);
      painted.set(req.mirrorId, { glass: req.glass, crop });
      return backdrop;
    },
  };
}

/** Free a detached mirror's backdrop texture. */
export function releaseGpuSceneMirror(mirrorId: string): void {
  eligibility.delete(mirrorId);
  painted.delete(mirrorId);
  if (host && !host.gpu.isLost()) host.gpu.release(mirrorId);
}

export interface GpuSceneStats {
  readonly stages: number;
  readonly items: number;
  readonly atlasBytes: number;
  readonly atlasBitmaps: number;
  readonly compactions: number;
  readonly straightAlpha: boolean | null;
  readonly mirrors: number;
}

function encodePremulBackdrop(target: {
  width: number;
  height: number;
  pixels: Uint8Array<ArrayBuffer>;
}): string | null {
  const { pixels } = target;
  // Texel row 0 is the CSS top; the target holds premultiplied color.
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    if (a > 0 && a < 255) {
      pixels[i] = Math.min(255, Math.round((pixels[i] * 255) / a));
      pixels[i + 1] = Math.min(255, Math.round((pixels[i + 1] * 255) / a));
      pixels[i + 2] = Math.min(255, Math.round((pixels[i + 2] * 255) / a));
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), target.width, target.height), 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * What the GPU scene last painted behind `glass`: its padded crop (viewport CSS px) and the
 * backdrop as a PNG data URL, before any refraction. For the verification gates only.
 */
export function readGpuSceneBackdrop(glass: Element): { crop: Box; url: string } | null {
  if (!host || host.gpu.isLost() || typeof document === "undefined") return null;
  for (const [mirrorId, entry] of painted) {
    if (entry.glass !== glass) continue;
    const target = host.gpu.read(mirrorId);
    if (!target) return null;
    const url = encodePremulBackdrop(target);
    return url ? { crop: entry.crop, url } : null;
  }
  return null;
}

/** Async version of `readGpuSceneBackdrop`: works both on the main thread and when GPU scene runs in a worker. */
export async function readGpuSceneBackdropAsync(glass: Element): Promise<{ crop: Box; url: string } | null> {
  if (!host || host.gpu.isLost() || typeof document === "undefined") return null;
  for (const [mirrorId, entry] of painted) {
    if (entry.glass !== glass) continue;
    const target = host.gpu.readAsync ? await host.gpu.readAsync(mirrorId) : host.gpu.read(mirrorId);
    if (!target) return null;
    const url = encodePremulBackdrop(target);
    return url ? { crop: entry.crop, url } : null;
  }
  return null;
}

/** Numbers the verification gates read (`window.__lgwGpuScene.stats()`). */
export function getGpuSceneStats(): GpuSceneStats {
  let items = 0;
  for (const state of stages.values()) items += state.list.items.size;
  return {
    stages: stages.size,
    items,
    atlasBytes: host?.atlas.bytes ?? 0,
    atlasBitmaps: host?.atlas.liveCount ?? 0,
    compactions: host?.atlas.compactions ?? 0,
    straightAlpha: host?.atlas.straightAlpha ?? null,
    mirrors: host?.gpu.mirrors ?? 0,
  };
}

function exposeStats(): void {
  if (typeof window === "undefined") return;
  (window as unknown as Record<string, unknown>).__lgwGpuScene = {
    stats: getGpuSceneStats,
    readBackdrop: readGpuSceneBackdrop,
    readBackdropAsync: readGpuSceneBackdropAsync,
  };
}

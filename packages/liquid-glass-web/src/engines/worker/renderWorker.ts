/**
 * The Tier 2 render worker: the same `LocalRenderHost` the main thread uses, run on the worker's
 * own `OffscreenCanvas` WebGL2 context, drawing into mirror canvases the page transferred here
 * (`transferControlToOffscreen`). Runs both the packed lens/union pass and the Phase 2 GPU scene
 * (atlas pages + instanced `ItemPainter`) in one context off the main thread.
 *
 * Built into a string at package build time (see `tsup.config.ts`) and started from a Blob URL
 * by `workerHost.ts`.
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/worker.ts`: one
 * context per worker, a start handshake, surfaces attached by message, a reply per frame.
 */

import { getGlassTelemetry, type GlassTelemetryCounters } from "../../core/telemetry.ts";
import { getSharedLensRenderer, onSharedLensContextRestored } from "../lensWebgl.ts";
import { LocalRenderHost } from "../renderHost.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

interface WorkerScope {
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;
const host = new LocalRenderHost();
const telemetry = getGlassTelemetry();

const post = (message: FromWorker, transfer?: Transferable[]) =>
  transfer && transfer.length > 0 ? scope.postMessage(message, transfer) : scope.postMessage(message);

function flushTelemetry(enabled: boolean): GlassTelemetryCounters | null {
  if (!enabled) return null;
  const counters = telemetry.snapshot();
  telemetry.reset();
  return counters;
}

function start(): void {
  const t0 = performance.now();
  if (typeof OffscreenCanvas === "undefined") {
    post({ type: "failed", reason: "no-offscreen-canvas" });
    return;
  }
  const lens = getSharedLensRenderer();
  if (!lens) {
    post({ type: "failed", reason: "no-webgl2" });
    return;
  }
  // The warm draw is queued; reading one pixel waits for it, so "ready" means the first visible
  // frame won't wait for the lens shader to compile (AGENTS.md W8).
  const pixel = new Uint8Array(4);
  lens.gl.readPixels(0, 0, 1, 1, lens.gl.RGBA, lens.gl.UNSIGNED_BYTE, pixel);
  if (lens.gl.isContextLost()) {
    post({ type: "failed", reason: "context-lost" });
    return;
  }
  const maxTexture = (lens.gl.getParameter(lens.gl.MAX_TEXTURE_SIZE) as number) || 4096;
  onSharedLensContextRestored(() => post({ type: "reset" }));
  post({ type: "ready", ms: performance.now() - t0, maxTexture });
}

function closeIfBitmap(source: ImageBitmap | { readonly scene: string }): void {
  if (!("scene" in source)) source.close();
}

function handle(message: ToWorker): void {
  switch (message.type) {
    case "start":
      start();
      return;
    case "attach":
      host.attachSurface(
        message.id,
        message.canvas,
        message.desynchronized ? { desynchronized: true } : undefined,
      );
      return;
    case "detach":
      host.detachSurface(message.id);
      return;
    case "clear":
      host.clearSurface(message.id);
      return;
    case "blit":
      host.blitSurface(
        message.id,
        message.bitmap,
        message.sx,
        message.sy,
        message.sw,
        message.sh,
        message.width,
        message.height,
      );
      message.bitmap.close();
      return;
    case "frame": {
      telemetry.setEnabled(message.telemetry);
      host.renderBatch(message.jobs, (outcomes) => {
        for (const job of message.jobs) closeIfBitmap(job.backdrop);
        post({
          type: "done",
          seq: message.seq,
          outcomes,
          telemetry: flushTelemetry(message.telemetry),
        });
      });
      return;
    }
    case "union": {
      telemetry.setEnabled(message.telemetry);
      host.renderUnion(
        message.surface,
        message.backdrop,
        message.capsules,
        message.mergeK,
        message.params,
        message.sourceSignature,
        (outcome) => {
          closeIfBitmap(message.backdrop);
          post({
            type: "union-done",
            seq: message.seq,
            outcome,
            telemetry: flushTelemetry(message.telemetry),
          });
        },
      );
      return;
    }
    case "scene-compile": {
      const scene = host.scene();
      if (!scene) return;
      if (scene.compiled(() => post({ type: "scene-compiled" }))) {
        post({ type: "scene-compiled" });
      }
      return;
    }
    case "atlas-sync": {
      host.scene()?.pages.sync(message.pages);
      return;
    }
    case "atlas-upload": {
      try {
        host.scene()?.pages.upload(message.place, message.bitmap);
      } finally {
        message.bitmap.close();
      }
      return;
    }
    case "atlas-compact": {
      const ok = host.scene()?.pages.execute(message.plan) ?? false;
      if (!ok) post({ type: "reset" });
      return;
    }
    case "atlas-dispose": {
      host.scene()?.pages.dispose();
      return;
    }
    case "scene-create-stage": {
      host.scene()?.createStage(message.stage);
      return;
    }
    case "scene-dispose-stage": {
      host.scene()?.disposeStage(message.stage);
      return;
    }
    case "scene-sync-stage": {
      host.scene()?.syncStage(message.stage, message.sync);
      return;
    }
    case "scene-paint": {
      telemetry.setEnabled(message.telemetry);
      host.scene()?.paint(message.mirror, message.stage, message.width, message.height, message.view);
      return;
    }
    case "scene-release": {
      host.scene()?.release(message.mirror);
      return;
    }
    case "scene-read": {
      const target = host.scene()?.read(message.mirror) ?? null;
      if (!target) {
        post({ type: "scene-read-result", id: message.id, width: 0, height: 0, pixels: null });
        return;
      }
      post(
        {
          type: "scene-read-result",
          id: message.id,
          width: target.width,
          height: target.height,
          pixels: target.pixels.buffer,
        },
        [target.pixels.buffer],
      );
      return;
    }
  }
}

scope.onmessage = (event) => {
  try {
    handle(event.data);
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};

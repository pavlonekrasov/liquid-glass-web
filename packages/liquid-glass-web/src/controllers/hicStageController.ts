import type { SRGB } from "../core/color.ts";
import {
  FRAG_HIC_BAR,
  FRAG_HIC_LOUPE,
  FRAG_HIC_METER,
  HIC_METER_WIDTH,
  MAX_HIC_LOUPES,
  MAX_HIC_SURFACES,
  VERT_FULL,
} from "../core/hicShaders.ts";
import { dualRimTerms } from "../core/optics.ts";
import type { ResolvedGlassConfig } from "../core/presets.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";
import { FrostCache } from "../engines/frostCache.ts";
import {
  sceneTexelAt,
  type HicGlassBridge,
  type HicMeter,
  type HicMeterColors,
  type HicPoint,
  type HicSurfaceKind,
} from "../engines/hicBridge.ts";
import { createProgram, createTexture, type WebGLProgramHandle } from "../engines/webgl.ts";
import { readNode, type GlassController, type GlassNodeSource } from "./contract.ts";
import { commitEffects, effectSlot, teardownEffects, type EffectCleanup } from "./runtime.ts";
import { nodeRef } from "./shared.ts";

/** Chrome 157+ HTML-in-Canvas experimental DOM extensions (runtime-guarded). */
interface HicCanvasElement extends HTMLCanvasElement {
  onpaint: ((ev: Event & { changedElements?: Element[] }) => void) | null;
  requestPaint: () => void;
  updateElementGeometry: (el: Element, transform: DOMMatrix) => void;
  getElementImageDefaultSize: (el: Element) => { width: number; height: number };
}

interface HicWebGL2Context extends WebGL2RenderingContext {
  texElementSubImage2D: (
    target: number,
    level: number,
    xoffset: number,
    yoffset: number,
    element: Element,
  ) => void;
}

/** The elements GlassStage renders for Tier 0: the HTML-in-canvas canvas and its two drawable layers. */
export interface HicStageNodes {
  /** `<canvas class="lgw-hic-canvas" content="drawable" layoutsubtree>`. */
  readonly canvas: GlassNodeSource<HTMLCanvasElement>;
  /** `<div class="lgw-hic-scene" drawable>`: what the glass refracts. */
  readonly scene: GlassNodeSource<HTMLElement>;
  /** `<div class="lgw-hic-chrome" drawable>`: the controls drawn over the glass. */
  readonly chrome: GlassNodeSource<HTMLElement>;
}

/** What `createHicStageController` takes, and what `update()` changes (HicStage's props). */
export interface HicStageControllerOptions {
  readonly config: ResolvedGlassConfig;
  readonly bridge: HicGlassBridge;
  /** Streams animated canvas backdrops (~30 Hz) into the Tier 0 scene. Default false. */
  readonly continuousScene?: boolean;
  /** Change it to refresh the Tier 0 scene texture right away. */
  readonly sceneKey?: string;
  /** Called when Tier 0 can't run here (no WebGL2 HTML-in-canvas, or blank uploads). */
  readonly onFallbackNeeded: () => void;
}

export interface HicStageDiagnostics {
  /** The WebGL2 renderer is set up and bound to the bridge (false after a fallback). */
  readonly bound: boolean;
}

export type HicStageController = GlassController<HicStageControllerOptions, HicStageDiagnostics>;

/** Meter readbacks in flight at once (3 pixel-pack buffers). */
const METER_BUFFERS = 3;

function surfaceKindCode(kind: HicSurfaceKind): number {
  if (kind === "glass") return 1;
  if (kind === "switch-track") return 2;
  return 3;
}

/**
 * Tier 0: renders the stage's glass in one WebGL2 HTML-in-canvas pass (Chrome 157+). The body of
 * `HicStage`, framework-free: its five effects keep their order and dependency lists (see
 * `runtime.ts`), and the WebGL effect is HicStage's, line for line (W8 warm-up included).
 */
export function createHicStageController(
  nodes: HicStageNodes,
  options: HicStageControllerOptions,
): HicStageController {
  let input: HicStageControllerOptions = options;
  let destroyed = false;
  const canvasRef = nodeRef(nodes.canvas);
  const sceneRef = nodeRef(nodes.scene);
  const chromeRef = nodeRef(nodes.chrome);
  const configRef = { current: options.config };
  const onFallbackRef = { current: options.onFallbackNeeded };
  const configEffect = effectSlot();
  const fallbackEffect = effectSlot();
  const sceneKeyEffect = effectSlot();
  const streamEffect = effectSlot();
  const webglEffect = effectSlot();

  const syncConfig = (config: ResolvedGlassConfig, bridge: HicGlassBridge): EffectCleanup => {
    configRef.current = config;
    bridge.requestDraw();
  };

  const syncFallback = (onFallbackNeeded: () => void): EffectCleanup => {
    onFallbackRef.current = onFallbackNeeded;
  };

  const paintScene = (bridge: HicGlassBridge): EffectCleanup => {
    bridge.requestPaint();
  };

  // Throttle animated canvas backdrops to ~30 Hz so texture uploads don't starve spring redraws.
  const streamScene = (continuousScene: boolean, bridge: HicGlassBridge): EffectCleanup => {
    if (!continuousScene) return;
    const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reducedMq.matches) return;
    let raf = 0;
    let lastPaint = 0;
    const loop = (now: number) => {
      if (!document.hidden && !reducedMq.matches && now - lastPaint >= 32) {
        lastPaint = now;
        bridge.requestPaint();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  };

  const startWebGL = (bridge: HicGlassBridge): EffectCleanup => {
    const rawCanvas = canvasRef.current;
    const sceneEl = sceneRef.current;
    const chromeEl = chromeRef.current;
    if (!rawCanvas || !sceneEl || !chromeEl) return;

    const canvas = rawCanvas as HicCanvasElement;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      powerPreference: "high-performance",
    }) as HicWebGL2Context | null;

    if (
      !gl ||
      typeof gl.texElementSubImage2D !== "function" ||
      typeof canvas.requestPaint !== "function" ||
      typeof canvas.updateElementGeometry !== "function" ||
      typeof canvas.getElementImageDefaultSize !== "function"
    ) {
      onFallbackRef.current();
      return;
    }

    let barProg: WebGLProgramHandle;
    let loupeProg: WebGLProgramHandle;
    try {
      barProg = createProgram(gl, VERT_FULL, FRAG_HIC_BAR);
      loupeProg = createProgram(gl, VERT_FULL, FRAG_HIC_LOUPE);
    } catch {
      onFallbackRef.current();
      return;
    }

    // The legibility meter is optional: without it the tab bar reads canvases back as before.
    let meterProg: WebGLProgramHandle | null = null;
    try {
      meterProg = createProgram(gl, VERT_FULL, FRAG_HIC_METER);
    } catch {
      meterProg = null;
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const measureCanvas = () => {
      const rect = rawCanvas.getBoundingClientRect();
      const nextDpr = Math.min(3, window.devicePixelRatio || 1);
      const nextVw = Math.max(1, Math.round(rect.width || window.innerWidth));
      const nextVh = Math.max(1, Math.round(rect.height || window.innerHeight));
      const nextPw = Math.max(1, Math.round(nextVw * nextDpr));
      const nextPh = Math.max(1, Math.round(nextVh * nextDpr));
      return { nextDpr, nextVw, nextVh, nextPw, nextPh };
    };

    const initial = measureCanvas();
    let dpr = initial.nextDpr;
    let vw = initial.nextVw;
    let vh = initial.nextVh;
    let pw = initial.nextPw;
    let ph = initial.nextPh;
    canvas.width = pw;
    canvas.height = ph;

    const texOpts = {
      internal: gl.RGBA8,
      format: gl.RGBA,
      type: gl.UNSIGNED_BYTE,
      filter: gl.LINEAR,
    };

    let sceneTex = createTexture(gl, pw, ph, texOpts);
    let sceneTexW = pw;
    let sceneTexH = ph;

    let chromeTex = createTexture(gl, pw, ph, texOpts);
    let chromeTexW = pw;
    let chromeTexH = ph;

    let barFboTex = createTexture(gl, pw, ph, texOpts);
    const barFbo = gl.createFramebuffer();
    const probeFbo = gl.createFramebuffer();
    if (!barFbo || !probeFbo) {
      onFallbackRef.current();
      return;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, barFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, barFboTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    let frostCache: FrostCache | null = null;
    if (vao) {
      try {
        frostCache = new FrostCache(gl, vao, sceneTex);
      } catch {
        frostCache = null;
      }
    }
    let sceneUploadEpoch = 0;

    // Cache exact dualRimTerms solveDisplayGain calibration per config/DPR (0 per-frame cost).
    let rimGainKey = "";
    let barRimGains: readonly [number, number] = [2.25, 1.45];
    let loupeRimGains: readonly [number, number] = [2.25, 1.45];
    const resolveRimGains = (c: ResolvedGlassConfig) => {
      const pixel = 1 / Math.max(1, dpr);
      const key = `${c.profile}|${c.bezel}|${c.thickness}|${c.loupeBezel}|${c.loupeThickness}|${c.ior}|${c.lightAngleDeg}|${c.lightLift}|${c.lightExponent}|${c.backBounce}|${c.highlightColor.a}|${c.shadeColor.a}|${pixel.toFixed(4)}`;
      if (key === rimGainKey) return;
      rimGainKey = key;
      const spec = {
        angleDeg: c.lightAngleDeg,
        lift: c.lightLift,
        exponent: c.lightExponent,
        backBounce: c.backBounce,
        highlight: c.highlightColor,
        shade: c.shadeColor,
      };
      const barTerms = dualRimTerms(
        {
          bezel: c.bezel,
          thickness: c.thickness,
          ior: c.ior,
          profile: c.profile,
          minJacobian: c.minJacobian,
        },
        spec,
        pixel,
      );
      barRimGains = [barTerms.highlightGain, barTerms.shadeGain];
      if (c.loupeBezel === c.bezel && c.loupeThickness === c.thickness) {
        loupeRimGains = barRimGains;
      } else {
        const loupeTerms = dualRimTerms(
          {
            bezel: c.loupeBezel,
            thickness: c.loupeThickness,
            ior: c.ior,
            profile: c.profile,
            minJacobian: c.minJacobian,
          },
          spec,
          pixel,
        );
        loupeRimGains = [loupeTerms.highlightGain, loupeTerms.shadeGain];
      }
    };

    const surfRect = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfMeta = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfPill = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfState = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfKnob = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfKnobH = new Float32Array(MAX_HIC_SURFACES * 4);
    const surfTouch = new Float32Array(MAX_HIC_SURFACES * 4);

    const loupeGeom = new Float32Array(MAX_HIC_LOUPES * 4);
    const loupeAnim = new Float32Array(MAX_HIC_LOUPES * 4);
    const loupeOptics = new Float32Array(MAX_HIC_LOUPES * 4);
    const loupeExtra = new Float32Array(MAX_HIC_LOUPES * 4);
    const loupeTouchR = new Float32Array(MAX_HIC_LOUPES);

    let uploadedOnce = false;
    let verifiedLiveTexture = false;
    let blankUploadRetries = 0;
    let drawRaf = 0;
    let retryRaf = 0;
    let fallbackTriggered = false;

    interface ProbeReadback {
      readonly sync: WebGLSync;
      readonly sceneBuf: WebGLBuffer;
      readonly chromeBuf: WebGLBuffer | null;
      readonly chromeBytes: number;
    }
    let probeInFlight: ProbeReadback | null = null;
    let probeRaf = 0;
    const probeScenePx = new Uint8Array(9 * 4);
    let probeChromePx: Uint8Array | null = null;

    // Legibility meter: copy the scene texels under the requested points into one row, read the
    // row into a pixel-pack buffer, fence it, and collect it on a later frame once the fence has
    // signalled. The main thread never waits on the GPU, where reading a canvas under the tab bar
    // back cost 12-14 ms per sample.
    interface MeterRequest {
      points: readonly HicPoint[];
      done: (colors: HicMeterColors | null) => void;
    }
    interface MeterReadback {
      buf: WebGLBuffer;
      sync: WebGLSync;
      batch: { req: MeterRequest; at: number }[];
    }
    const meterTex = createTexture(gl, HIC_METER_WIDTH, 1, { ...texOpts, filter: gl.NEAREST });
    const meterFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, meterFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, meterTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const meterTexels = new Int32Array(HIC_METER_WIDTH * 2);
    const meterPx = new Uint8Array(HIC_METER_WIDTH * 4);
    const meterFree: WebGLBuffer[] = [];
    const meterQueue: MeterRequest[] = [];
    const meterInFlight: MeterReadback[] = [];
    let meterRaf = 0;

    /** Answers every waiting request with null, so the tab bar falls back to its own reads. */
    const abandonMeter = () => {
      const waiting = [...meterQueue, ...meterInFlight.flatMap((r) => r.batch.map((b) => b.req))];
      for (const r of meterInFlight) {
        gl.deleteSync(r.sync);
        meterFree.push(r.buf);
      }
      meterQueue.length = 0;
      meterInFlight.length = 0;
      for (const req of waiting) req.done(null);
    };

    const disposeProbe = () => {
      if (probeRaf) {
        cancelAnimationFrame(probeRaf);
        probeRaf = 0;
      }
      if (!probeInFlight) return;
      gl.deleteSync(probeInFlight.sync);
      gl.deleteBuffer(probeInFlight.sceneBuf);
      if (probeInFlight.chromeBuf) gl.deleteBuffer(probeInFlight.chromeBuf);
      probeInFlight = null;
    };

    const triggerFallback = () => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      disposeProbe();
      abandonMeter();
      onFallbackRef.current();
    };

    const failProbeAttempt = () => {
      blankUploadRetries += 1;
      if (blankUploadRetries >= 3) {
        triggerFallback();
        return;
      }
      cancelAnimationFrame(retryRaf);
      retryRaf = requestAnimationFrame(() => requestPaint());
    };

    /** One-time async PBO + fenceSync guard: detects blank texElementSubImage2D uploads without stalling the main thread. */
    const startTextureProbe = (): boolean => {
      if (probeInFlight) return true;
      if (sceneTexW < 4 || sceneTexH < 4 || chromeTexW < 4 || chromeTexH < 4) return false;

      gl.bindFramebuffer(gl.FRAMEBUFFER, probeFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return false;
      }

      const sceneBuf = gl.createBuffer();
      if (!sceneBuf) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return false;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sceneBuf);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, 9 * 4, gl.STREAM_READ);
      const fracs = [0.15, 0.5, 0.85];
      let sampleIdx = 0;
      for (const fy of fracs) {
        const y = Math.min(sceneTexH - 1, Math.max(0, Math.floor(sceneTexH * fy)));
        for (const fx of fracs) {
          const x = Math.min(sceneTexW - 1, Math.max(0, Math.floor(sceneTexW * fx)));
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, sampleIdx * 4);
          sampleIdx += 1;
        }
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

      let chromeBuf: WebGLBuffer | null = null;
      let chromeBytes = 0;
      const hasVisibleChrome =
        (chromeEl.innerText ?? "").trim().length > 0 || Boolean(chromeEl.querySelector("svg"));
      if (hasVisibleChrome) {
        const surfaces = bridge.getSurfaces();
        const canvasRect = rawCanvas.getBoundingClientRect();
        const targets =
          surfaces.length > 0
            ? surfaces.map((s) => ({
                cx:
                  canvasRect.width > 0
                    ? Math.min(0.95, Math.max(0.05, (s.cx - canvasRect.left) / canvasRect.width))
                    : 0.5,
                cy:
                  canvasRect.height > 0
                    ? Math.min(0.95, Math.max(0.05, 1 - (s.cy - canvasRect.top) / canvasRect.height))
                    : 0.5,
              }))
            : [{ cx: 0.5, cy: 0.5 }];

        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, chromeTex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.deleteBuffer(sceneBuf);
          return false;
        }
        const patchW = Math.min(chromeTexW, 64);
        const patchH = Math.min(chromeTexH, 32);
        const patchBytes = patchW * patchH * 4;
        chromeBytes = targets.length * patchBytes;
        chromeBuf = gl.createBuffer();
        if (!chromeBuf) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.deleteBuffer(sceneBuf);
          return false;
        }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, chromeBuf);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, chromeBytes, gl.STREAM_READ);
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          const px0 = Math.min(
            chromeTexW - patchW,
            Math.max(0, Math.floor(chromeTexW * t.cx - patchW / 2)),
          );
          const py0 = Math.min(
            chromeTexH - patchH,
            Math.max(0, Math.floor(chromeTexH * t.cy - patchH / 2)),
          );
          gl.readPixels(px0, py0, patchW, patchH, gl.RGBA, gl.UNSIGNED_BYTE, i * patchBytes);
        }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (!sync) {
        gl.deleteBuffer(sceneBuf);
        if (chromeBuf) gl.deleteBuffer(chromeBuf);
        return false;
      }

      probeInFlight = { sync, sceneBuf, chromeBuf, chromeBytes };
      probeRaf = requestAnimationFrame(pollTextureProbe);
      return true;
    };

    const pollTextureProbe = () => {
      probeRaf = 0;
      if (gl.isContextLost() || fallbackTriggered || !probeInFlight) {
        disposeProbe();
        return;
      }
      const p = probeInFlight;
      if (gl.getSyncParameter(p.sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
        probeRaf = requestAnimationFrame(pollTextureProbe);
        return;
      }
      probeInFlight = null;
      gl.deleteSync(p.sync);

      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.sceneBuf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, probeScenePx);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(p.sceneBuf);

      let maxAlpha = 0;
      let maxRgb = 0;
      for (let i = 0; i < probeScenePx.length; i += 4) {
        if (probeScenePx[i + 3] > maxAlpha) maxAlpha = probeScenePx[i + 3];
        const rgb = Math.max(probeScenePx[i], probeScenePx[i + 1], probeScenePx[i + 2]);
        if (rgb > maxRgb) maxRgb = rgb;
      }
      const scenePopulated = maxAlpha > 0 && maxRgb > 0;

      let chromePopulated = true;
      if (p.chromeBuf) {
        if (!probeChromePx || probeChromePx.byteLength < p.chromeBytes) {
          probeChromePx = new Uint8Array(p.chromeBytes);
        }
        const view = probeChromePx.subarray(0, p.chromeBytes);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.chromeBuf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, view);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteBuffer(p.chromeBuf);
        chromePopulated = false;
        for (let i = 3; i < p.chromeBytes; i += 4) {
          if (view[i] > 4) {
            chromePopulated = true;
            break;
          }
        }
      }

      if (!scenePopulated || !chromePopulated) {
        failProbeAttempt();
        return;
      }

      verifiedLiveTexture = true;
      uploadedOnce = true;
      probeChromePx = null;
      if (drawRaf) {
        cancelAnimationFrame(drawRaf);
        drawRaf = 0;
      }
      drawWebGL();
    };

    const profileIndex = (p: ResolvedGlassConfig["profile"]) =>
      p === "circle" ? 0 : p === "c2squircle" ? 1 : 2;
    const pillModeIndex = (m: ResolvedGlassConfig["activePill"]) =>
      m === "refracting-loupe" ? 0 : m === "tint" ? 1 : 2;

    const drawWebGL = () => {
      if (!uploadedOnce || gl.isContextLost()) return;
      const telemetry = getGlassTelemetry();
      const drawT0 = telemetry.enabled ? performance.now() : 0;
      const c = configRef.current;
      const leg = bridge.legibility;
      const surfaces = bridge.getSurfaces();
      const loupes = bridge.getLoupes();
      const canvasRect = rawCanvas.getBoundingClientRect();
      const ox = canvasRect.left;
      const oy = canvasRect.top;

      const bodyRgb: readonly [number, number, number] = leg.adaptiveA11y
        ? leg.fgDark
          ? [250, 251, 254]
          : [12, 16, 26]
        : [c.tintColor.r, c.tintColor.g, c.tintColor.b];

      const ringRgb: readonly [number, number, number] = c.edgeRingLight
        ? [1, 1, 1]
        : [15 / 255, 18 / 255, 26 / 255];

      const angleRad = (c.lightAngleDeg * Math.PI) / 180;
      const profileId = profileIndex(c.profile);

      const sCount = Math.min(MAX_HIC_SURFACES, surfaces.length);
      for (let i = 0; i < sCount; i++) {
        const s = surfaces[i];
        const o = i * 4;
        surfRect[o] = s.cx - ox;
        surfRect[o + 1] = s.cy - oy;
        surfRect[o + 2] = s.w;
        surfRect[o + 3] = s.h;

        surfMeta[o] = surfaceKindCode(s.kind);
        surfMeta[o + 1] = s.radius;
        surfMeta[o + 2] = s.morphGroup ?? 0;
        surfMeta[o + 3] = s.mergeK ?? 0;

        surfPill[o] = (s.pillCx ?? 0) - ox;
        surfPill[o + 1] = (s.pillCy ?? 0) - oy;
        surfPill[o + 2] = s.pillW ?? 0;
        surfPill[o + 3] = s.pillH ?? 0;

        surfState[o] = s.pillAlpha ?? 0;
        surfState[o + 1] = s.fill ?? 0;
        surfState[o + 2] = s.applyScrim ? 1 : 0;
        surfState[o + 3] = s.knobAlpha ?? 0;

        surfKnob[o] = (s.knobCx ?? s.cx) - ox;
        surfKnob[o + 1] = s.knobScaleX ?? 1;
        surfKnob[o + 2] = s.knobScaleY ?? 1;
        surfKnob[o + 3] = s.knobW ?? 32;

        surfKnobH[o] = s.knobH ?? 20;
        surfKnobH[o + 1] = 0;
        surfKnobH[o + 2] = 0;
        surfKnobH[o + 3] = 0;

        surfTouch[o] = (s.touchX ?? s.cx) - ox;
        surfTouch[o + 1] = (s.touchY ?? s.cy) - oy;
        surfTouch[o + 2] = s.touchGlow ?? 0;
        surfTouch[o + 3] = s.touchRadius ?? 56;
      }

      resolveRimGains(c);

      // Separable Gaussian FrostCache on sceneTex (0.00 ms on cache hit; eliminates 13-tap Poisson stippling).
      let frostTex: WebGLTexture | null = null;
      if (c.blur > 0.08 && frostCache) {
        frostCache.beginFrame();
        // Unbind TEXTURE2 before FrostCache renders so previous frame's frost target never forms a feedback loop.
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, null);
        const fr = frostCache.ensure(
          "hic-scene",
          sceneTex,
          sceneTexW,
          sceneTexH,
          vw,
          vh,
          c.blur,
          String(sceneUploadEpoch),
        );
        if (fr) frostTex = fr.texture;
      }

      // Pass 1: scene and glass nodes into the framebuffer
      gl.bindFramebuffer(gl.FRAMEBUFFER, barFbo);
      gl.viewport(0, 0, pw, ph);
      gl.bindVertexArray(vao);
      gl.useProgram(barProg.p);

      gl.uniform2f(barProg.u("uViewportCss"), vw, vh);
      gl.uniform2f(barProg.u("uBufferPx"), pw, ph);
      gl.uniform1f(barProg.u("uDpr"), dpr);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.uniform1i(barProg.u("uSceneTex"), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, chromeTex);
      gl.uniform1i(barProg.u("uChromeTex"), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, frostTex ?? sceneTex);
      gl.uniform1i(barProg.u("uFrostTex"), 2);
      gl.uniform1i(barProg.u("uHasFrost"), frostTex ? 1 : 0);

      gl.uniform1i(barProg.u("uSurfaceCount"), sCount);
      gl.uniform4fv(barProg.u("uSurfRect"), surfRect);
      gl.uniform4fv(barProg.u("uSurfMeta"), surfMeta);
      gl.uniform4fv(barProg.u("uSurfPill"), surfPill);
      gl.uniform4fv(barProg.u("uSurfState"), surfState);
      gl.uniform4fv(barProg.u("uSurfKnob"), surfKnob);
      gl.uniform4fv(barProg.u("uSurfKnobH"), surfKnobH);
      gl.uniform4fv(barProg.u("uSurfTouch"), surfTouch);

      gl.uniform1i(barProg.u("uActivePillMode"), pillModeIndex(c.activePill));
      gl.uniform1i(barProg.u("uProfile"), profileId);
      gl.uniform4f(barProg.u("uBarOptics"), c.bezel, c.thickness, c.ior, c.minJacobian);
      gl.uniform4f(barProg.u("uBarFx"), c.strength, c.dispersion, c.blur, c.saturate);
      gl.uniform4f(barProg.u("uBarTone"), c.brightness, c.contrast, c.tintAlpha, c.rimAlphaMin);
      gl.uniform3f(barProg.u("uBodyColor"), bodyRgb[0] / 255, bodyRgb[1] / 255, bodyRgb[2] / 255);
      gl.uniform4f(
        barProg.u("uScrim"),
        leg.scrimRgb[0] / 255,
        leg.scrimRgb[1] / 255,
        leg.scrimRgb[2] / 255,
        leg.adaptiveA11y ? leg.scrimAlpha : 0,
      );
      gl.uniform4f(barProg.u("uLightGeom"), angleRad, c.lightLift, c.lightExponent, c.backBounce);
      gl.uniform2f(barProg.u("uRimGains"), barRimGains[0], barRimGains[1]);
      gl.uniform4f(
        barProg.u("uHiColor"),
        c.highlightColor.r / 255,
        c.highlightColor.g / 255,
        c.highlightColor.b / 255,
        c.highlightColor.a,
      );
      gl.uniform4f(
        barProg.u("uShadeColor"),
        c.shadeColor.r / 255,
        c.shadeColor.g / 255,
        c.shadeColor.b / 255,
        c.shadeColor.a,
      );
      gl.uniform4f(barProg.u("uRing"), ringRgb[0], ringRgb[1], ringRgb[2], c.edgeRingAlpha);
      gl.uniform1f(barProg.u("uShadowAlpha"), c.shadowAlpha);
      gl.uniform1i(barProg.u("uFgDark"), leg.fgDark ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 2: loupes to the screen
      const defaultRingAlpha =
        c.edgeRingAlpha > 0.005 ? Math.min(0.2, c.edgeRingAlpha + 0.04) : c.edgeRingAlpha;
      const defaultTintAlpha = Math.min(0.04, c.tintAlpha * 0.25);
      const lCount = Math.min(MAX_HIC_LOUPES, loupes.length);
      for (let i = 0; i < lCount; i++) {
        const l = loupes[i];
        const o = i * 4;
        loupeGeom[o] = l.cx - ox;
        loupeGeom[o + 1] = l.cy - oy;
        loupeGeom[o + 2] = l.nativeW;
        loupeGeom[o + 3] = l.nativeH;

        loupeAnim[o] = l.scaleX;
        loupeAnim[o + 1] = l.scaleY;
        loupeAnim[o + 2] = l.alpha;
        loupeAnim[o + 3] = l.pressGain;

        loupeOptics[o] = l.bezel && l.bezel > 0 ? l.bezel : c.loupeBezel;
        loupeOptics[o + 1] = l.thickness && l.thickness > 0 ? l.thickness : c.loupeThickness;
        loupeOptics[o + 2] = l.dispersionScale ?? 1.0;
        loupeOptics[o + 3] = l.tintAlpha ?? defaultTintAlpha;

        loupeExtra[o] = l.ringAlpha ?? defaultRingAlpha;
        loupeExtra[o + 1] = (l.touchX ?? l.cx) - ox;
        loupeExtra[o + 2] = (l.touchY ?? l.cy) - oy;
        loupeExtra[o + 3] = l.touchGlow ?? 0;

        loupeTouchR[i] = l.touchRadius ?? 48;
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, pw, ph);
      gl.useProgram(loupeProg.p);

      gl.uniform2f(loupeProg.u("uViewportCss"), vw, vh);
      gl.uniform2f(loupeProg.u("uBufferPx"), pw, ph);
      gl.uniform1f(loupeProg.u("uDpr"), dpr);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, barFboTex);
      gl.uniform1i(loupeProg.u("uBarFbo"), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, frostTex ?? sceneTex);
      gl.uniform1i(loupeProg.u("uEnvTex"), 1);

      gl.uniform1i(loupeProg.u("uLoupeCount"), lCount);
      gl.uniform4fv(loupeProg.u("uLoupeGeom"), loupeGeom);
      gl.uniform4fv(loupeProg.u("uLoupeAnim"), loupeAnim);
      gl.uniform4fv(loupeProg.u("uLoupeOptics"), loupeOptics);
      gl.uniform4fv(loupeProg.u("uLoupeExtra"), loupeExtra);
      gl.uniform1fv(loupeProg.u("uLoupeTouchR"), loupeTouchR);

      gl.uniform4f(
        loupeProg.u("uGlobalLoupe"),
        c.ior,
        c.minJacobian,
        c.loupeStrength,
        c.loupeDispersion,
      );
      gl.uniform1i(loupeProg.u("uProfile"), profileId);
      gl.uniform3f(loupeProg.u("uBodyColor"), bodyRgb[0] / 255, bodyRgb[1] / 255, bodyRgb[2] / 255);
      gl.uniform4f(loupeProg.u("uLightGeom"), angleRad, c.lightLift, c.lightExponent, c.backBounce);
      gl.uniform2f(loupeProg.u("uRimGains"), loupeRimGains[0], loupeRimGains[1]);
      gl.uniform4f(
        loupeProg.u("uHiColor"),
        c.highlightColor.r / 255,
        c.highlightColor.g / 255,
        c.highlightColor.b / 255,
        c.highlightColor.a,
      );
      gl.uniform4f(
        loupeProg.u("uShadeColor"),
        c.shadeColor.r / 255,
        c.shadeColor.g / 255,
        c.shadeColor.b / 255,
        c.shadeColor.a,
      );
      gl.uniform3f(loupeProg.u("uRingColor"), ringRgb[0], ringRgb[1], ringRgb[2]);
      gl.uniform1i(loupeProg.u("uFgDark"), leg.fgDark ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (telemetry.enabled) {
        telemetry.tick(GLASS_TELEMETRY_COUNTER.tier0Frame);
        telemetry.tick(GLASS_TELEMETRY_COUNTER.tier0Draw, performance.now() - drawT0);
      }
    };

    const scheduleDraw = () => {
      if (drawRaf) return;
      drawRaf = requestAnimationFrame(() => {
        drawRaf = 0;
        drawWebGL();
      });
    };

    const requestPaint = () => {
      try {
        canvas.requestPaint();
      } catch {
        // ignore if detached
      }
    };

    /** Draws the queued points into the meter row and starts its readback. */
    const flushMeter = () => {
      if (!meterProg || !meterFbo || !uploadedOnce || meterQueue.length === 0) return;
      if (meterInFlight.length >= METER_BUFFERS) return;
      const canvasRect = rawCanvas.getBoundingClientRect();
      const batch: MeterReadback["batch"] = [];
      let n = 0;
      while (meterQueue.length > 0 && n + meterQueue[0].points.length <= HIC_METER_WIDTH) {
        const req = meterQueue.shift() as MeterRequest;
        batch.push({ req, at: n });
        for (const [x, y] of req.points) {
          const [tx, ty] = sceneTexelAt(
            x - canvasRect.left,
            y - canvasRect.top,
            vw,
            vh,
            sceneTexW,
            sceneTexH,
          );
          meterTexels[n * 2] = tx;
          meterTexels[n * 2 + 1] = ty;
          n += 1;
        }
      }
      let buf = meterFree.pop() ?? null;
      if (!buf) {
        buf = gl.createBuffer();
        if (buf) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, HIC_METER_WIDTH * 4, gl.STREAM_READ);
        }
      }
      if (!buf) {
        for (const b of batch) b.req.done(null);
        return;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, meterFbo);
      gl.viewport(0, 0, HIC_METER_WIDTH, 1);
      gl.useProgram(meterProg.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.uniform1i(meterProg.u("uSceneTex"), 0);
      gl.uniform2iv(meterProg.u("uTexel"), meterTexels);
      gl.uniform1i(meterProg.u("uCount"), n);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.readPixels(0, 0, HIC_METER_WIDTH, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (!sync) {
        meterFree.push(buf);
        for (const b of batch) b.req.done(null);
        return;
      }
      meterInFlight.push({ buf, sync, batch });
    };

    /** Hands back every readback whose fence has signalled, oldest first, without waiting. */
    const collectMeter = () => {
      while (meterInFlight.length > 0) {
        const r = meterInFlight[0];
        if (gl.getSyncParameter(r.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
        meterInFlight.shift();
        gl.deleteSync(r.sync);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, r.buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, meterPx);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        meterFree.push(r.buf);
        for (const { req, at } of r.batch) {
          req.done(
            req.points.map((_, k) => {
              const o = (at + k) * 4;
              return meterPx[o + 3] > 20
                ? ([meterPx[o], meterPx[o + 1], meterPx[o + 2]] as SRGB)
                : null;
            }),
          );
        }
      }
    };

    const meterTick = () => {
      meterRaf = 0;
      if (gl.isContextLost() || fallbackTriggered) {
        abandonMeter();
        return;
      }
      collectMeter();
      flushMeter();
      if (meterQueue.length > 0 || meterInFlight.length > 0) {
        meterRaf = requestAnimationFrame(meterTick);
      }
    };

    const meter: HicMeter = (points, done) => {
      if (!meterProg || gl.isContextLost() || fallbackTriggered || points.length > HIC_METER_WIDTH) {
        done(null);
        return;
      }
      meterQueue.push({ points, done });
      // The scene texture is current: start the readback now, collect it next frame.
      flushMeter();
      if (!meterRaf) meterRaf = requestAnimationFrame(meterTick);
    };

    const unbind = bridge.bind(scheduleDraw, requestPaint, meter);

    const resize = () => {
      const m = measureCanvas();
      if (m.nextPw === pw && m.nextPh === ph && m.nextDpr === dpr) return;

      dpr = m.nextDpr;
      vw = m.nextVw;
      vh = m.nextVh;
      pw = m.nextPw;
      ph = m.nextPh;
      canvas.width = pw;
      canvas.height = ph;

      gl.deleteTexture(barFboTex);
      barFboTex = createTexture(gl, pw, ph, texOpts);
      gl.bindFramebuffer(gl.FRAMEBUFFER, barFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, barFboTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      requestPaint();
    };

    canvas.onpaint = (ev) => {
      if (gl.isContextLost() || fallbackTriggered) return;
      const changed = ev.changedElements;
      const dirtyAll = !uploadedOnce || !changed || changed.length === 0;
      const sceneDirty = dirtyAll || changed.includes(sceneEl);
      const chromeDirty = dirtyAll || changed.includes(chromeEl);

      try {
        canvas.updateElementGeometry(sceneEl, new DOMMatrix());
        canvas.updateElementGeometry(chromeEl, new DOMMatrix());
      } catch {
        // ignore transient layout state
      }

      let uploadThrew = false;
      let sceneUploaded = !sceneDirty;
      let chromeUploaded = !chromeDirty;

      // getElementImageDefaultSize may only be called inside canvas.onpaint.
      if (sceneDirty) {
        try {
          const sz = canvas.getElementImageDefaultSize(sceneEl);
          if (sz.width > 0 && sz.height > 0) {
            if (sz.width !== sceneTexW || sz.height !== sceneTexH) {
              gl.deleteTexture(sceneTex);
              sceneTex = createTexture(gl, sz.width, sz.height, texOpts);
              sceneTexW = sz.width;
              sceneTexH = sz.height;
            }
            gl.bindTexture(gl.TEXTURE_2D, sceneTex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
            gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, sceneEl);
            sceneUploaded = true;
            sceneUploadEpoch += 1;
          }
        } catch {
          uploadThrew = true;
        }
      }

      if (chromeDirty) {
        try {
          const sz = canvas.getElementImageDefaultSize(chromeEl);
          if (sz.width > 0 && sz.height > 0) {
            if (sz.width !== chromeTexW || sz.height !== chromeTexH) {
              gl.deleteTexture(chromeTex);
              chromeTex = createTexture(gl, sz.width, sz.height, texOpts);
              chromeTexW = sz.width;
              chromeTexH = sz.height;
            }
            gl.bindTexture(gl.TEXTURE_2D, chromeTex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
            gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, chromeEl);
            chromeUploaded = true;
          }
        } catch {
          uploadThrew = true;
        }
      }

      if (!verifiedLiveTexture) {
        if (uploadThrew || !sceneUploaded || !chromeUploaded) {
          disposeProbe();
          failProbeAttempt();
          return;
        }
        if (!startTextureProbe()) {
          failProbeAttempt();
        }
        return;
      }

      uploadedOnce = true;
      // Coalesce any pending rAF draw so onpaint never double-draws out of phase with rAF.
      if (drawRaf) {
        cancelAnimationFrame(drawRaf);
        drawRaf = 0;
      }
      drawWebGL();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(rawCanvas);
    window.addEventListener("resize", resize);
    const watchdog = window.setTimeout(() => {
      if (!verifiedLiveTexture) triggerFallback();
    }, 800);
    requestPaint();

    return () => {
      unbind();
      cancelAnimationFrame(drawRaf);
      cancelAnimationFrame(retryRaf);
      cancelAnimationFrame(meterRaf);
      disposeProbe();
      abandonMeter();
      for (const buf of meterFree) gl.deleteBuffer(buf);
      gl.deleteFramebuffer(meterFbo);
      gl.deleteTexture(meterTex);
      if (meterProg) gl.deleteProgram(meterProg.p);
      window.clearTimeout(watchdog);
      ro.disconnect();
      window.removeEventListener("resize", resize);
      canvas.onpaint = null;
      frostCache?.dispose();
      gl.deleteTexture(sceneTex);
      gl.deleteTexture(chromeTex);
      gl.deleteTexture(barFboTex);
      gl.deleteFramebuffer(barFbo);
      gl.deleteFramebuffer(probeFbo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(barProg.p);
      gl.deleteProgram(loupeProg.p);
    };
  };

  const commit = () => {
    const { config, bridge, sceneKey, onFallbackNeeded } = input;
    const continuousScene = input.continuousScene ?? false;
    commitEffects([
      [configEffect, [config, bridge], () => syncConfig(config, bridge)],
      [fallbackEffect, [onFallbackNeeded], () => syncFallback(onFallbackNeeded)],
      [sceneKeyEffect, [sceneKey, bridge], () => paintScene(bridge)],
      [streamEffect, [continuousScene, bridge], () => streamScene(continuousScene, bridge)],
      [webglEffect, [bridge], () => startWebGL(bridge)],
    ]);
  };
  commit();

  return {
    get el() {
      return readNode(nodes.canvas);
    },
    update(next) {
      if (destroyed) return;
      const merged = { ...input, ...next };
      input = {
        ...merged,
        config: merged.config ?? input.config,
        bridge: merged.bridge ?? input.bridge,
        onFallbackNeeded: merged.onFallbackNeeded ?? input.onFallbackNeeded,
      };
      commit();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      teardownEffects([configEffect, fallbackEffect, sceneKeyEffect, streamEffect, webglEffect]);
    },
    getDiagnostics() {
      return { bound: webglEffect.cleanup !== undefined };
    },
  };
}

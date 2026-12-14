/**
 * Tier 2 GPU scene capture: the DOM under a stage's `.lgw-scene`, turned into a retained
 * display list (boxes + atlas bitmaps) that the GPU repaints behind every mirror.
 *
 * What is drawn matches `scenePainter.ts` (the Canvas 2D path this replaces for stage scenes),
 * reusing its helpers for background layers, inline SVG, media and text, so Tier 2 shows the
 * same content it did, plus what the stacking model fixes:
 * - Paint order honours stacking contexts (negative / positive z-index, positioned content,
 *   top layer), see `core/paintOrder.ts`; scenePainter paints in DOM order.
 * - Opacity multiplies down the tree; outer box-shadows are drawn (analytically, on the GPU).
 * - Per-corner radii and per-side border widths (one color: the first visible side's).
 *
 * Geometry is stored "normalised": in viewport coordinates as they were when each scroller was
 * first seen. A rect read now is shifted by how far its scroller chain has moved since, so a
 * recapture after scrolling finds the same rects (and sends nothing), and every frame only uploads
 * per-scroller offsets: no DOM walk while the page scrolls.
 *
 * A capture is a full walk, run only when something may have changed (DOM mutation, resize,
 * pointer, image or font load, visibility), when a sticky element's scroller moved, or when
 * scrolling nears the edge of the captured window (the viewport plus one viewport on each side).
 * Bitmaps are content-keyed, so a recapture re-rasterises only text, gradients or images whose
 * content changed.
 *
 * A stage's first capture rasterises every bitmap at once (129-215 ms in Firefox). Called with
 * `defer`, a capture only walks: new bitmaps are queued (text measured now, drawn later) and
 * `drain` draws and uploads them in slices after the walk; the stage shows the display list once
 * the queue is empty.
 *
 * Not supported here (the mirror falls back to scenePainter for the stage): `mix-blend-mode`
 * other than normal, and pixels the page cannot read (cross-origin media without CORS).
 */

import { parseCssBackgroundLayers, type Box } from "../core/backdrop.ts";
import { type ParsedCssColor, parseCssColor } from "../core/cssColor.ts";
import {
  type BitmapItem,
  type BoxItem,
  type Clip,
  type DisplayList,
  type Radii,
  type Rect,
  type Rgba,
  type SceneItem,
  type Scroller,
  SceneLedger,
} from "../core/displayList.ts";
import { assignOrders, type OrderElement, paintSequence } from "../core/paintOrder.ts";
import {
  backgroundChunks,
  bitmapScale,
  composeFloor,
  cornerRadii,
  parseBoxShadows,
  snapRectToDevice,
} from "../core/sceneCaptureMath.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";
import type { AtlasSource, GpuAtlas } from "./gpu/atlas.ts";
import { ATLAS_MAX_BITMAP } from "./gpu/atlasPlanner.ts";
import {
  drawnMediaBox,
  getInlineSvgImage,
  isMediaLive,
  drawTextRuns,
  isMirrorSource,
  measureTextNodes,
  type MirrorSource,
  mediaSize,
  paintBackgroundLayer,
} from "./scenePainter.ts";

type Draft = SceneItem extends infer T ? (T extends unknown ? Omit<T, "order"> & { order: number } : never) : never;

interface Frame {
  readonly scroller: number;
  readonly clip: number;
}

interface WalkIn {
  /** Frame for in-flow boxes. */
  readonly flow: Frame;
  /** Frame for `position: absolute` boxes: inside the nearest positioned ancestor. */
  readonly abs: Frame;
  /** Frame for `position: fixed` boxes: the viewport, or the nearest transformed ancestor. */
  readonly fixed: Frame;
  /** Product of every ancestor's opacity. */
  readonly opacity: number;
  /** The parent is a flex or grid container, so `z-index` applies without positioning. */
  readonly flexItem: boolean;
  /** Under a clipping ancestor outside the window: only `position: fixed` content can show. */
  readonly fixedOnly: boolean;
}

interface Rec extends OrderElement<Draft> {
  readonly kind: "element";
  readonly drafts: Draft[];
  readonly children: Rec[];
  readonly state: "drawn";
  readonly layered: boolean;
  readonly context: boolean;
  readonly z: number;
  readonly top: boolean;
}

interface ScrollerState {
  readonly id: number;
  /** null: the document (window) scroller. */
  readonly el: Element | null;
  parent: number;
  s0x: number;
  s0y: number;
}

interface Resource {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** Capture stamp that last used it; unused resources are released after a capture. */
  used: number;
  /** Rasterised while something it draws was still loading: redo on the next capture. */
  provisional: boolean;
}

/** Draws a bitmap into the cleared scratch canvas; returns whether something it draws is still loading. */
type Draw = (ctx: CanvasRenderingContext2D) => boolean;

/** A bitmap a deferred capture placed in the display list but hasn't drawn yet. */
interface Queued {
  readonly key: string;
  readonly resource: Resource;
  readonly draw: Draw | null;
  readonly source: AtlasSource | null;
}

interface LiveSource {
  readonly resource: Resource;
  readonly el: MirrorSource;
  readonly scaled: boolean;
}

export interface CaptureOutcome {
  /** False: this stage needs the Canvas 2D scene painter (see the header). */
  readonly supported: boolean;
  readonly reason: string;
  /** A playing video or a canvas is in the scene: its bitmap is refreshed every frame. */
  readonly live: boolean;
  /** A `position: sticky` element is in the scene: scrolling needs a recapture. */
  readonly sticky: boolean;
  /** Premultiplied floor (html, body, stage backgrounds). */
  readonly floor: Rgba;
  readonly items: number;
}

const DOCUMENT_SCROLLER = 1;
/** Large backgrounds are cut into chunks of this many CSS px (<= 1000 device px at 2x). */
const CHUNK_CSS = 500;
const MAX_CHUNKS = 56;
const PART_BOX = 0;
const PART_MEDIA = 1;
const PART_BORDER = 2;
const PART_TEXT = 3;
const PART_CHUNK = 8;
const PARTS = 64;
const SKIP_CLASSES = ["lgw-chrome", "lgw-backdrop-mirror", "lgw-scroll-edge", "lgw-svg-host"];
const HOLDS_FIXED_CONTAIN = /\b(?:paint|layout|strict|content)\b/;
const CLEAR: Rgba = [0, 0, 0, 0];

const px = (value: string) => Number.parseFloat(value) || 0;
const rgba = (c: ParsedCssColor | null): Rgba => (c ? [c.r / 255, c.g / 255, c.b / 255, c.alpha] : CLEAR);

function intersects(a: Box, b: Box): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function intersection(a: Box, b: Box): Box | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

function sameClip(a: Clip | undefined, b: Clip): boolean {
  return (
    !!a &&
    a.parent === b.parent &&
    a.scroller === b.scroller &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.radii.every((r, i) => r === b.radii[i])
  );
}

function holdsFixed(cs: CSSStyleDeclaration): boolean {
  return (
    (cs.transform !== "" && cs.transform !== "none") ||
    (cs.filter !== "" && cs.filter !== "none") ||
    (cs.perspective !== "" && cs.perspective !== "none") ||
    HOLDS_FIXED_CONTAIN.test(cs.contain ?? "")
  );
}

function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    // Older WebKit throws on selectors it does not know (`:modal`, `:popover-open`).
    return false;
  }
}

export class SceneCapture {
  private readonly scene: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly atlas: GpuAtlas;
  private readonly list: DisplayList;
  private readonly onAsyncLoad: () => void;
  private readonly ledger = new SceneLedger();

  private readonly nodeIds = new WeakMap<Node, number>();
  private nextNodeId = 1;
  private readonly imageIds = new WeakMap<object, number>();
  private readonly scrollerStates = new WeakMap<Element, ScrollerState>();
  private readonly documentScroller: ScrollerState = { id: DOCUMENT_SCROLLER, el: null, parent: 0, s0x: 0, s0y: 0 };
  private documentSeen = false;
  private nextScrollerId = 2;
  private scrollers: ScrollerState[] = [];
  private sentScrollers = "";
  private readonly sentClips = new Map<number, Clip>();
  private readonly resources = new Map<string, Resource>();
  private nextBitmapId = 1;
  private live: LiveSource[] = [];
  private queue: Queued[] = [];
  private defer = false;
  private readonly pendingLoads = new WeakSet<HTMLImageElement>();
  private needsReset = true;
  /** Bumped when a placed bitmap is redrawn in place (a load finished, a video frame). */
  contentVersion = 0;

  // Per-capture state.
  private stamp = 0;
  private scale = 1;
  private window: Box = { x: 0, y: 0, width: 0, height: 0 };
  private cumulative = new Map<number, readonly [number, number]>();
  private clips = new Map<number, Clip>();
  private unsupported = "";
  /** The element that made the last capture unsupported, while it still would. */
  private blocker: Element | null = null;
  private sticky = false;
  private scratch: HTMLCanvasElement | null = null;
  private scratchCtx: CanvasRenderingContext2D | null = null;
  private readonly range: Range | null = typeof document !== "undefined" ? document.createRange() : null;

  constructor(stage: HTMLElement, scene: HTMLElement, atlas: GpuAtlas, list: DisplayList, onAsyncLoad: () => void) {
    this.stage = stage;
    this.scene = scene;
    this.atlas = atlas;
    this.list = list;
    this.onAsyncLoad = onAsyncLoad;
  }

  /**
   * Walk the scene and bring the display list and atlas up to date. With `defer`, bitmaps that
   * need drawing are queued for `drain` instead (see the header).
   */
  capture(scale: number, defer = false): CaptureOutcome {
    const telemetry = getGlassTelemetry();
    const t0 = telemetry.enabled ? performance.now() : 0;
    this.stamp += 1;
    this.scale = scale;
    // What an earlier deferred capture left undrawn stays provisional: this walk redoes it.
    this.queue = [];
    if (this.blocker) {
      // A page that blends stays on the scene painter: don't walk it again on every event.
      const el = this.blocker;
      const blends = el.isConnected && this.scene.contains(el) && getComputedStyle(el).mixBlendMode !== "normal";
      if (blends) {
        this.needsReset = true;
        return { supported: false, reason: "mix-blend-mode", live: false, sticky: false, floor: [0, 0, 0, 0], items: 0 };
      }
      this.blocker = null;
    }
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    this.window = { x: -vw, y: -vh, width: vw * 3, height: vh * 3 };
    this.cumulative = new Map([[0, [0, 0]]]);
    this.clips = new Map();
    this.scrollers = [];
    this.unsupported = "";
    this.sticky = false;
    this.live = [];
    this.defer = defer;

    const rootScroller = this.rootScroller();
    const rootFrame: Frame = { scroller: rootScroller, clip: 0 };
    const root = this.walk(this.scene, {
      flow: rootFrame,
      abs: rootFrame,
      fixed: { scroller: 0, clip: 0 },
      opacity: 1,
      flexItem: false,
      fixedOnly: false,
    });

    const floor = composeFloor(
      [document.documentElement, document.body, this.stage].map((host) =>
        host ? parseCssColor(getComputedStyle(host).backgroundColor) : null,
      ),
    );

    this.defer = false;
    if (this.unsupported) {
      // Keep what the display list still references; the next supported capture starts over.
      this.needsReset = true;
      this.queue = [];
      if (telemetry.enabled) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Capture, performance.now() - t0);
      return { supported: false, reason: this.unsupported, live: false, sticky: false, floor, items: 0 };
    }

    if (this.needsReset) this.ledger.clear();
    const drafts = root ? paintSequence(root) : [];
    assignOrders(drafts, () => {});
    const items = drafts as SceneItem[];
    const { upsert, remove } = this.ledger.commit(items);

    const scrollers: Scroller[] = this.scrollers.map((s) => ({ id: s.id, parent: s.parent }));
    const scrollerSig = scrollers.map((s) => `${s.id}:${s.parent}`).join(",");
    const clips = [...this.clips.values()];
    // Clips that left the page stay in the display list's table until a reset; keep that bounded.
    if (this.sentClips.size > clips.length + 256) this.needsReset = true;
    const reset = this.needsReset;
    const changedClips = reset ? clips : clips.filter((clip) => !sameClip(this.sentClips.get(clip.id), clip));
    this.list.apply({
      reset,
      scrollers: reset || scrollerSig !== this.sentScrollers ? scrollers : [],
      clips: changedClips,
      upsert: reset ? items : upsert,
      remove: reset ? [] : remove,
    });
    if (reset) this.sentClips.clear();
    for (const clip of changedClips) this.sentClips.set(clip.id, clip);
    this.sentScrollers = scrollerSig;
    this.needsReset = false;

    this.releaseUnused();
    this.atlas.maybeCompact();
    if (telemetry.enabled) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Capture, performance.now() - t0);
    return {
      supported: true,
      reason: "",
      live: this.live.length > 0,
      sticky: this.sticky,
      floor,
      items: items.length,
    };
  }

  /** Flat [scrollerId, dx, dy, ...]: how far each scroller has scrolled since it was first seen. */
  scrollDeltas(): Float32Array {
    const out = new Float32Array(this.scrollers.length * 3);
    let o = 0;
    for (const s of this.scrollers) {
      const x = s.el ? s.el.scrollLeft : window.scrollX;
      const y = s.el ? s.el.scrollTop : window.scrollY;
      out[o] = s.id;
      out[o + 1] = x - s.s0x;
      out[o + 2] = y - s.s0y;
      o += 3;
    }
    return out;
  }

  /** Bitmaps a deferred capture has yet to draw. */
  get queued(): number {
    return this.queue.length;
  }

  /**
   * Draw and upload queued bitmaps for about `budgetMs` (at least one). Returns why the stage
   * needs the scene painter after all (atlas full, cross-origin pixels), or "".
   */
  drain(budgetMs: number): string {
    const telemetry = getGlassTelemetry();
    const t0 = performance.now();
    let unsupported = "";
    while (this.queue.length > 0) {
      const job = this.queue.shift() as Queued;
      let pending = false;
      const source = job.draw
        ? this.rasterize(job.resource.width, job.resource.height, (ctx) => {
            pending = (job.draw as Draw)(ctx);
          })
        : job.source;
      if (source && !this.place(job.key, job.resource.width, job.resource.height, source, job.resource)) {
        unsupported = this.unsupported;
        this.unsupported = "";
        this.queue = [];
        this.needsReset = true;
        break;
      }
      job.resource.provisional = pending || !source;
      if (performance.now() - t0 >= budgetMs) break;
    }
    if (telemetry.enabled) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2Capture, performance.now() - t0);
    return unsupported;
  }

  /** Upload this frame of every playing video and canvas in the scene. Returns whether any. */
  refreshLive(): boolean {
    let any = false;
    for (const source of this.live) {
      const { resource, el, scaled } = source;
      if (!isMediaLive(el) && !(el instanceof HTMLCanvasElement)) continue;
      try {
        const upload = scaled ? this.rasterize(resource.width, resource.height, (ctx) => {
          ctx.drawImage(el, 0, 0, resource.width, resource.height);
        }) : el;
        if (upload) this.atlas.put(resource.id, upload, resource.width, resource.height);
        this.contentVersion += 1;
        any = true;
      } catch {
        // A video between frames; the next frame retries.
      }
    }
    return any;
  }

  /** After a lost context: everything is uploaded again on the next capture. */
  reset(): void {
    this.resources.clear();
    this.live = [];
    this.queue = [];
    this.sentClips.clear();
    this.sentScrollers = "";
    this.needsReset = true;
  }

  dispose(): void {
    for (const resource of this.resources.values()) this.atlas.release(resource.id);
    this.resources.clear();
    this.live = [];
    this.queue = [];
  }

  // -------------------------------------------------------------------------------------------

  private nodeId(node: Node): number {
    let id = this.nodeIds.get(node);
    if (id === undefined) {
      id = this.nextNodeId++;
      this.nodeIds.set(node, id);
    }
    return id;
  }

  private objectId(object: object): number {
    let id = this.imageIds.get(object);
    if (id === undefined) {
      id = this.nextNodeId++;
      this.imageIds.set(object, id);
    }
    return id;
  }

  private offset(scroller: number): readonly [number, number] {
    return this.cumulative.get(scroller) ?? [0, 0];
  }

  /** A viewport rect read now, in the scroller's capture coordinates. */
  private norm(box: Box, scroller: number): Rect {
    const [cx, cy] = this.offset(scroller);
    return { x: box.x - cx, y: box.y - cy, width: box.width, height: box.height };
  }

  private register(state: ScrollerState, parent: number): void {
    state.parent = parent;
    this.scrollers.push(state);
    const [px0, py0] = this.offset(parent);
    const x = state.el ? state.el.scrollLeft : window.scrollX;
    const y = state.el ? state.el.scrollTop : window.scrollY;
    this.cumulative.set(state.id, [px0 - (x - state.s0x), py0 - (y - state.s0y)]);
  }

  private scrollerFor(el: Element, parent: number): number {
    let state = this.scrollerStates.get(el);
    if (!state) {
      state = { id: this.nextScrollerId++, el, parent, s0x: el.scrollLeft, s0y: el.scrollTop };
      this.scrollerStates.set(el, state);
    }
    this.register(state, parent);
    return state.id;
  }

  /** The frame the scene itself scrolls with: the document, a scrolling ancestor, or fixed. */
  private rootScroller(): number {
    if (!this.documentSeen) {
      this.documentScroller.s0x = window.scrollX;
      this.documentScroller.s0y = window.scrollY;
      this.documentSeen = true;
    }
    this.register(this.documentScroller, 0);
    const chain: Element[] = [];
    for (let n = this.scene.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      chain.push(n);
    }
    let frame = DOCUMENT_SCROLLER;
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const n = chain[i];
      const cs = getComputedStyle(n);
      if (cs.position === "fixed") frame = 0;
      const scrolls = /auto|scroll/.test(cs.overflowX) || /auto|scroll/.test(cs.overflowY);
      if (scrolls && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) {
        frame = this.scrollerFor(n, frame);
      }
    }
    return frame;
  }

  private walk(el: Element, input: WalkIn): Rec | null {
    // Once unsupported, the scene painter draws this stage: stop uploading.
    if (this.unsupported) return null;
    for (const name of SKIP_CLASSES) if (el.classList.contains(name)) return null;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return null;
    const ownOpacity = Number.parseFloat(cs.opacity);
    const opacity = input.opacity * (Number.isFinite(ownOpacity) ? ownOpacity : 1);
    if (opacity <= 0.005) return null;
    if (cs.mixBlendMode && cs.mixBlendMode !== "normal") {
      this.unsupported ||= "mix-blend-mode";
      this.blocker = el;
      return null;
    }

    const position = cs.position;
    if (position === "sticky") this.sticky = true;
    const own = position === "fixed" ? input.fixed : position === "absolute" ? input.abs : input.flow;
    const fixedOnly = input.fixedOnly && position !== "fixed";
    const zAuto = cs.zIndex === "auto";
    const positioned = position !== "static";
    const fixedHere = holdsFixed(cs);
    const record: Rec = {
      kind: "element",
      drafts: [],
      children: [],
      state: "drawn",
      layered: positioned || (input.flexItem && !zAuto),
      context:
        (positioned && !zAuto) ||
        position === "fixed" ||
        position === "sticky" ||
        ownOpacity < 1 ||
        fixedHere ||
        cs.isolation === "isolate" ||
        (input.flexItem && !zAuto),
      z: zAuto ? 0 : Number.parseInt(cs.zIndex, 10) || 0,
      top: matches(el, ":modal") || matches(el, ":popover-open"),
    };

    const r = el.getBoundingClientRect();
    const box: Box = { x: r.left, y: r.top, width: r.width, height: r.height };
    const clipsSelf = cs.overflowX !== "visible" || cs.overflowY !== "visible";
    const inWindow = intersects(box, this.window);
    const isSvg = el instanceof SVGSVGElement;
    const isMedia = isMirrorSource(el);

    if (!inWindow && clipsSelf) {
      // Clipped away, except `position: fixed` descendants (unless this element holds them).
      if (fixedHere || !el.firstElementChild) return null;
      this.walkChildren(el, record, { ...input, opacity, fixedOnly: true });
      return record;
    }

    if (inWindow && !fixedOnly && box.width > 0 && box.height > 0) {
      this.drafts(el, cs, record, box, own, opacity, isSvg, isMedia);
    }
    if (isSvg || isMedia) return record;

    let content: Frame = own;
    if (clipsSelf && box.width > 0 && box.height > 0) {
      const bt = px(cs.borderTopWidth);
      const br = px(cs.borderRightWidth);
      const bb = px(cs.borderBottomWidth);
      const bl = px(cs.borderLeftWidth);
      const outer = cornerRadii(
        [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
        box.width,
        box.height,
      );
      const id = this.nodeId(el) * 4;
      this.clips.set(id, {
        id,
        parent: own.clip,
        scroller: own.scroller,
        rect: this.norm(
          { x: box.x + bl, y: box.y + bt, width: Math.max(0, box.width - bl - br), height: Math.max(0, box.height - bt - bb) },
          own.scroller,
        ),
        radii: [
          Math.max(0, outer[0] - Math.max(bl, bt)),
          Math.max(0, outer[1] - Math.max(bt, br)),
          Math.max(0, outer[2] - Math.max(br, bb)),
          Math.max(0, outer[3] - Math.max(bb, bl)),
        ],
      });
      content = { scroller: own.scroller, clip: id };
    }
    const scrolls =
      /auto|scroll/.test(cs.overflowX) ||
      /auto|scroll/.test(cs.overflowY) ||
      (clipsSelf && (el.scrollTop !== 0 || el.scrollLeft !== 0));
    if (scrolls) content = { scroller: this.scrollerFor(el, own.scroller), clip: content.clip };

    this.walkChildren(el, record, {
      flow: content,
      abs: positioned || fixedHere ? content : input.abs,
      fixed: fixedHere ? content : input.fixed,
      opacity,
      flexItem: /flex|grid/.test(cs.display),
      fixedOnly,
    });
    // Direct text is content: it scrolls and clips with this element's own scroller and clip.
    if (inWindow && !fixedOnly && box.width > 0 && box.height > 0) this.text(el, cs, record, content, opacity);
    return record;
  }

  private walkChildren(el: Element, record: Rec, input: WalkIn): void {
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
      const rec = this.walk(child, input);
      if (rec) record.children.push(rec);
    }
  }

  private drafts(
    el: Element,
    cs: CSSStyleDeclaration,
    record: Rec,
    box: Box,
    own: Frame,
    opacity: number,
    isSvg: boolean,
    isMedia: boolean,
  ): void {
    const id = this.nodeId(el);
    const radii = cornerRadii(
      [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
      box.width,
      box.height,
    );
    const rect = this.norm(box, own.scroller);
    const base = { scroller: own.scroller, clip: own.clip, opacity, rect, radii };
    const keyOf = (part: number) => id * PARTS + part;
    const orderOf = (key: number) => this.ledger.orderOf(key);

    const fill = rgba(parseCssColor(cs.backgroundColor));
    const shadows = parseBoxShadows(cs.boxShadow);
    const sides = [
      [cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor],
      [cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor],
      [cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor],
      [cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor],
    ] as const;
    const border = sides.map(([w, style]) => (style === "none" || style === "hidden" ? 0 : px(w))) as [
      number,
      number,
      number,
      number,
    ];
    const first = sides.findIndex((_, i) => border[i] > 0.25);
    const borderColor = first >= 0 ? rgba(parseCssColor(sides[first][2])) : CLEAR;
    const hasBorder = first >= 0 && borderColor[3] > 0.01;
    const hasImages = !!cs.backgroundImage && cs.backgroundImage !== "none";
    const separateBorder = hasImages || isMedia || isSvg;

    // 1. Background color, outer shadows (and the border, when nothing paints between them).
    if (fill[3] > 0.005 || shadows.length > 0 || (hasBorder && !separateBorder)) {
      const key = keyOf(PART_BOX);
      const item: Draft = {
        kind: "box",
        key,
        order: orderOf(key),
        ...base,
        fill: fill[3] > 0.005 ? fill : CLEAR,
        border: hasBorder && !separateBorder ? border : [0, 0, 0, 0],
        borderColor: hasBorder && !separateBorder ? borderColor : CLEAR,
        shadows,
      } satisfies Omit<BoxItem, "order"> & { order: number };
      record.drafts.push(item);
    }

    // 2. Background images, bottom to top, in chunks so a page-sized grid stays sharp.
    if (hasImages) this.backgrounds(el, cs, record, box, own, opacity, radii, keyOf, orderOf);

    // 3. Replaced content.
    if (isMedia) this.media(el as MirrorSource, cs, record, box, own, opacity, radii, keyOf(PART_MEDIA));
    else if (isSvg) this.svg(el as SVGSVGElement, record, base, keyOf(PART_MEDIA), box);

    // 4. The border over all of that.
    if (hasBorder && separateBorder) {
      const key = keyOf(PART_BORDER);
      record.drafts.push({
        kind: "box",
        key,
        order: orderOf(key),
        ...base,
        fill: CLEAR,
        border,
        borderColor,
        shadows: [],
      });
    }
  }

  private backgrounds(
    el: Element,
    cs: CSSStyleDeclaration,
    record: Rec,
    box: Box,
    own: Frame,
    opacity: number,
    radii: Radii,
    keyOf: (part: number) => number,
    orderOf: (key: number) => number,
  ): void {
    const layers = parseCssBackgroundLayers(cs.backgroundImage, cs.backgroundSize, cs.backgroundPosition, cs.backgroundRepeat);
    if (layers.length === 0) return;
    const layerKey = `${cs.backgroundImage}|${cs.backgroundSize}|${cs.backgroundPosition}|${cs.backgroundRepeat}`;
    // Browsers snap a box to device pixels before they paint its background. Painting from the
    // snapped box, in chunks snapped the same way, keeps every bitmap 1:1 with the device grid,
    // so a hard edge (the lab checker) never blends into a row of in-between color.
    const area = snapRectToDevice(box, this.scale);
    if (area.deviceWidth < 1 || area.deviceHeight < 1) return;
    const chunks = backgroundChunks(area, this.window, CHUNK_CSS).slice(0, MAX_CHUNKS);
    const whole = chunks.length === 1 && chunks[0].width === area.width && chunks[0].height === area.height;
    const rounded = radii.some((r) => r > 0.25);
    let clip = own.clip;
    if (rounded && !whole) {
      // Chunks of a rounded box are clipped to its rounded border box together.
      clip = this.nodeId(el) * 4 + 1;
      this.clips.set(clip, { id: clip, parent: own.clip, scroller: own.scroller, rect: this.norm(area, own.scroller), radii });
    }
    for (let i = 0; i < chunks.length; i += 1) {
      const c = chunks[i];
      const cell = snapRectToDevice(
        { x: area.x + c.x, y: area.y + c.y, width: c.width, height: c.height },
        this.scale,
      );
      if (cell.deviceWidth < 1 || cell.deviceHeight < 1) continue;
      const s = bitmapScale(cell.width, cell.height, this.scale, ATLAS_MAX_BITMAP);
      const exact = s >= this.scale;
      const bw = exact ? cell.deviceWidth : Math.max(1, Math.round(cell.width * s));
      const bh = exact ? cell.deviceHeight : Math.max(1, Math.round(cell.height * s));
      // The box's origin relative to this chunk, a whole number of device px.
      const dx = area.deviceX - cell.deviceX;
      const dy = area.deviceY - cell.deviceY;
      const ox = dx / this.scale;
      const oy = dy / this.scale;
      const key = `bg|${layerKey}|${area.deviceWidth}x${area.deviceHeight}@${this.scale}|${dx},${dy}|${bw}x${bh}`;
      const resource = this.bitmap(key, bw, bh, () => (ctx) => {
        let pending = false;
        ctx.setTransform(bw / cell.width, 0, 0, bh / cell.height, 0, 0);
        for (let l = layers.length - 1; l >= 0; l -= 1) {
          if (paintBackgroundLayer(ctx, layers[l], ox, oy, area.width, area.height, s, this.onAsyncLoad)) pending = true;
        }
        return pending;
      });
      if (!resource) continue;
      const itemKey = keyOf(PART_CHUNK + i);
      record.drafts.push({
        kind: "bitmap",
        key: itemKey,
        order: orderOf(itemKey),
        scroller: own.scroller,
        clip,
        opacity,
        rect: this.norm(cell, own.scroller),
        radii: whole ? radii : [0, 0, 0, 0],
        bitmap: resource.id,
        source: { x: 0, y: 0, width: bw, height: bh },
      } satisfies Omit<BitmapItem, "order"> & { order: number });
    }
  }

  private media(
    el: MirrorSource,
    cs: CSSStyleDeclaration,
    record: Rec,
    box: Box,
    own: Frame,
    opacity: number,
    radii: Radii,
    key: number,
  ): void {
    const [mw, mh] = mediaSize(el);
    if (!(mw > 0 && mh > 0)) {
      if (el instanceof HTMLImageElement && !el.complete && !this.pendingLoads.has(el)) {
        this.pendingLoads.add(el);
        el.addEventListener("load", this.onAsyncLoad, { once: true });
      }
      return;
    }
    const drawn = drawnMediaBox(el, cs, mw, mh);
    const visible = drawn ? intersection(drawn, box) : null;
    if (!drawn || !visible) return;
    // Upload no more texels than are shown (a 4000 px photo in a 200 px card), and fit the atlas.
    const shown = Math.max((drawn.width * this.scale) / mw, (drawn.height * this.scale) / mh);
    const s = Math.min(1, shown, ATLAS_MAX_BITMAP / mw, ATLAS_MAX_BITMAP / mh);
    const bw = Math.max(1, Math.round(mw * s));
    const bh = Math.max(1, Math.round(mh * s));
    const live = el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement;
    const scaled = bw !== mw || bh !== mh;
    const resourceKey = live
      ? `live|${this.nodeId(el)}|${bw}x${bh}`
      : `img|${(el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src}|${mw}x${mh}|${bw}x${bh}`;
    const resource = scaled
      ? this.bitmap(resourceKey, bw, bh, () => (ctx) => {
          ctx.drawImage(el, 0, 0, bw, bh);
          return false;
        })
      : this.upload(resourceKey, bw, bh, el);
    if (!resource) return;
    if (live) this.live.push({ resource, el, scaled });
    const fitsBox =
      Math.abs(visible.x - box.x) < 0.5 &&
      Math.abs(visible.y - box.y) < 0.5 &&
      Math.abs(visible.width - box.width) < 0.5 &&
      Math.abs(visible.height - box.height) < 0.5;
    record.drafts.push({
      kind: "bitmap",
      key,
      order: this.ledger.orderOf(key),
      scroller: own.scroller,
      clip: own.clip,
      opacity,
      rect: this.norm(visible, own.scroller),
      radii: fitsBox ? radii : [0, 0, 0, 0],
      bitmap: resource.id,
      source: {
        x: ((visible.x - drawn.x) / drawn.width) * bw,
        y: ((visible.y - drawn.y) / drawn.height) * bh,
        width: (visible.width / drawn.width) * bw,
        height: (visible.height / drawn.height) * bh,
      },
    });
  }

  private svg(
    el: SVGSVGElement,
    record: Rec,
    base: { scroller: number; clip: number; opacity: number; rect: Rect; radii: Radii },
    key: number,
    box: Box,
  ): void {
    const entry = getInlineSvgImage(el, this.onAsyncLoad);
    if (!entry.ready) return;
    const s = bitmapScale(box.width, box.height, this.scale, ATLAS_MAX_BITMAP);
    const bw = Math.max(1, Math.round(box.width * s));
    const bh = Math.max(1, Math.round(box.height * s));
    const resource = this.bitmap(`svg|${this.objectId(entry.img)}|${bw}x${bh}`, bw, bh, () => (ctx) => {
      ctx.drawImage(entry.img, 0, 0, bw, bh);
      return false;
    });
    if (!resource) return;
    record.drafts.push({
      kind: "bitmap",
      key,
      order: this.ledger.orderOf(key),
      ...base,
      bitmap: resource.id,
      source: { x: 0, y: 0, width: bw, height: bh },
    });
  }

  /** The element's direct text nodes as one bitmap, drawn by scenePainter's text routine. */
  private text(el: Element, cs: CSSStyleDeclaration, record: Rec, content: Frame, opacity: number): void {
    const range = this.range;
    if (!range || el instanceof SVGSVGElement) return;
    let text = "";
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let lines = 0;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 3) continue;
      const value = n.textContent ?? "";
      if (!value.trim()) continue;
      try {
        range.selectNodeContents(n);
        const rects = range.getClientRects();
        for (let i = 0; i < rects.length; i += 1) {
          const q = rects[i];
          if (!(q.width > 0 && q.height > 0)) continue;
          x0 = Math.min(x0, q.left);
          y0 = Math.min(y0, q.top);
          x1 = Math.max(x1, q.right);
          y1 = Math.max(y1, q.bottom);
          lines += 1;
        }
      } catch {
        continue;
      }
      text += `${value}\u0000`;
    }
    if (!text || !(x1 > x0 && y1 > y0)) return;
    const color = parseCssColor(cs.color);
    if (!color || color.alpha <= 0.01) return;
    const fontSize = px(cs.fontSize) || 16;
    // Room for glyphs that overhang their line box (italics, descenders, accents).
    const pad = Math.ceil(fontSize * 0.5);
    const area: Box = { x: x0 - pad, y: y0 - pad, width: x1 - x0 + pad * 2, height: y1 - y0 + pad * 2 };
    if (!intersects(area, this.window)) return;
    const s = bitmapScale(area.width, area.height, this.scale, ATLAS_MAX_BITMAP);
    const bw = Math.max(1, Math.round(area.width * s));
    const bh = Math.max(1, Math.round(area.height * s));
    const font = `${cs.fontStyle}|${cs.fontWeight}|${cs.fontSize}|${cs.fontFamily}|${cs.letterSpacing}|${cs.color}`;
    const key = `text|${text}|${font}|${(x1 - x0).toFixed(2)}x${(y1 - y0).toFixed(2)}|${lines}|${bw}x${bh}`;
    const resource = this.bitmap(key, bw, bh, () => {
      // Read where the text sits now: a queued bitmap is drawn after the page may have scrolled.
      const runs = measureTextNodes(el, cs, area);
      return (ctx) => {
        ctx.setTransform(bw / area.width, 0, 0, bh / area.height, 0, 0);
        if (runs) drawTextRuns(ctx, runs);
        return false;
      };
    });
    if (!resource) return;
    const itemKey = this.nodeId(el) * PARTS + PART_TEXT;
    record.drafts.push({
      kind: "bitmap",
      key: itemKey,
      order: this.ledger.orderOf(itemKey),
      scroller: content.scroller,
      clip: content.clip,
      opacity,
      rect: this.norm(area, content.scroller),
      radii: [0, 0, 0, 0],
      bitmap: resource.id,
      source: { x: 0, y: 0, width: bw, height: bh },
    });
  }

  /**
   * A content-keyed atlas bitmap, rasterised only when the key is new: `prepare` runs during the
   * walk and returns the draw, which runs now or, in a deferred capture, from `drain`.
   */
  private bitmap(key: string, width: number, height: number, prepare: () => Draw): Resource | null {
    const existing = this.resources.get(key);
    if (existing && !existing.provisional) {
      existing.used = this.stamp;
      return existing;
    }
    const draw = prepare();
    if (this.defer) return this.enqueue(key, width, height, existing, draw, null);
    let pending = false;
    const canvas = this.rasterize(width, height, (ctx) => {
      pending = draw(ctx);
    });
    if (!canvas) return null;
    const resource = this.place(key, width, height, canvas, existing);
    if (resource) resource.provisional = pending;
    return resource;
  }

  /** A content-keyed atlas bitmap uploaded straight from `source`. */
  private upload(key: string, width: number, height: number, source: AtlasSource): Resource | null {
    const existing = this.resources.get(key);
    if (existing && !existing.provisional) {
      existing.used = this.stamp;
      return existing;
    }
    if (this.defer) return this.enqueue(key, width, height, existing, null, source);
    return this.place(key, width, height, source, existing);
  }

  /** Reserve a bitmap id for the display list now; `drain` draws and places it. */
  private enqueue(
    key: string,
    width: number,
    height: number,
    existing: Resource | undefined,
    draw: Draw | null,
    source: AtlasSource | null,
  ): Resource {
    const resource: Resource = existing ?? { id: this.nextBitmapId++, width, height, used: this.stamp, provisional: true };
    resource.used = this.stamp;
    resource.provisional = true;
    this.resources.set(key, resource);
    this.queue.push({ key, resource, draw, source });
    return resource;
  }

  private place(
    key: string,
    width: number,
    height: number,
    source: AtlasSource,
    existing: Resource | undefined,
  ): Resource | null {
    const telemetry = getGlassTelemetry();
    const t0 = telemetry.enabled ? performance.now() : 0;
    const resource: Resource = existing ?? { id: this.nextBitmapId++, width, height, used: this.stamp, provisional: false };
    resource.used = this.stamp;
    if (existing) this.contentVersion += 1;
    try {
      let placed = this.atlas.put(resource.id, source, width, height);
      if (!placed && this.releaseUnused()) {
        // Full: free what this capture no longer uses (scrolled away), then try again.
        placed = this.atlas.put(resource.id, source, width, height);
      }
      if (!placed) {
        // Never draw the scene with a hole in it: the scene painter draws this stage instead.
        this.unsupported ||= "atlas-full";
        return null;
      }
    } catch {
      // Cross-origin pixels the page may not read: let scenePainter (and its SVG fallback) draw this stage.
      this.unsupported ||= "tainted";
      return null;
    }
    this.resources.set(key, resource);
    if (telemetry.enabled) telemetry.tick(GLASS_TELEMETRY_COUNTER.tier2AtlasUpload, performance.now() - t0);
    return resource;
  }

  private rasterize(
    width: number,
    height: number,
    draw: (ctx: CanvasRenderingContext2D) => void,
  ): HTMLCanvasElement | null {
    this.scratch ??= document.createElement("canvas");
    this.scratchCtx ??= this.scratch.getContext("2d");
    const ctx = this.scratchCtx;
    if (!ctx) return null;
    // Resizing clears the canvas and resets its state.
    this.scratch.width = width;
    this.scratch.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    draw(ctx);
    return this.scratch;
  }

  /** Release every bitmap this capture hasn't used. Returns whether any was. */
  private releaseUnused(): boolean {
    let any = false;
    for (const [key, resource] of this.resources) {
      if (resource.used === this.stamp) continue;
      this.atlas.release(resource.id);
      this.resources.delete(key);
      any = true;
    }
    return any;
  }
}

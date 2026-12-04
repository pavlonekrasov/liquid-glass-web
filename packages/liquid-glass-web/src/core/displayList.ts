/**
 * The Tier 2 GPU scene's display list: what the scene capture says is drawn behind glass, and
 * the instance data the item painter draws it from. Everything here is CPU-side and survives a
 * lost WebGL context (the painter re-uploads it).
 *
 * Adapted from Glass-HQ/liquid-glass (MIT): `packages/liquid-glass/src/capture/ledger.ts` (diff
 * by key) and `packages/liquid-glass/src/render/display-list.ts` (instances, clip table, scroll
 * offsets, damage stamps). Differences: no worker boundary and no glass-owned items (owner and
 * anchor attributes are gone), so an instance is six vec4 attributes instead of eight.
 *
 * Units: CSS px. Positions are viewport coordinates at the moment of capture; every frame a
 * scroller's content shifts by how far it has scrolled since (`scrollOffsets`). Colors are
 * straight RGBA in 0..1; instances store them premultiplied.
 */

export type Rgba = readonly [r: number, g: number, b: number, a: number];
/** Corner radii, clockwise from the top left. */
export type Radii = readonly [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number];

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** [x0, y0, x1, y1] */
export type Bounds = readonly [number, number, number, number];

/** A scroll container whose content moves under glass without a recapture. Id 0 is the viewport. */
export interface Scroller {
  readonly id: number;
  /** The scroller this one scrolls with (0 for the viewport). */
  readonly parent: number;
}

/** A rectangle, optionally rounded, that clips the items referring to it. */
export interface Clip {
  readonly id: number;
  /** The clip this one is nested in (0 for none). */
  readonly parent: number;
  readonly scroller: number;
  readonly rect: Rect;
  readonly radii: Radii;
}

export interface BoxShadow {
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly spread: number;
  readonly color: Rgba;
}

interface ItemBase {
  /** Stable while the node it came from lives; a recapture replaces items by key. */
  readonly key: number;
  /** Paint order, ascending. */
  readonly order: number;
  readonly scroller: number;
  readonly clip: number;
  /** Product of every ancestor's opacity. */
  readonly opacity: number;
  readonly rect: Rect;
  readonly radii: Radii;
}

/** A filled, bordered, shadowed, rounded rectangle: every CSS box background. */
export interface BoxItem extends ItemBase {
  readonly kind: "box";
  readonly fill: Rgba;
  /** Border widths, clockwise from the top. All zero for none. */
  readonly border: readonly [top: number, right: number, bottom: number, left: number];
  readonly borderColor: Rgba;
  readonly shadows: readonly BoxShadow[];
}

/** A bitmap placed on the page: text, an image, an icon, a gradient, a video or canvas frame. */
export interface BitmapItem extends ItemBase {
  readonly kind: "bitmap";
  /** Atlas entry id. */
  readonly bitmap: number;
  /** The part of the bitmap to draw, in bitmap pixels. */
  readonly source: Rect;
}

export type SceneItem = BoxItem | BitmapItem;

export interface DisplayListPatch {
  readonly reset: boolean;
  readonly scrollers: readonly Scroller[];
  readonly clips: readonly Clip[];
  readonly upsert: readonly SceneItem[];
  readonly remove: readonly number[];
}

export interface AtlasPlacement {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
}

export interface AtlasLookup {
  /** Bumped whenever a placement is made or moves. */
  readonly generation: number;
  get(id: number): AtlasPlacement | null;
}

// ---------------------------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------------------------

/**
 * What the display list has been sent. A full recapture is diffed by key against it, so a
 * recapture that finds nothing changed sends nothing (and uploads nothing).
 */
export class SceneLedger {
  private sent = new Map<number, SceneItem>();

  /** The order last sent for `key`, or NaN: a recapture reuses it so stable items keep theirs. */
  orderOf(key: number): number {
    return this.sent.get(key)?.order ?? Number.NaN;
  }

  get size(): number {
    return this.sent.size;
  }

  commit(items: readonly SceneItem[]): { upsert: SceneItem[]; remove: number[] } {
    const upsert: SceneItem[] = [];
    const next = new Map<number, SceneItem>();
    for (const item of items) {
      next.set(item.key, item);
      const previous = this.sent.get(item.key);
      if (!previous || !itemEqual(previous, item)) upsert.push(item);
    }
    const remove: number[] = [];
    for (const key of this.sent.keys()) if (!next.has(key)) remove.push(key);
    this.sent = next;
    return { upsert, remove };
  }

  clear(): void {
    this.sent.clear();
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
const sameRect = (a: Rect, b: Rect) =>
  near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);

export function itemEqual(a: SceneItem, b: SceneItem): boolean {
  if (
    a.kind !== b.kind ||
    a.order !== b.order ||
    a.scroller !== b.scroller ||
    a.clip !== b.clip ||
    !near(a.opacity, b.opacity) ||
    !sameRect(a.rect, b.rect) ||
    a.radii.some((r, i) => !near(r, b.radii[i]))
  ) {
    return false;
  }
  if (a.kind === "bitmap" && b.kind === "bitmap") {
    return a.bitmap === b.bitmap && sameRect(a.source, b.source);
  }
  if (a.kind === "box" && b.kind === "box") {
    return (
      a.fill.every((c, i) => c === b.fill[i]) &&
      a.borderColor.every((c, i) => c === b.borderColor[i]) &&
      a.border.every((w, i) => near(w, b.border[i])) &&
      a.shadows.length === b.shadows.length &&
      a.shadows.every((s, i) => {
        const t = b.shadows[i];
        return (
          s.x === t.x &&
          s.y === t.y &&
          s.blur === t.blur &&
          s.spread === t.spread &&
          s.color.every((c, j) => c === t.color[j])
        );
      })
    );
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Display list
// ---------------------------------------------------------------------------------------------

/** How many page changes are remembered by place; older ones count as touching everything. */
const DAMAGE_LIMIT = 256;
/** Items may grow a little in the painter (anti-aliasing): reads look this far around. */
const DAMAGE_MARGIN = 32;

/** Floats per instance: six vec4 attributes (see the item painter's vertex shader). */
export const INSTANCE_FLOATS = 24;

export const KIND_BOX = 0;
export const KIND_BITMAP = 1;
export const KIND_SHADOW = 2;

/** Consecutive instances drawn with one atlas page bound (-1: none needed). */
export interface Run {
  readonly start: number;
  readonly count: number;
  readonly page: number;
}

export class DisplayList {
  readonly items = new Map<number, SceneItem>();
  private readonly clips = new Map<number, Clip>();
  private readonly scrollers = new Map<number, Scroller>();
  /** Bumps whenever the clip table may have changed. */
  clipVersion = 0;
  /** Bumps when anything the scene shows changes (items, clips, scrollers). */
  version = 0;
  /**
   * Where the scene changed, newest last: the version of the change and the box it touched in
   * capture coordinates with the scroller it moves with (null: anywhere).
   */
  private damage: { version: number; scroller: number; box: Bounds | null }[] = [];
  /** Every version up to this one may have touched anything. */
  private damageFloor = 0;

  private instancesStale = true;
  private builtGeneration = -1;
  private instanceData = new Float32Array(0);
  private runs: Run[] = [];

  private clipIndex = new Map<number, number>();
  private clipTable = new Float32Array(12);
  private clipsStale = true;

  private scrollerIndex = new Map<number, number>([[0, 0]]);
  private scrollerParent: number[] = [-1];
  private scrollersStale = true;

  apply(patch: DisplayListPatch): void {
    if (patch.reset) {
      this.items.clear();
      this.clips.clear();
      this.scrollers.clear();
    }
    for (const key of patch.remove) {
      const item = this.items.get(key);
      if (!item) continue;
      this.bump(item);
      this.items.delete(key);
    }
    for (const item of patch.upsert) {
      const previous = this.items.get(item.key);
      if (previous) this.bump(previous);
      this.bump(item);
      this.items.set(item.key, item);
    }
    if (patch.clips.length || patch.scrollers.length || patch.reset) {
      const changed = new Set<number>();
      for (const clip of patch.clips) {
        const before = this.clips.get(clip.id);
        if (!before || !sameClip(before, clip)) changed.add(clip.id);
        this.clips.set(clip.id, clip);
      }
      for (const scroller of patch.scrollers) this.scrollers.set(scroller.id, scroller);
      this.clipsStale = true;
      this.scrollersStale = true;
      this.clipVersion += 1;
      // A new scroller tree can move anything; a changed clip only what it clips.
      if (patch.reset || patch.scrollers.length) this.bump(null);
      else if (changed.size) this.bumpClipped(changed);
    }
    if (patch.upsert.length || patch.remove.length || patch.reset || patch.clips.length || patch.scrollers.length) {
      this.instancesStale = true;
      if (patch.upsert.length || patch.reset) this.scrollersStale = true;
    }
  }

  /** After a lost context: the next `instances` call rebuilds everything for new GPU buffers. */
  invalidate(): void {
    this.instancesStale = true;
  }

  scrollerIndexOf(id: number): number {
    this.ensureTables();
    return this.scrollerIndex.get(id) ?? 0;
  }

  clipIndexOf(id: number): number {
    this.ensureTables();
    return this.clipIndex.get(id) ?? -1;
  }

  /** Instance data, rebuilt only after a change (or an atlas repack). */
  instances(atlas: AtlasLookup): { data: Float32Array; runs: readonly Run[]; rebuilt: boolean } {
    if (!this.instancesStale && this.builtGeneration === atlas.generation) {
      return { data: this.instanceData, runs: this.runs, rebuilt: false };
    }
    this.ensureTables();
    this.build(atlas);
    this.instancesStale = false;
    this.builtGeneration = atlas.generation;
    return { data: this.instanceData, runs: this.runs, rebuilt: true };
  }

  /** Clip table: three texels per clip (rect, radii, [scroller index, parent index, 0, 0]). */
  clipData(): { data: Float32Array; count: number } {
    this.ensureTables();
    return { data: this.clipTable, count: this.clipIndex.size };
  }

  /**
   * Per scroller index, the cumulative distance its content has moved on screen since capture,
   * from flat [id, dx, dy, ...] scroll-position deltas. Content moves opposite to the scroll
   * position, and a nested scroller carries every ancestor's movement too. Four floats per
   * scroller (x, y, 0, 0), ready for the painter's scroll table.
   */
  scrollOffsets(scroll: Float32Array): Float32Array {
    this.ensureTables();
    const count = this.scrollerParent.length;
    const own = new Float32Array(count * 2);
    for (let index = 0; index + 2 < scroll.length; index += 3) {
      const at = this.scrollerIndex.get(scroll[index]);
      if (at === undefined || at === 0) continue;
      own[at * 2] = -scroll[index + 1];
      own[at * 2 + 1] = -scroll[index + 2];
    }
    const out = new Float32Array(count * 4);
    const done = new Uint8Array(count);
    const resolve = (index: number, guard: number): void => {
      if (done[index]) return;
      const parent = this.scrollerParent[index];
      let ux = 0;
      let uy = 0;
      if (parent >= 0 && parent !== index && guard < 64) {
        resolve(parent, guard + 1);
        ux = out[parent * 4];
        uy = out[parent * 4 + 1];
      }
      out[index * 4] = own[index * 2] + ux;
      out[index * 4 + 1] = own[index * 2 + 1] + uy;
      done[index] = 1;
    };
    for (let index = 0; index < count; index += 1) resolve(index, 0);
    return out;
  }

  /**
   * The newest version that changed anything inside `read` (viewport CSS px), given this
   * frame's scroll offsets. Equal stamps mean the scene looks the same there.
   */
  stampFloor(): number {
    return this.damageFloor;
  }

  pageStamp(read: Bounds, offsets: Float32Array): number {
    this.ensureTables();
    let stamp = this.damageFloor;
    const ax0 = read[0] - DAMAGE_MARGIN;
    const ay0 = read[1] - DAMAGE_MARGIN;
    const ax1 = read[2] + DAMAGE_MARGIN;
    const ay1 = read[3] + DAMAGE_MARGIN;
    for (const entry of this.damage) {
      if (entry.version <= stamp) continue;
      if (!entry.box) {
        stamp = entry.version;
        continue;
      }
      const index = this.scrollerIndex.get(entry.scroller) ?? 0;
      const dx = offsets[index * 4] ?? 0;
      const dy = offsets[index * 4 + 1] ?? 0;
      const [x0, y0, x1, y1] = entry.box;
      if (x0 + dx < ax1 && x1 + dx > ax0 && y0 + dy < ay1 && y1 + dy > ay0) stamp = entry.version;
    }
    return stamp;
  }

  /** A change; `item` says where (null: anywhere). */
  private bump(item: SceneItem | null): void {
    this.version += 1;
    let box: Bounds | null = null;
    if (item) {
      const r = item.rect;
      // A box's shadows paint outside it.
      let reach = 0;
      if (item.kind === "box") {
        for (const shadow of item.shadows) {
          reach = Math.max(
            reach,
            Math.max(Math.abs(shadow.x), Math.abs(shadow.y)) + shadow.blur + Math.max(0, shadow.spread),
          );
        }
      }
      box = [r.x - reach, r.y - reach, r.x + r.width + reach, r.y + r.height + reach];
    }
    this.damage.push({ version: this.version, scroller: item?.scroller ?? 0, box });
    if (this.damage.length > DAMAGE_LIMIT) {
      const dropped = this.damage.splice(0, DAMAGE_LIMIT / 2);
      this.damageFloor = dropped[dropped.length - 1].version;
    }
  }

  /** Everything drawn inside `changed` clips, or clips nested in them. */
  private bumpClipped(changed: ReadonlySet<number>): void {
    const inside = new Map<number, boolean>();
    const within = (id: number): boolean => {
      if (id === 0) return false;
      const known = inside.get(id);
      if (known !== undefined) return known;
      inside.set(id, false);
      const clip = this.clips.get(id);
      const result = changed.has(id) || (clip !== undefined && within(clip.parent));
      inside.set(id, result);
      return result;
    };
    for (const item of this.items.values()) if (within(item.clip)) this.bump(item);
  }

  private ensureTables(): void {
    if (this.scrollersStale) this.buildScrollers();
    if (this.clipsStale) this.buildClips();
  }

  private buildScrollers(): void {
    this.scrollersStale = false;
    this.clipsStale = true;
    const index = new Map<number, number>([[0, 0]]);
    const parentId: number[] = [-1];
    const add = (id: number, parent: number) => {
      if (index.has(id)) return;
      index.set(id, parentId.length);
      parentId.push(parent);
    };
    for (const scroller of this.scrollers.values()) if (scroller.id !== 0) add(scroller.id, scroller.parent);
    // Items and clips may name scrollers the capture never declared; they hang off the viewport.
    for (const item of this.items.values()) add(item.scroller, 0);
    for (const clip of this.clips.values()) add(clip.scroller, 0);
    this.scrollerIndex = index;
    this.scrollerParent = parentId.map((parent, at) => (at === 0 ? -1 : (index.get(parent) ?? 0)));
  }

  private buildClips(): void {
    this.clipsStale = false;
    const index = new Map<number, number>();
    for (const clip of this.clips.values()) if (clip.id !== 0) index.set(clip.id, index.size);
    const table = new Float32Array(Math.max(1, index.size) * 12);
    for (const clip of this.clips.values()) {
      const at = index.get(clip.id);
      if (at === undefined) continue;
      const o = at * 12;
      table.set([clip.rect.x, clip.rect.y, clip.rect.width, clip.rect.height], o);
      table.set(clip.radii, o + 4);
      const parent = clip.parent === clip.id ? -1 : (index.get(clip.parent) ?? -1);
      table.set([this.scrollerIndex.get(clip.scroller) ?? 0, parent, 0, 0], o + 8);
    }
    this.clipIndex = index;
    this.clipTable = table;
  }

  private build(atlas: AtlasLookup): void {
    const list = [...this.items.values()].sort((a, b) => a.order - b.order);
    let total = 0;
    for (const item of list) total += item.kind === "box" ? 1 + item.shadows.length : 1;
    const data = new Float32Array(total * INSTANCE_FLOATS);
    const runs: Run[] = [];
    let cursor = 0;
    let runStart = 0;
    let runPage = -1;
    for (const item of list) {
      if (item.kind === "bitmap") {
        const place = atlas.get(item.bitmap);
        if (!place) continue;
        if (runPage !== -1 && runPage !== place.page) {
          runs.push({ start: runStart, count: cursor - runStart, page: runPage });
          runStart = cursor;
        }
        runPage = place.page;
        this.writeBitmap(data, cursor, item, place);
        cursor += 1;
        continue;
      }
      // CSS paints the first shadow on top, so shadows go in reverse, all under the box.
      for (let s = item.shadows.length - 1; s >= 0; s -= 1) {
        if (item.shadows[s].color[3] <= 0) continue;
        this.writeShadow(data, cursor, item, s);
        cursor += 1;
      }
      const bordered = item.border.some((width) => width > 0) && item.borderColor[3] > 0;
      if (item.fill[3] <= 0 && !bordered) continue;
      this.writeBox(data, cursor, item);
      cursor += 1;
    }
    if (cursor > runStart) runs.push({ start: runStart, count: cursor - runStart, page: runPage });
    this.instanceData = data.subarray(0, cursor * INSTANCE_FLOATS);
    this.runs = runs;
  }

  private writeCommon(data: Float32Array, at: number, item: SceneItem, kind: number): number {
    const o = at * INSTANCE_FLOATS;
    data[o] = item.rect.x;
    data[o + 1] = item.rect.y;
    data[o + 2] = item.rect.width;
    data[o + 3] = item.rect.height;
    data.set(item.radii, o + 4);
    data[o + 20] = kind;
    data[o + 21] = item.clip === 0 ? -1 : (this.clipIndex.get(item.clip) ?? -1);
    data[o + 22] = this.scrollerIndex.get(item.scroller) ?? 0;
    data[o + 23] = item.opacity;
    return o;
  }

  private writeBox(data: Float32Array, at: number, item: BoxItem): void {
    const o = this.writeCommon(data, at, item, KIND_BOX);
    data.set(premultiply(item.fill), o + 8);
    data.set(item.border, o + 12);
    data.set(premultiply(item.borderColor), o + 16);
  }

  private writeShadow(data: Float32Array, at: number, item: BoxItem, index: number): void {
    const shadow = item.shadows[index];
    const o = this.writeCommon(data, at, item, KIND_SHADOW);
    // CSS blur radius is twice the Gaussian's standard deviation.
    data.set([shadow.blur / 2, shadow.spread, shadow.x, shadow.y], o + 12);
    data.set(premultiply(shadow.color), o + 16);
  }

  private writeBitmap(data: Float32Array, at: number, item: BitmapItem, place: AtlasPlacement): void {
    const o = this.writeCommon(data, at, item, KIND_BITMAP);
    const s = item.source;
    data.set(
      [
        (place.x + s.x) / place.pageWidth,
        (place.y + s.y) / place.pageHeight,
        (place.x + s.x + s.width) / place.pageWidth,
        (place.y + s.y + s.height) / place.pageHeight,
      ],
      o + 8,
    );
    data.set([1 / place.pageWidth, 1 / place.pageHeight, 0, 0], o + 12);
  }
}

function premultiply(color: Rgba): [number, number, number, number] {
  const a = color[3];
  return [color[0] * a, color[1] * a, color[2] * a, a];
}

function sameClip(a: Clip, b: Clip): boolean {
  return (
    a.parent === b.parent &&
    a.scroller === b.scroller &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.radii.every((radius, index) => radius === b.radii[index])
  );
}

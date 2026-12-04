/**
 * Where the Tier 2 GPU scene's bitmaps (text, gradients, icons, images, video frames) live:
 * a few RGBA8 atlas pages packed in shelves, so a whole scene draws with a handful of texture
 * binds. This is the pure bookkeeping half: no WebGL, so it is unit-tested in Node. `atlas.ts`
 * mirrors its pages as textures and executes its compaction plans on the GPU.
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/atlas.ts`
 * (`shelfFit`, growing pages, dead-space compaction). Differences, per the approved Phase 2 plan:
 * pages are 1024 then 2048 (not 4096) and all pages share one hard 32 MiB budget (a mobile
 * Safari tab is killed well before desktop limits); there are no dedicated oversize pages (the
 * capture scales sources down to fit 2048); a page whose bitmaps were all released is dropped
 * at once; and compaction moves texels on the GPU instead of re-uploading retained bitmaps.
 */

export const ATLAS_PAGE_SIZES = [1024, 2048] as const;
export const ATLAS_BUDGET_BYTES = 32 * 1024 * 1024;
/** Empty space between bitmaps, so linear filtering at an edge never reads a neighbour. */
export const ATLAS_GAP = 1;
/** Largest bitmap a page holds. The capture scales larger sources down to this. */
export const ATLAS_MAX_BITMAP = ATLAS_PAGE_SIZES[ATLAS_PAGE_SIZES.length - 1] - ATLAS_GAP;

const BYTES_PER_TEXEL = 4;

export interface Placement {
  readonly page: number;
  /** Texel position of the bitmap's top-left in its page. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
}

export interface Shelf {
  y: number;
  height: number;
  x: number;
}

export interface ShelfPage {
  readonly width: number;
  readonly height: number;
  readonly shelves: Shelf[];
  /** Height used by shelves so far. */
  top: number;
}

interface PlannerPage extends ShelfPage {
  live: number;
}

export interface CompactionPlan {
  readonly pages: readonly PlannerPage[];
  readonly moves: readonly { readonly id: number; readonly from: Placement; readonly to: Placement }[];
}

/** Find room in a shelf of similar height, or open a new shelf. Sizes include the gap. */
export function shelfFit(page: ShelfPage, width: number, height: number): [number, number] | null {
  let best: Shelf | null = null;
  for (const shelf of page.shelves) {
    // A shelf takes a bitmap up to its height, but not one much shorter: that would waste rows.
    if (shelf.height >= height && shelf.height <= height * 1.5 + 4 && shelf.x + width <= page.width) {
      if (!best || shelf.height < best.height) best = shelf;
    }
  }
  if (best) {
    const spot: [number, number] = [best.x, best.y];
    best.x += width;
    return spot;
  }
  if (page.top + height > page.height || width > page.width) return null;
  const shelf: Shelf = { y: page.top, height, x: width };
  page.shelves.push(shelf);
  page.top += height;
  return [0, shelf.y];
}

/**
 * Size of the next shared page for a `width` x `height` bitmap, or null when it would pass the
 * budget (or the bitmap is too large for any page). Pages grow 1024 -> 2048; once a 2048 page
 * no longer fits the budget, a 1024 one may still.
 */
export function nextPageSize(
  sharedPages: number,
  usedBytes: number,
  width: number,
  height: number,
  maxTexture: number,
): number | null {
  const cap = Math.min(ATLAS_PAGE_SIZES[ATLAS_PAGE_SIZES.length - 1], maxTexture);
  const need = Math.max(width, height) + ATLAS_GAP;
  if (need > cap) return null;
  let size = Math.min(ATLAS_PAGE_SIZES[Math.min(sharedPages, ATLAS_PAGE_SIZES.length - 1)], cap);
  while (size < cap && need > size) size *= 2;
  size = Math.min(size, cap);
  const floor = Math.min(ATLAS_PAGE_SIZES[0], cap);
  for (let s = size; s >= floor; s /= 2) {
    if (s >= need && usedBytes + s * s * BYTES_PER_TEXEL <= ATLAS_BUDGET_BYTES) return s;
  }
  return null;
}

export class AtlasPlanner {
  private pages: (PlannerPage | null)[] = [];
  private readonly entries = new Map<number, Placement>();
  /** Area of released bitmaps still occupying shelves; compaction reclaims it. */
  private dead = 0;

  private readonly maxTexture: number;

  constructor(maxTexture: number) {
    this.maxTexture = maxTexture;
  }

  get(id: number): Placement | null {
    return this.entries.get(id) ?? null;
  }

  /** Size of page `index`, or null when there is no page there (never made, or dropped). */
  pageAt(index: number): { readonly width: number; readonly height: number } | null {
    return this.pages[index] ?? null;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  get bytes(): number {
    let total = 0;
    for (const page of this.pages) if (page) total += page.width * page.height * BYTES_PER_TEXEL;
    return total;
  }

  get liveCount(): number {
    return this.entries.size;
  }

  /**
   * Reserve room for bitmap `id`. When the budget is spent but released bitmaps left holes,
   * `compact` is asked to carry out a compaction plan (moving texels) and the bitmap is placed
   * after it; `compact` returns false if it could not.
   */
  allocate(
    id: number,
    width: number,
    height: number,
    compact?: (plan: CompactionPlan) => boolean,
  ): Placement | null {
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.width === width && existing.height === height) return existing;
      this.free(id);
    }
    if (width <= 0 || height <= 0) return null;
    let placed = this.place(this.pages, width, height, () => this.bytes);
    if (!placed && this.dead > 0 && compact) {
      const plan = this.compactPlan({ force: true });
      if (plan && compact(plan)) {
        this.commitPlan(plan);
        placed = this.place(this.pages, width, height, () => this.bytes);
      }
    }
    if (!placed) return null;
    this.entries.set(id, placed);
    return placed;
  }

  free(id: number): void {
    const place = this.entries.get(id);
    if (!place) return;
    this.entries.delete(id);
    const page = this.pages[place.page];
    if (!page) return;
    page.live -= 1;
    if (page.live <= 0) {
      // Everything on it was released: give the whole page back, and its holes with it.
      this.dead -= this.deadOn(place.page);
      this.pages[place.page] = null;
      this.deadByPage.delete(place.page);
      this.dead = Math.max(0, this.dead);
      return;
    }
    const area = (place.width + ATLAS_GAP) * (place.height + ATLAS_GAP);
    this.dead += area;
    this.deadByPage.set(place.page, this.deadOn(place.page) + area);
  }

  private readonly deadByPage = new Map<number, number>();
  private deadOn(page: number): number {
    return this.deadByPage.get(page) ?? 0;
  }

  /**
   * A plan that packs every live bitmap again, tallest first, into as few fresh pages as it
   * needs; or null when it is not worth it (less than half of the pages is holes, unless
   * `force`) or the live bitmaps would not fit.
   */
  compactPlan(options: { force?: boolean } = {}): CompactionPlan | null {
    let capacity = 0;
    let count = 0;
    for (const page of this.pages) {
      if (!page) continue;
      capacity += page.width * page.height;
      count += 1;
    }
    if (count === 0 || this.dead <= 0) return null;
    if (!options.force && (count <= 1 || this.dead < capacity / 2)) return null;
    const order = [...this.entries].sort(([, a], [, b]) => b.height - a.height);
    const pages: (PlannerPage | null)[] = [];
    const moves: { id: number; from: Placement; to: Placement }[] = [];
    const used = () => {
      let total = 0;
      for (const page of pages) if (page) total += page.width * page.height * BYTES_PER_TEXEL;
      return total;
    };
    for (const [id, from] of order) {
      const to = this.place(pages, from.width, from.height, used);
      if (!to) return null;
      moves.push({ id, from, to });
    }
    return { pages: pages.filter((page): page is PlannerPage => page !== null), moves };
  }

  commitPlan(plan: CompactionPlan): void {
    this.pages = [...plan.pages];
    this.entries.clear();
    for (const move of plan.moves) this.entries.set(move.id, move.to);
    this.dead = 0;
    this.deadByPage.clear();
  }

  clear(): void {
    this.pages = [];
    this.entries.clear();
    this.dead = 0;
    this.deadByPage.clear();
  }

  private place(
    pages: (PlannerPage | null)[],
    width: number,
    height: number,
    usedBytes: () => number,
  ): Placement | null {
    for (let index = 0; index < pages.length; index += 1) {
      const page = pages[index];
      if (!page) continue;
      const spot = shelfFit(page, width + ATLAS_GAP, height + ATLAS_GAP);
      if (spot) {
        page.live += 1;
        return { page: index, x: spot[0], y: spot[1], width, height, pageWidth: page.width, pageHeight: page.height };
      }
    }
    const shared = pages.filter((page) => page !== null).length;
    const size = nextPageSize(shared, usedBytes(), width, height, this.maxTexture);
    if (size === null) return null;
    const page: PlannerPage = { width: size, height: size, shelves: [], top: 0, live: 0 };
    const free = pages.indexOf(null);
    const index = free >= 0 ? free : pages.length;
    pages[index] = page;
    const spot = shelfFit(page, width + ATLAS_GAP, height + ATLAS_GAP);
    if (!spot) return null;
    page.live += 1;
    return { page: index, x: spot[0], y: spot[1], width, height, pageWidth: size, pageHeight: size };
  }
}

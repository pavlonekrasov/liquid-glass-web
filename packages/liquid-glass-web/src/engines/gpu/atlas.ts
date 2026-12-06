/**
 * The Tier 2 GPU scene's atlas: `AtlasPlanner` placements, with their pages as WebGL2 textures
 * (`AtlasPages`, reached through `AtlasPagesPort`). The planner runs here, with the capture, since
 * the capture needs placements answered at once; the pages are only GL work, done wherever the
 * render context lives.
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/render/atlas.ts`; see
 * `atlasPages.ts` for the alpha handling.
 */

import type { AtlasLookup } from "../../core/displayList.ts";
import type { AtlasPageSize, AtlasSource } from "./atlasPages.ts";
import { AtlasPlanner, type Placement } from "./atlasPlanner.ts";
import type { AtlasPagesPort } from "./sceneGpu.ts";

export type { AtlasSource };

export class GpuAtlas implements AtlasLookup {
  private readonly planner: AtlasPlanner;
  private readonly pages: AtlasPagesPort;
  /** Bumped whenever a placement is made or moves, so instance data with texel coordinates is rebuilt. */
  generation = 0;

  constructor(maxTexture: number, pages: AtlasPagesPort) {
    this.planner = new AtlasPlanner(maxTexture);
    this.pages = pages;
  }

  get(id: number): Placement | null {
    return this.planner.get(id);
  }

  get bytes(): number {
    return this.planner.bytes;
  }

  get liveCount(): number {
    return this.planner.liveCount;
  }

  /** Compactions run so far (telemetry and the G3 gate read it). */
  get compactions(): number {
    return this.pages.compactions;
  }

  get straightAlpha(): boolean | null {
    return this.pages.straightAlpha;
  }

  /**
   * Place bitmap `id` (`width` x `height` texels, the source's own size) and upload `source`
   * into it. A bitmap already placed at that size is overwritten in place (video frames).
   */
  put(id: number, source: AtlasSource, width: number, height: number): Placement | null {
    const before = this.planner.get(id);
    const place = this.planner.allocate(id, width, height, (plan) => this.compacted(this.pages.execute(plan)));
    this.syncPages();
    if (!place) return null;
    if (place !== before) this.generation += 1;
    this.pages.upload(place, source);
    return place;
  }

  release(id: number): void {
    this.planner.free(id);
    this.syncPages();
  }

  /** Reclaim holes left by released bitmaps once they are at least half of the pages. */
  maybeCompact(): boolean {
    const plan = this.planner.compactPlan();
    if (!plan || !this.compacted(this.pages.execute(plan))) return false;
    this.planner.commitPlan(plan);
    this.syncPages();
    return true;
  }

  dispose(): void {
    this.pages.dispose();
    this.planner.clear();
    this.generation += 1;
  }

  private compacted(ok: boolean): boolean {
    if (ok) this.generation += 1;
    return ok;
  }

  /** Make textures for pages the planner added; delete those it dropped. */
  private syncPages(): void {
    const sizes: AtlasPageSize[] = [];
    for (let index = 0; index < this.planner.pageCount; index += 1) sizes.push(this.planner.pageAt(index));
    this.pages.sync(sizes);
  }
}

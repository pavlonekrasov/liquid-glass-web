/**
 * Paint order for the Tier 2 GPU scene, computed from a record tree without touching the DOM.
 *
 * Adapted from Glass-HQ/liquid-glass (MIT), `packages/liquid-glass/src/capture/order.ts`.
 *
 * Within a stacking context CSS paints: the context's own background, then descendants with a
 * negative z-index, then in-flow content in tree order, then positioned descendants with
 * z-index auto or 0 and those with a positive z-index, sorted by z-index then tree order. A
 * positioned element without a z-index is not a stacking context: its own positioned
 * descendants are sorted in the same list as it. Top-layer elements come after everything.
 *
 * The approximation: in-flow content is painted element by element (each box, then its
 * children), where CSS paints all block backgrounds of a context before its inline content.
 * That only differs when an in-flow box overlaps the text of an earlier one.
 *
 * Orders are floats. After a change, the drafts that keep their relative order keep their
 * number (a longest increasing subsequence of the previous orders) and the rest are spread
 * between their neighbours, so inserting one card into a feed does not renumber every card
 * after it (and so does not re-upload their instances).
 */

export interface OrderDraft {
  /** Paint order; NaN until assigned. */
  order: number;
}

export interface OrderText<D extends OrderDraft = OrderDraft> {
  readonly kind: "text";
  readonly drafts: readonly D[];
}

export type OrderState = "drawn" | "hidden" | "culled";

export interface OrderElement<D extends OrderDraft = OrderDraft> {
  readonly kind: "element";
  readonly drafts: readonly D[];
  readonly children: readonly (OrderElement<D> | OrderText<D>)[];
  readonly state: OrderState;
  /** Painted in its stacking context's layer lists (positioned, or a stacking context). */
  readonly layered: boolean;
  /** Creates a stacking context. */
  readonly context: boolean;
  readonly z: number;
  /** In the top layer (modal dialog, open popover): painted above everything. */
  readonly top: boolean;
}

export function paintSequence<D extends OrderDraft>(root: OrderElement<D>): D[] {
  const out: D[] = [];
  const top: OrderElement<D>[] = [];
  paintContext(root, out, top);
  for (let index = 0; index < top.length; index += 1) {
    paintContext(top[index], out, top);
  }
  return out;
}

function paintContext<D extends OrderDraft>(
  context: OrderElement<D>,
  out: D[],
  top: OrderElement<D>[],
): void {
  for (const d of context.drafts) out.push(d);
  const layers: OrderElement<D>[] = [];
  const normal: D[] = [];
  collect(context, normal, layers, top);
  // Array.prototype.sort is stable, so equal z-indices keep tree order.
  if (layers.length > 1) layers.sort((a, b) => a.z - b.z);
  let index = 0;
  for (; index < layers.length && layers[index].z < 0; index += 1) paintLayer(layers[index], out, top);
  for (const d of normal) out.push(d);
  for (; index < layers.length; index += 1) paintLayer(layers[index], out, top);
}

function paintLayer<D extends OrderDraft>(layer: OrderElement<D>, out: D[], top: OrderElement<D>[]): void {
  if (layer.context) {
    paintContext(layer, out, top);
    return;
  }
  for (const d of layer.drafts) out.push(d);
  collect(layer, out, null, top);
}

/**
 * In-flow content of `parent` into `normal`; layered descendants into `layers` (or skipped
 * when null: the enclosing context already listed them).
 */
function collect<D extends OrderDraft>(
  parent: OrderElement<D>,
  normal: D[],
  layers: OrderElement<D>[] | null,
  top: OrderElement<D>[],
): void {
  for (const child of parent.children) {
    if (child.kind === "text") {
      for (const d of child.drafts) normal.push(d);
      continue;
    }
    if (child.state !== "drawn") continue;
    if (child.top) {
      top.push(child);
      continue;
    }
    if (child.layered) {
      if (layers) {
        layers.push(child);
        if (!child.context) collectLayers(child, layers);
      }
      continue;
    }
    for (const d of child.drafts) normal.push(d);
    collect(child, normal, layers, top);
  }
}

/** Layered descendants of a positioned element that is not a stacking context. */
function collectLayers<D extends OrderDraft>(parent: OrderElement<D>, layers: OrderElement<D>[]): void {
  for (const child of parent.children) {
    if (child.kind === "text" || child.state !== "drawn" || child.top) continue;
    if (child.layered) {
      layers.push(child);
      if (!child.context) collectLayers(child, layers);
    } else {
      collectLayers(child, layers);
    }
  }
}

const STEP = 1024;
const MIN_GAP = 1e-4;
const LIMIT = 1e12;

/**
 * Give every draft an order that increases along `sequence`, keeping as many previous orders
 * as possible. `changed` is called for each draft whose order changed.
 */
export function assignOrders<D extends OrderDraft>(sequence: readonly D[], changed: (draft: D) => void): void {
  const n = sequence.length;
  // Longest strictly increasing subsequence of the finite previous orders (patience sorting).
  const tails: number[] = [];
  const previous = new Int32Array(n).fill(-1);
  for (let index = 0; index < n; index += 1) {
    const order = sequence[index].order;
    if (!Number.isFinite(order) || Math.abs(order) > LIMIT) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sequence[tails[mid]].order < order) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) previous[index] = tails[lo - 1];
    tails[lo] = index;
  }
  const keep = new Uint8Array(n);
  for (let at = tails.length ? tails[tails.length - 1] : -1; at >= 0; at = previous[at]) keep[at] = 1;

  const set = (d: D, order: number) => {
    if (d.order !== order) {
      d.order = order;
      changed(d);
    }
  };
  // Fill runs of drafts without a kept order between their kept neighbours.
  const fill = (from: number, to: number, low: number, high: number): boolean => {
    const count = to - from;
    if (count <= 0) return true;
    let base: number;
    let step: number;
    if (!Number.isFinite(low) && !Number.isFinite(high)) {
      base = 0;
      step = STEP;
    } else if (!Number.isFinite(low)) {
      base = high - STEP * (count + 1);
      step = STEP;
    } else if (!Number.isFinite(high)) {
      base = low;
      step = STEP;
    } else {
      step = (high - low) / (count + 1);
      base = low;
      if (step < MIN_GAP) return false;
    }
    for (let k = 0; k < count; k += 1) set(sequence[from + k], base + step * (k + 1));
    return true;
  };
  let ok = true;
  let lastIndex = -1;
  let lastOrder = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < n && ok; index += 1) {
    if (!keep[index]) continue;
    const order = sequence[index].order;
    ok = fill(lastIndex + 1, index, lastOrder, order);
    lastIndex = index;
    lastOrder = order;
  }
  if (ok) ok = fill(lastIndex + 1, n, lastOrder, Number.POSITIVE_INFINITY);
  if (ok) return;
  for (let index = 0; index < n; index += 1) set(sequence[index], (index + 1) * STEP);
}

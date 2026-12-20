// `<lg-container>` light-DOM custom element over `createContainerController`.
// Matches `GlassContainer.tsx` DOM structure, union layers, and lifecycle order.

import {
  createContainerController,
  type ContainerController,
  type ContainerControllerOptions,
  type ContainerDiagnostics,
  type ContainerSnapshot,
} from "../controllers/containerController.ts";
import { GLASS_PHYSICS } from "../core/motion.ts";
import {
  ANCESTOR_BINDER_SYMBOL,
  CONTAINER_HOST_SYMBOL,
  createSvgHost,
  findAncestorStage,
  joinClasses,
  nextElementId,
  notifyDescendantBinders,
  parseNumberAttr,
  reflectOptionalNumberAttr,
  STAGE_HOST_SYMBOL,
  SVG_NS,
  syncHostStyle,
  teardownDisconnectedBinders,
  upgradeProperties,
  type AncestorBinder,
  type ContainerHostBinding,
  type StageHostElement,
} from "./shared.ts";

export interface LgContainerElement extends HTMLElement {
  mergeRadius: number;
  readonly diagnostics: ContainerDiagnostics | null;
}

const CONTAINER_OBSERVED_ATTRIBUTES = ["id", "merge-radius", "class", "style"] as const;

export function createContainerElementClass(Base: typeof HTMLElement): CustomElementConstructor {
  return class LgContainerImpl extends Base implements LgContainerElement {
    static observedAttributes = [...CONTAINER_OBSERVED_ATTRIBUTES];

    private readonly _idBase = nextElementId("lgwc");
    private _mergeRadius: number | undefined;
    private _root: HTMLDivElement | null = null;
    private _localSvgEl: SVGSVGElement | null = null;
    private _maskSvgEl: SVGSVGElement | null = null;
    private _maskEl: SVGMaskElement | null = null;
    private _maskPathEl: SVGPathElement | null = null;
    private _unionWrapEl: HTMLDivElement | null = null;
    private _unionBackdropEl: HTMLDivElement | null = null;
    private _unionMirrorEl: HTMLCanvasElement | null = null;
    private _surfaceCanvasEl: HTMLCanvasElement | null = null;
    private _lastStyleProps = new Set<string>();

    private _stageHost: StageHostElement | null = null;
    private _unsubStage: (() => void) | null = null;
    private _controller: ContainerController | null = null;
    private _snapshot: ContainerSnapshot | null = null;
    private _subscribers = new Set<() => void>();
    private _slotObserver: MutationObserver | null = null;
    private _syncScheduled = false;
    private _disconnectScheduled = false;
    private _reflecting = false;
    private _upgradedProps = false;

    private readonly _binding: ContainerHostBinding = {
      getController: () => this._controller,
      getSnapshot: () => this._snapshot,
      subscribe: (listener) => {
        this._subscribers.add(listener);
        return () => {
          this._subscribers.delete(listener);
        };
      },
    };

    private readonly _ancestorBinder: AncestorBinder = {
      onAncestorReady: () => {
        if (!this.isConnected) return;
        this._bindAncestors();
      },
      forceTeardownIfDisconnected: () => {
        if (!this.isConnected) {
          this._disconnectScheduled = false;
          this._teardown();
        }
      },
    };

    get [CONTAINER_HOST_SYMBOL](): ContainerHostBinding {
      return this._binding;
    }

    get [ANCESTOR_BINDER_SYMBOL](): AncestorBinder {
      return this._ancestorBinder;
    }

    get mergeRadius(): number {
      return this._mergeRadius ?? parseNumberAttr(this.getAttribute("merge-radius")) ?? GLASS_PHYSICS.sminMergeRadiusPx;
    }
    set mergeRadius(v: number) {
      this._mergeRadius = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "merge-radius", v));
      this._scheduleSync();
    }

    get diagnostics(): ContainerDiagnostics | null {
      return this._controller?.getDiagnostics() ?? null;
    }

    connectedCallback(): void {
      this._disconnectScheduled = false;
      if (!this._upgradedProps) {
        this._upgradedProps = true;
        upgradeProperties(this, ["mergeRadius"]);
      }
      this._ensureRoot();
      this._slotDirectChildren();
      this._startSlotObserver();
      this._bindAncestors();
      if (this._root) notifyDescendantBinders(this._root);
    }

    disconnectedCallback(): void {
      if (this._disconnectScheduled) return;
      this._disconnectScheduled = true;
      queueMicrotask(() => {
        if (!this._disconnectScheduled) return;
        this._disconnectScheduled = false;
        if (this.isConnected) return;
        this._teardown();
      });
    }

    attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
      if (this._reflecting || oldValue === newValue) return;
      if (name === "merge-radius") this._mergeRadius = undefined;
      if (this._controller) this._scheduleSync();
    }

    private _reflect(fn: () => void): void {
      if (!this.isConnected) return;
      this._reflecting = true;
      try {
        fn();
      } finally {
        this._reflecting = false;
      }
    }

    private _readOptions(): ContainerControllerOptions {
      const explicitId = this.getAttribute("id");
      return {
        id: explicitId && explicitId.length > 0 ? explicitId : undefined,
        mergeRadius: this.mergeRadius,
        stageView: this._stageHost?.[STAGE_HOST_SYMBOL].getSnapshot() ?? undefined,
      };
    }

    private _ensureRoot(): void {
      if (!this._root) {
        this._root = document.createElement("div");
        this._root.className = "lgw-container";
      }
      if (this._root.parentNode !== this) {
        this.insertBefore(this._root, this.firstChild);
      }
    }

    private _slotDirectChildren(): void {
      const root = this._root;
      if (!root) return;
      for (const node of [...this.childNodes]) {
        if (node === root) continue;
        root.appendChild(node);
      }
    }

    private _bindAncestors(): void {
      const nextStage = findAncestorStage(this);
      const stageCtrl = nextStage?.[STAGE_HOST_SYMBOL].getController() ?? null;
      const prevStageCtrl = this._stageHost?.[STAGE_HOST_SYMBOL].getController() ?? null;

      if (this._controller && nextStage === this._stageHost && stageCtrl === prevStageCtrl) {
        // R5: moved within the same stage — keep the live controller intact.
        this._syncNow();
        return;
      }

      const hadController = this._controller !== null;
      this._unsubStage?.();
      this._unsubStage = null;
      this._controller?.destroy();
      this._controller = null;

      this._stageHost = nextStage;
      if (nextStage) {
        this._unsubStage = nextStage[STAGE_HOST_SYMBOL].subscribe(() => this._syncNow());
      }

      const opts = this._readOptions();
      this._controller = createContainerController(
        {
          container: () => this._root,
          unionWrap: () => this._unionWrapEl,
          unionBackdrop: () => this._unionBackdropEl,
          unionMirror: () => this._unionMirrorEl,
          surfaceCanvas: () => this._surfaceCanvasEl,
          maskSvg: () => this._maskSvgEl,
          mask: () => this._maskEl,
          maskPath: () => this._maskPathEl,
          localSvg: () => this._localSvgEl,
        },
        stageCtrl,
        opts,
        { idBase: this._idBase, hostRenders: true },
      );
      this._syncNow();
      // If we rebound to a new stage controller, notify descendants so surfaces rebind too.
      if (hadController && this._root) notifyDescendantBinders(this._root);
    }

    private _syncUnionLayers(enableCssUnion: boolean, unionMaskId: string, hasStageSvg: boolean): void {
      const root = this._root;
      if (!root) return;
      if (!enableCssUnion) {
        this._localSvgEl?.remove();
        this._localSvgEl = null;
        this._maskSvgEl?.remove();
        this._maskSvgEl = null;
        this._maskEl = null;
        this._maskPathEl = null;
        this._unionWrapEl?.remove();
        this._unionWrapEl = null;
        this._unionBackdropEl = null;
        this._unionMirrorEl = null;
        this._surfaceCanvasEl = null;
        return;
      }

      if (!hasStageSvg) {
        if (!this._localSvgEl) this._localSvgEl = createSvgHost(document);
      } else if (this._localSvgEl) {
        this._localSvgEl.remove();
        this._localSvgEl = null;
      }

      if (!this._maskSvgEl) {
        const maskSvg = createSvgHost(document);
        const mask = document.createElementNS(SVG_NS, "mask");
        mask.setAttribute("id", unionMaskId);
        mask.setAttribute("maskUnits", "userSpaceOnUse");
        mask.setAttribute("maskContentUnits", "userSpaceOnUse");
        mask.setAttribute("x", "0");
        mask.setAttribute("y", "0");
        mask.setAttribute("width", "0");
        mask.setAttribute("height", "0");
        const maskPath = document.createElementNS(SVG_NS, "path");
        maskPath.setAttribute("fill", "#fff");
        mask.append(maskPath);
        maskSvg.append(mask);
        this._maskSvgEl = maskSvg;
        this._maskEl = mask;
        this._maskPathEl = maskPath;
      } else if (this._maskEl && this._maskEl.getAttribute("id") !== unionMaskId) {
        this._maskEl.setAttribute("id", unionMaskId);
      }

      if (!this._unionWrapEl) {
        const wrap = document.createElement("div");
        wrap.className = "lgw-container__union";
        wrap.style.display = "none";
        wrap.setAttribute("aria-hidden", "true");
        const backdrop = document.createElement("div");
        backdrop.className = "lgw-container__union-backdrop";
        const mirror = document.createElement("canvas");
        mirror.className = "lgw-container__union-mirror";
        mirror.hidden = true;
        const surface = document.createElement("canvas");
        surface.className = "lgw-container__union-surface lgw-container__union-optics";
        wrap.append(backdrop, mirror, surface);
        this._unionWrapEl = wrap;
        this._unionBackdropEl = backdrop;
        this._unionMirrorEl = mirror;
        this._surfaceCanvasEl = surface;
      }

      // Keep React's exact prefix order: [localSvg?, maskSvg, unionWrap, ...children].
      const internal: Node[] = [];
      if (this._localSvgEl) internal.push(this._localSvgEl);
      internal.push(this._maskSvgEl, this._unionWrapEl);

      let cursor: Node | null = root.firstChild;
      for (const el of internal) {
        if (cursor === el) {
          cursor = el.nextSibling;
        } else {
          root.insertBefore(el, cursor);
        }
      }
    }

    private _scheduleSync(): void {
      if (!this._controller || this._syncScheduled) return;
      this._syncScheduled = true;
      queueMicrotask(() => {
        this._syncScheduled = false;
        if (!this.isConnected || !this._controller) return;
        this._syncNow();
      });
    }

    private _syncNow(): void {
      const controller = this._controller;
      const root = this._root;
      if (!controller || !root) return;
      const opts = this._readOptions();
      const snap = controller.render(opts);
      const prevView = this._snapshot?.view;
      this._snapshot = snap;

      root.className = joinClasses("lgw-container", this.getAttribute("class"));
      if (root.getAttribute("data-lgw-container") !== snap.resolvedId) {
        root.setAttribute("data-lgw-container", snap.resolvedId);
      }
      syncHostStyle(this, root, this._lastStyleProps);
      this._syncUnionLayers(snap.enableCssUnion, snap.unionMaskId, Boolean(this._stageHost));

      controller.layout(opts);
      controller.update(opts);

      if (prevView !== snap.view) {
        for (const listener of [...this._subscribers]) listener();
      }
    }

    private _startSlotObserver(): void {
      if (this._slotObserver || typeof MutationObserver === "undefined") return;
      this._slotObserver = new MutationObserver(() => this._slotDirectChildren());
      this._slotObserver.observe(this, { childList: true });
    }

    private _teardown(): void {
      if (this._root) teardownDisconnectedBinders(this._root);
      this._slotObserver?.disconnect();
      this._slotObserver = null;
      this._unsubStage?.();
      this._unsubStage = null;
      this._stageHost = null;
      this._controller?.destroy();
      this._controller = null;
      this._snapshot = null;
      this._subscribers.clear();
    }
  };
}

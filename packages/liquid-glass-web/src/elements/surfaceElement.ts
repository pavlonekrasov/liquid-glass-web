// `<lg-surface>` light-DOM custom element over `createSurfaceController`.
// Matches `GlassSurface.tsx` DOM structure, pointer press feel, and lifecycle order.

import type { ContainerController } from "../controllers/containerController.ts";
import type { LiquidGlassDiagnostics } from "../controllers/glassController.ts";
import type { StageController } from "../controllers/stageController.ts";
import {
  createSurfaceController,
  type SurfaceController,
  type SurfaceControllerOptions,
} from "../controllers/surfaceController.ts";
import { NO_STAGE_VIEW } from "../controllers/views.ts";
import type { GlassMotionConfig } from "../core/motion.ts";
import type {
  GlassEnginePreference,
  GlassOpticsOverride,
  GlassVariant,
} from "../core/presets.ts";
import type { GlassShapeProfile } from "../core/optics.ts";
import {
  ANCESTOR_BINDER_SYMBOL,
  CONTAINER_HOST_SYMBOL,
  createSvgHost,
  findAncestorContainer,
  findAncestorStage,
  joinClasses,
  MATERIAL_OBSERVED_ATTRIBUTES,
  nextElementId,
  parseEngineAttr,
  parseNumberAttr,
  parseOptionalBooleanAttr,
  parseRadiusAttr,
  parseShapeProfileAttr,
  parseVariantAttr,
  readMaterialAttributes,
  reflectOptionalAttr,
  reflectOptionalBooleanAttr,
  reflectOptionalNumberAttr,
  STAGE_HOST_SYMBOL,
  syncHostStyle,
  upgradeProperties,
  type AncestorBinder,
  type ContainerHostElement,
  type MaterialPropStore,
  type StageHostElement,
} from "./shared.ts";

export interface LgSurfaceElement extends HTMLElement {
  variant: GlassVariant | undefined;
  shapeProfile: GlassShapeProfile | undefined;
  refraction: number | undefined;
  dispersion: number | undefined;
  frost: number | undefined;
  interactive: boolean | undefined;
  adaptiveContrast: boolean | undefined;
  engine: GlassEnginePreference | undefined;
  motion: GlassMotionConfig | undefined;
  optics: GlassOpticsOverride | undefined;
  applyScrim: boolean;
  radius: number | string | undefined;
  onDiagnostics: ((diag: LiquidGlassDiagnostics | null) => void) | undefined;
  readonly diagnostics: LiquidGlassDiagnostics | null;
}

const SURFACE_OBSERVED_ATTRIBUTES = [
  ...MATERIAL_OBSERVED_ATTRIBUTES,
  "apply-scrim",
  "radius",
  "class",
  "style",
] as const;

const SURFACE_UPGRADE_PROPS = [
  "variant",
  "shapeProfile",
  "refraction",
  "dispersion",
  "frost",
  "interactive",
  "adaptiveContrast",
  "engine",
  "motion",
  "optics",
  "applyScrim",
  "radius",
  "onDiagnostics",
] as const;

export function createSurfaceElementClass(Base: typeof HTMLElement): CustomElementConstructor {
  return class LgSurfaceImpl extends Base implements LgSurfaceElement {
    static observedAttributes = [...SURFACE_OBSERVED_ATTRIBUTES];

    private readonly _surfaceId = nextElementId("lgws");
    private readonly _glassId = nextElementId("lgwel");
    private _props: MaterialPropStore = {};
    private _applyScrim: boolean | undefined;
    private _radius: number | string | undefined;
    private _onDiagnostics: ((diag: LiquidGlassDiagnostics | null) => void) | undefined;

    private _root: HTMLDivElement | null = null;
    private _localSvgEl: SVGSVGElement | null = null;
    private _scrimEl: HTMLSpanElement | null = null;
    private _glowEl: HTMLSpanElement | null = null;
    private _lastStyleProps = new Set<string>();
    private _pointerBound = false;

    private _stageHost: StageHostElement | null = null;
    private _containerHost: ContainerHostElement | null = null;
    private _boundStageCtrl: StageController | null = null;
    private _boundContainerCtrl: ContainerController | null = null;
    private _unsubStage: (() => void) | null = null;
    private _unsubContainer: (() => void) | null = null;
    private _controller: SurfaceController | null = null;
    private _slotObserver: MutationObserver | null = null;
    private _syncScheduled = false;
    private _disconnectScheduled = false;
    private _reflecting = false;
    private _upgradedProps = false;

    private readonly _handleDiagnostics = (diag: LiquidGlassDiagnostics | null) => {
      this._onDiagnostics?.(diag);
    };

    private readonly _onPointerDown = (e: Event) => {
      const pe = e as PointerEvent;
      this._controller?.pointerDown({ clientX: pe.clientX ?? 0, clientY: pe.clientY ?? 0 });
    };
    private readonly _onPointerMove = (e: Event) => {
      const pe = e as PointerEvent;
      this._controller?.pointerMove({ clientX: pe.clientX ?? 0, clientY: pe.clientY ?? 0 });
    };
    private readonly _onRelease = () => {
      this._controller?.release();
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

    get [ANCESTOR_BINDER_SYMBOL](): AncestorBinder {
      return this._ancestorBinder;
    }

    get variant(): GlassVariant | undefined {
      return this._props.variant ?? parseVariantAttr(this.getAttribute("variant"));
    }
    set variant(v: GlassVariant | undefined) {
      this._props.variant = v;
      this._reflect(() => reflectOptionalAttr(this, "variant", v));
      this._scheduleSync();
    }

    get shapeProfile(): GlassShapeProfile | undefined {
      return this._props.shapeProfile ?? parseShapeProfileAttr(this.getAttribute("shape-profile"));
    }
    set shapeProfile(v: GlassShapeProfile | undefined) {
      this._props.shapeProfile = v;
      this._reflect(() => reflectOptionalAttr(this, "shape-profile", v));
      this._scheduleSync();
    }

    get refraction(): number | undefined {
      return this._props.refraction ?? parseNumberAttr(this.getAttribute("refraction"));
    }
    set refraction(v: number | undefined) {
      this._props.refraction = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "refraction", v));
      this._scheduleSync();
    }

    get dispersion(): number | undefined {
      return this._props.dispersion ?? parseNumberAttr(this.getAttribute("dispersion"));
    }
    set dispersion(v: number | undefined) {
      this._props.dispersion = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "dispersion", v));
      this._scheduleSync();
    }

    get frost(): number | undefined {
      return this._props.frost ?? parseNumberAttr(this.getAttribute("frost"));
    }
    set frost(v: number | undefined) {
      this._props.frost = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "frost", v));
      this._scheduleSync();
    }

    get interactive(): boolean | undefined {
      return this._props.interactive ?? parseOptionalBooleanAttr(this.getAttribute("interactive"));
    }
    set interactive(v: boolean | undefined) {
      this._props.interactive = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "interactive", v));
      this._scheduleSync();
    }

    get adaptiveContrast(): boolean | undefined {
      return this._props.adaptiveContrast ?? parseOptionalBooleanAttr(this.getAttribute("adaptive-contrast"));
    }
    set adaptiveContrast(v: boolean | undefined) {
      this._props.adaptiveContrast = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "adaptive-contrast", v));
      this._scheduleSync();
    }

    get engine(): GlassEnginePreference | undefined {
      return this._props.engine ?? parseEngineAttr(this.getAttribute("engine"));
    }
    set engine(v: GlassEnginePreference | undefined) {
      this._props.engine = v;
      this._reflect(() => reflectOptionalAttr(this, "engine", v));
      this._scheduleSync();
    }

    get motion(): GlassMotionConfig | undefined {
      return this._props.motion;
    }
    set motion(v: GlassMotionConfig | undefined) {
      this._props.motion = v;
      this._scheduleSync();
    }

    get optics(): GlassOpticsOverride | undefined {
      return this._props.optics;
    }
    set optics(v: GlassOpticsOverride | undefined) {
      this._props.optics = v;
      this._scheduleSync();
    }

    get applyScrim(): boolean {
      return this._applyScrim ?? parseOptionalBooleanAttr(this.getAttribute("apply-scrim")) ?? true;
    }
    set applyScrim(v: boolean) {
      this._applyScrim = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "apply-scrim", v));
      this._scheduleSync();
    }

    get radius(): number | string | undefined {
      return this._radius ?? parseRadiusAttr(this.getAttribute("radius"));
    }
    set radius(v: number | string | undefined) {
      this._radius = v;
      this._reflect(() => reflectOptionalAttr(this, "radius", v === undefined ? undefined : String(v)));
      this._scheduleSync();
    }

    get onDiagnostics(): ((diag: LiquidGlassDiagnostics | null) => void) | undefined {
      return this._onDiagnostics;
    }
    set onDiagnostics(v: ((diag: LiquidGlassDiagnostics | null) => void) | undefined) {
      this._onDiagnostics = v;
    }

    get diagnostics(): LiquidGlassDiagnostics | null {
      return this._controller?.getDiagnostics() ?? null;
    }

    connectedCallback(): void {
      this._disconnectScheduled = false;
      if (!this._upgradedProps) {
        this._upgradedProps = true;
        upgradeProperties(this, SURFACE_UPGRADE_PROPS);
      }
      this._ensureRoot();
      this._slotDirectChildren();
      this._bindPointerListeners();
      this._startSlotObserver();
      this._bindAncestors();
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
      switch (name) {
        case "variant":
          this._props.variant = undefined;
          break;
        case "shape-profile":
          this._props.shapeProfile = undefined;
          break;
        case "refraction":
          this._props.refraction = undefined;
          break;
        case "dispersion":
          this._props.dispersion = undefined;
          break;
        case "frost":
          this._props.frost = undefined;
          break;
        case "interactive":
          this._props.interactive = undefined;
          break;
        case "adaptive-contrast":
          this._props.adaptiveContrast = undefined;
          break;
        case "engine":
          this._props.engine = undefined;
          break;
        case "apply-scrim":
          this._applyScrim = undefined;
          break;
        case "radius":
          this._radius = undefined;
          break;
      }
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

    private _readOptions(): SurfaceControllerOptions {
      const material = readMaterialAttributes(this, this._props);
      const classAttr = this.getAttribute("class") ?? undefined;
      return {
        ...material,
        applyScrim: this.applyScrim,
        radius: this.radius,
        className: classAttr,
        transform: this.style.transform || undefined,
        borderRadius: this.style.borderRadius || undefined,
        borderTopLeftRadius: this.style.borderTopLeftRadius || undefined,
        borderStartStartRadius: this.style.getPropertyValue("border-start-start-radius") || undefined,
        onDiagnostics: this._handleDiagnostics,
        stageView: this._stageHost?.[STAGE_HOST_SYMBOL].getSnapshot() ?? undefined,
        containerView: this._containerHost?.[CONTAINER_HOST_SYMBOL].getSnapshot()?.view ?? undefined,
      };
    }

    private _ensureRoot(): void {
      if (!this._root) {
        this._root = document.createElement("div");
        this._root.className = "lgw-glass-surface";
        this._glowEl = document.createElement("span");
        this._glowEl.className = "lgw-touch-glow";
        this._glowEl.setAttribute("aria-hidden", "true");
        this._root.append(this._glowEl);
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

    private _bindPointerListeners(): void {
      const root = this._root;
      if (!root || this._pointerBound) return;
      this._pointerBound = true;
      root.addEventListener("pointerdown", this._onPointerDown);
      root.addEventListener("pointermove", this._onPointerMove);
      root.addEventListener("pointerup", this._onRelease);
      root.addEventListener("pointerleave", this._onRelease);
      root.addEventListener("pointercancel", this._onRelease);
    }

    private _unbindPointerListeners(): void {
      const root = this._root;
      if (!root || !this._pointerBound) return;
      this._pointerBound = false;
      root.removeEventListener("pointerdown", this._onPointerDown);
      root.removeEventListener("pointermove", this._onPointerMove);
      root.removeEventListener("pointerup", this._onRelease);
      root.removeEventListener("pointerleave", this._onRelease);
      root.removeEventListener("pointercancel", this._onRelease);
    }

    private _bindAncestors(): void {
      const nextStage = findAncestorStage(this);
      const nextContainer = findAncestorContainer(this);
      const stageCtrl = nextStage?.[STAGE_HOST_SYMBOL].getController() ?? null;
      const containerCtrl = nextContainer?.[CONTAINER_HOST_SYMBOL].getController() ?? null;

      if (
        this._controller &&
        nextStage === this._stageHost &&
        nextContainer === this._containerHost &&
        stageCtrl === this._boundStageCtrl &&
        containerCtrl === this._boundContainerCtrl
      ) {
        // R5: same stage and container in the same task — keep the live controller intact.
        this._syncNow();
        return;
      }

      this._unsubStage?.();
      this._unsubStage = null;
      this._unsubContainer?.();
      this._unsubContainer = null;
      this._controller?.destroy();
      this._controller = null;

      this._stageHost = nextStage;
      this._containerHost = nextContainer;
      this._boundStageCtrl = stageCtrl;
      this._boundContainerCtrl = containerCtrl;

      if (nextStage) {
        this._unsubStage = nextStage[STAGE_HOST_SYMBOL].subscribe(() => this._syncNow());
      }
      if (nextContainer) {
        this._unsubContainer = nextContainer[CONTAINER_HOST_SYMBOL].subscribe(() => this._syncNow());
      }

      const opts = this._readOptions();
      this._controller = createSurfaceController(
        () => this._root,
        stageCtrl,
        containerCtrl,
        opts,
        {
          idBase: this._glassId,
          surfaceId: this._surfaceId,
          glow: () => this._glowEl,
          localSvg: () => this._localSvgEl,
          hostRenders: true,
          requestFlush: () => this._scheduleSync(),
        },
      );
      this._syncNow();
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
      const stageView = opts.stageView ?? NO_STAGE_VIEW;
      const hasStageSvg = Boolean(this._stageHost);
      const applyScrim = opts.applyScrim ?? true;

      root.className = joinClasses("lgw-glass-surface", this.getAttribute("class"));
      const radiusCss =
        opts.radius !== undefined
          ? typeof opts.radius === "number"
            ? `${opts.radius}px`
            : opts.radius
          : undefined;
      syncHostStyle(this, root, this._lastStyleProps, radiusCss);

      if (!hasStageSvg) {
        if (!this._localSvgEl) this._localSvgEl = createSvgHost(document);
      } else if (this._localSvgEl) {
        this._localSvgEl.remove();
        this._localSvgEl = null;
      }

      if (applyScrim) {
        if (!this._scrimEl) {
          this._scrimEl = document.createElement("span");
          this._scrimEl.className = "lgw-scrim";
          this._scrimEl.setAttribute("aria-hidden", "true");
        }
        if (snap.config.adaptiveContrast && stageView.legibility) {
          const [r, g, b] = stageView.legibility.scrimRgb;
          this._scrimEl.style.backgroundColor = `rgb(${r} ${g} ${b})`;
          this._scrimEl.style.opacity =
            stageView.legibility.scrimAlpha > 0.005 ? String(stageView.legibility.scrimAlpha) : "0";
        } else {
          this._scrimEl.style.removeProperty("background-color");
          this._scrimEl.style.opacity = "0";
        }
      } else if (this._scrimEl) {
        this._scrimEl.remove();
        this._scrimEl = null;
      }

      if (!this._glowEl) {
        this._glowEl = document.createElement("span");
        this._glowEl.className = "lgw-touch-glow";
        this._glowEl.setAttribute("aria-hidden", "true");
      }

      // Keep React's exact prefix order: [localSvg?, scrim?, glow, ...children].
      const internal: Node[] = [];
      if (this._localSvgEl) internal.push(this._localSvgEl);
      if (this._scrimEl) internal.push(this._scrimEl);
      internal.push(this._glowEl);

      let cursor: Node | null = root.firstChild;
      for (const el of internal) {
        if (cursor === el) {
          cursor = el.nextSibling;
        } else {
          root.insertBefore(el, cursor);
        }
      }

      controller.update(opts);
    }

    private _startSlotObserver(): void {
      if (this._slotObserver || typeof MutationObserver === "undefined") return;
      this._slotObserver = new MutationObserver(() => this._slotDirectChildren());
      this._slotObserver.observe(this, { childList: true });
    }

    private _teardown(): void {
      this._slotObserver?.disconnect();
      this._slotObserver = null;
      this._unbindPointerListeners();
      this._unsubStage?.();
      this._unsubStage = null;
      this._unsubContainer?.();
      this._unsubContainer = null;
      this._stageHost = null;
      this._containerHost = null;
      this._boundStageCtrl = null;
      this._boundContainerCtrl = null;
      this._controller?.destroy();
      this._controller = null;
    }
  };
}

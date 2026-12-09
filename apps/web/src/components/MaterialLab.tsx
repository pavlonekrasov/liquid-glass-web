"use client";

import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { DialRoot, useDialKitController } from "dialkit";
import {
  GLASS_MOTION_PRESETS,
  GLASS_VARIANTS,
  GlassButton,
  GlassContainer,
  GlassOrb,
  GlassSlider,
  GlassStage,
  GlassSwitch,
  GlassTabBar,
  cssColorFormat,
  formatCssColor,
  parseCssColor,
  type CssColorFormat,
  type GlassEnginePreference,
  type GlassMotionPreset,
  type GlassShapeProfile,
  type GlassTabBarDiagnostics,
  type GlassTabItem,
  type GlassVariant,
  type ResolvedGlassTier,
} from "@pavlonekrasov/liquid-glass-web";
import { CopyCodeDrawer, type ExportableLabConfig } from "./CopyCodeDrawer";
import {
  ArrowLeftIcon,
  GripIcon,
} from "./Icons";
import { iconsFolder, pickedIconsKey, readIcons, toTabItems, type IconsFolderState, type IconsSpec } from "./iconDials";
import { iconDescriptor } from "@/lib/iconCatalog";
import { iconCssVars, packageIconSize, slotStyle } from "@/lib/iconExport";
import { LAB_ORB_ICON_SIZE, LAB_TAB_ICON_SIZE } from "@/lib/labExport";
import {
  FIXTURE_CHECK,
  FIXTURE_CROSS,
  FIXTURE_LOUD,
  FIXTURE_QUIET,
  FIXTURE_SEARCH,
  FIXTURE_TABS,
} from "@/lib/iconSlotFixture";
import {
  DaylightFeedBackdrop,
  LiquidPlasmaBackdrop,
  OpticsGridBackdrop,
  SplitPolarityBackdrop,
  TwistedRibbonBackdrop,
  type LabBackdropId,
} from "./LabBackdrops";

/** The lab's icon slots: four tabs, the orb, the switch and the slider. Tab icons draw at 20 px. */
const LAB_ICONS: IconsSpec = { tabs: 4, orb: "icon", slider: true, switch: true, size: LAB_TAB_ICON_SIZE };

const BACKDROP_OPTIONS: readonly { value: LabBackdropId; label: string }[] = [
  { value: "plasma", label: "Plasma" },
  { value: "ribbon", label: "Ribbon" },
  { value: "feed", label: "Feed" },
  { value: "grid", label: "Grid" },
  { value: "split", label: "Split" },
];

const TINT_FORMATS: readonly { value: CssColorFormat; label: string }[] = [
  { value: "hex", label: "Hex" },
  { value: "rgb", label: "RGB" },
  { value: "hsl", label: "HSL" },
  { value: "hwb", label: "HWB" },
  { value: "lab", label: "Lab" },
  { value: "lch", label: "LCH" },
  { value: "oklab", label: "OKLab" },
  { value: "oklch", label: "OKLCH" },
  { value: "display-p3", label: "Display P3" },
];

/** The formats DialKit's color picker writes itself. */
const isPickerFormat = (f: CssColorFormat | null): f is "hex" | "oklch" | "display-p3" =>
  f === "hex" || f === "oklch" || f === "display-p3";

const TIER_LABEL: Record<ResolvedGlassTier, string> = {
  "html-in-canvas": "HTML in canvas",
  "svg-backdrop": "SVG backdrop",
  "svg-content": "Content path",
  frost: "Frost",
};

const WIDE_QUERY = "(min-width: 821px)";

function subscribeWide(onChange: () => void) {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

// `?bench=feed`: ten more glass buttons, so the scroll benchmark in
// scripts/verify-cross-browser.mjs measures 12 glass surfaces over the feed.
// `?bench=fusion`: five closely spaced glass buttons inside one GlassContainer
// so verify-cross-browser.mjs exercises multi-shape (5-capsule) polySmin fusion.
const BENCH_BUTTONS = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const FUSION_BENCH_BUTTONS = ["A", "B", "C", "D", "E"];
const subscribeNever = () => () => {};
const readBench = () => new URLSearchParams(window.location.search).get("bench") ?? "";

export function MaterialLab() {
  // DialKit opens by default only where there is room for both panels.
  const isWide = useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
  const benchMode = useSyncExternalStore(subscribeNever, readBench, () => "");
  const benchFeed = benchMode === "feed";
  const benchFusion = benchMode === "fusion";
  const [activeTab, setActiveTab] = useState("home");
  const [switchChecked, setSwitchChecked] = useState(true);
  const [sliderValue, setSliderValue] = useState(0.62);
  const [cleanView, setCleanView] = useState(false);
  // ?icons=gradient: every icon slot drawn from descriptors (scripts/verify-icon-slots.mjs)
  const [iconFixture, setIconFixture] = useState(false);
  // Controls the Icons folder shows or hides (the switch's icon pickers appear with its on/off labels).
  const [iconFolderState, setIconFolderState] = useState<IconsFolderState>({});
  const [exportOpen, setExportOpen] = useState(false);
  const [resolvedTier, setResolvedTier] = useState<ResolvedGlassTier>("svg-backdrop");
  const [diag, setDiag] = useState<GlassTabBarDiagnostics | null>(null);
  const [dragPos, setDragPos] = useState({ x: 0, y: 0 });
  const [layoutVersion, setLayoutVersion] = useState(0);

  const dragRef = useRef({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  // DialKit turns each key into its label, so keys are written in sentence case.
  const ctrl = useDialKitController(
    "Liquid Glass Lab",
    {
      "export code": { type: "action" as const, label: "Export code" },
      Scene: {
        backdrop: {
          type: "select" as const,
          options: [...BACKDROP_OPTIONS],
          default: "plasma",
        },
        "park loupe": false,
        "fuse orb": false,
        "pause plasma": false,
      },
      Material: {
        variant: {
          type: "select" as const,
          options: [
            { value: "regular", label: "Regular" },
            { value: "clear", label: "Clear" },
            { value: "tinted", label: "Tinted" },
          ],
          default: "regular",
        },
        profile: {
          type: "select" as const,
          options: [
            { value: "circle", label: "Circle" },
            { value: "c2squircle", label: "C² squircle" },
            { value: "squircle", label: "Squircle" },
          ],
          default: "circle",
        },
        "adaptive contrast": true,
        tint: { type: "color" as const, default: "#0e121c" },
        "tint format": {
          type: "select" as const,
          options: TINT_FORMATS.map(({ value, label }) => ({ value, label })),
          default: "hex",
        },
        frost: [1.4, 0, 12, 0.1] as [number, number, number, number],
        "body opacity": [0.18, 0, 0.75, 0.01] as [number, number, number, number],
      },
      Optics: {
        refraction: [1.0, 0, 1.3, 0.02] as [number, number, number, number],
        "refractive index": [1.5168, 1.33, 1.75, 0.005] as [number, number, number, number],
        bezel: [16, 8, 24, 1] as [number, number, number, number],
        thickness: [22, 10, 34, 1] as [number, number, number, number],
        dispersion: [0.62, 0, 1.0, 0.02] as [number, number, number, number],
      },
      "Light and shadow": {
        _collapsed: true,
        "light angle": [-125, -180, 180, 1] as [number, number, number, number],
        specular: [0.82, 0, 1, 0.02] as [number, number, number, number],
        "back bounce": [0.55, 0, 1, 0.02] as [number, number, number, number],
        shadow: [0.13, 0, 0.25, 0.01] as [number, number, number, number],
      },
      Motion: {
        feel: {
          type: "select" as const,
          options: [
            { value: "snappy", label: "Snappy" },
            { value: "smooth", label: "Smooth" },
            { value: "bouncy", label: "Bouncy" },
          ],
          default: "snappy",
        },
        response: [0.36, 0.2, 0.7, 0.02] as [number, number, number, number],
        bounce: [0.14, 0, 0.4, 0.02] as [number, number, number, number],
        elasticity: [1.0, 0, 1.5, 0.05] as [number, number, number, number],
        "merge radius": [22, 0, 36, 1] as [number, number, number, number],
        "interactive glow": true,
        "press compression": true,
      },
      Engine: {
        engine: {
          type: "select" as const,
          options: [
            // Auto names the engine it picked, so no separate readout is needed.
            { value: "auto", label: `Auto (${TIER_LABEL[resolvedTier]})` },
            { value: "html-in-canvas", label: "HTML in canvas" },
            { value: "svg-backdrop", label: "SVG backdrop" },
            { value: "svg-content", label: "Content path" },
            { value: "gpu-scene", label: "GPU scene (WebGL2)" },
            { value: "frost", label: "Frost" },
          ],
          default: "auto",
        },
        "proMotion 120Hz": false,
      },
      Icons: { _collapsed: true, ...iconsFolder(LAB_ICONS, iconFolderState) },
    },
    {
      id: "liquid-glass-material-lab",
      shortcuts: {
        "Scene.park loupe": { key: "p" },
        "Scene.fuse orb": { key: "m" },
      },
      onAction: (action) => {
        if (action === "export code") setExportOpen(true);
      },
    },
  );

  const d = ctrl.values;
  const variant = d.Material.variant as GlassVariant;
  const profile = d.Material.profile as GlassShapeProfile;
  const motionFeel = d.Motion.feel as GlassMotionPreset;
  const enginePref = d.Engine.engine as GlassEnginePreference;
  const backdrop = d.Scene.backdrop as LabBackdropId;
  const parkedLoupe = d.Scene["park loupe"];
  const fuseOrb = d.Scene["fuse orb"];
  const plasmaPaused = d.Scene["pause plasma"];

  // A new backdrop recenters the kit.
  const [prevBackdrop, setPrevBackdrop] = useState(backdrop);
  if (prevBackdrop !== backdrop) {
    setPrevBackdrop(backdrop);
    setDragPos({ x: 0, y: 0 });
    setLayoutVersion((v) => v + 1);
  }

  // URL overrides, read once on mount (shareable links and the verify scripts)
  const initializedQueryRef = useRef(false);
  const pendingUrlTintRef = useRef<{ tint: string; format: CssColorFormat | null } | null>(null);
  useEffect(() => {
    if (initializedQueryRef.current) return;
    initializedQueryRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const qEngine = params.get("engine");
    const qBackdrop = params.get("backdrop");
    const qVariant = params.get("variant");
    const qProfile = params.get("profile");
    const qPaused = params.get("paused");
    const qParked = params.get("parked");
    const qFused = params.get("fused");
    const qTint = params.get("tint");
    const qTintFormat = params.get("tintFormat");
    const qMotion = params.get("motion");
    const qProMotion = params.get("proMotion");

    if (
      qEngine === "auto" ||
      qEngine === "html-in-canvas" ||
      qEngine === "svg-backdrop" ||
      qEngine === "svg-content" ||
      qEngine === "gpu-scene" ||
      qEngine === "frost"
    ) {
      ctrl.setValue("Engine.engine", qEngine);
    }
    if (
      qBackdrop === "plasma" ||
      qBackdrop === "ribbon" ||
      qBackdrop === "feed" ||
      qBackdrop === "grid" ||
      qBackdrop === "split"
    ) {
      ctrl.setValue("Scene.backdrop", qBackdrop);
    }
    const validVariant =
      qVariant === "regular" || qVariant === "clear" || qVariant === "tinted" ? qVariant : null;
    if (validVariant) {
      ctrl.setValue("Material.variant", validVariant);
    }
    if (qProfile === "circle" || qProfile === "c2squircle" || qProfile === "squircle") {
      ctrl.setValue("Material.profile", qProfile);
    }
    if (qPaused === "1" || qPaused === "true") ctrl.setValue("Scene.pause plasma", true);
    if (qParked === "1" || qParked === "true") ctrl.setValue("Scene.park loupe", true);
    if (qFused === "1" || qFused === "true") ctrl.setValue("Scene.fuse orb", true);
    if (params.get("icons") === "gradient") setIconFixture(true);
    const validTintFormat = TINT_FORMATS.some((f) => f.value === qTintFormat)
      ? (qTintFormat as CssColorFormat)
      : null;
    const tint = qTint ? parseCssColor(qTint) : null;
    if (qTint && tint) {
      const written = cssColorFormat(qTint);
      const nextTint = isPickerFormat(written) ? qTint : formatCssColor(tint, "hex");
      const nextFormat = validTintFormat ?? written;
      ctrl.setValue("Material.tint", nextTint);
      if (nextFormat) ctrl.setValue("Material.tint format", nextFormat);
      // Preserve an explicit URL tint when the variant-reset effect applies the URL variant's other defaults.
      if (validVariant && validVariant !== "regular") {
        pendingUrlTintRef.current = { tint: nextTint, format: nextFormat };
      }
    } else if (validTintFormat) {
      ctrl.setValue("Material.tint format", validTintFormat);
    }
    if (qMotion === "snappy" || qMotion === "smooth" || qMotion === "bouncy") {
      ctrl.setValue("Motion.feel", qMotion);
    }
    if (qProMotion === "1" || qProMotion === "true") {
      ctrl.setValue("Engine.proMotion 120Hz", true);
    }
  }, [ctrl]);

  // The picker writes hex, OKLCH or Display P3; the format select covers every
  // CSS syntax. Choosing one of the picker's formats in either place updates the other.
  const tint = d.Material.tint;
  const tintFormat = d.Material["tint format"] as CssColorFormat;
  const pickerFormat = cssColorFormat(tint);
  const prevPickerFormatRef = useRef(pickerFormat);
  useEffect(() => {
    if (prevPickerFormatRef.current === pickerFormat) return;
    prevPickerFormatRef.current = pickerFormat;
    if (pickerFormat && pickerFormat !== tintFormat) ctrl.setValue("Material.tint format", pickerFormat);
  }, [pickerFormat, tintFormat, ctrl]);
  const prevTintFormatRef = useRef(tintFormat);
  useEffect(() => {
    if (prevTintFormatRef.current === tintFormat) return;
    prevTintFormatRef.current = tintFormat;
    const parsed = parseCssColor(tint);
    if (parsed && isPickerFormat(tintFormat) && pickerFormat !== tintFormat) {
      prevPickerFormatRef.current = tintFormat;
      ctrl.setValue("Material.tint", formatCssColor(parsed, tintFormat));
    }
  }, [tintFormat, tint, pickerFormat, ctrl]);
  const tintCss = useMemo(() => {
    if (pickerFormat === tintFormat) return tint;
    const parsed = parseCssColor(tint);
    return parsed ? formatCssColor(parsed, tintFormat) : tint;
  }, [tint, tintFormat, pickerFormat]);
  const pickerFormatRef = useRef(pickerFormat);
  pickerFormatRef.current = pickerFormat;

  // Changing the variant resets the settings tied to it
  const prevVariantRef = useRef<GlassVariant>(variant);
  useEffect(() => {
    if (prevVariantRef.current === variant) return;
    prevVariantRef.current = variant;
    const seed = GLASS_VARIANTS[variant];
    const keep = pickerFormatRef.current;
    const urlTint = pendingUrlTintRef.current;
    pendingUrlTintRef.current = null;
    ctrl.setValues({
      Material: {
        tint: urlTint ? urlTint.tint : formatCssColor(seed.tintColor, isPickerFormat(keep) ? keep : "hex"),
        ...(urlTint?.format ? { "tint format": urlTint.format } : {}),
        frost: seed.blur,
        "body opacity": seed.tintAlpha,
      },
      Optics: {
        dispersion: seed.loupeDispersion,
      },
      "Light and shadow": {
        "light angle": seed.lightAngleDeg,
        specular: seed.highlightColor.a,
        "back bounce": seed.backBounce,
        shadow: seed.shadowAlpha,
      },
    });
  }, [variant, ctrl]);

  // Changing the motion feel seeds the spring and elasticity sliders for that preset
  const prevMotionFeelRef = useRef<GlassMotionPreset>(motionFeel);
  useEffect(() => {
    if (prevMotionFeelRef.current === motionFeel) return;
    prevMotionFeelRef.current = motionFeel;
    const seed = GLASS_MOTION_PRESETS[motionFeel];
    ctrl.setValues({
      Motion: {
        response: seed.response,
        bounce: seed.bounce,
        elasticity: seed.elasticity,
      },
    });
  }, [motionFeel, ctrl]);

  // H hides every control (ignored while Export modal is open). P and M are DialKit shortcuts on the Scene toggles.
  const exportOpenRef = useRef(exportOpen);
  useEffect(() => {
    exportOpenRef.current = exportOpen;
  });
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (exportOpenRef.current || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLElement && t.isContentEditable)
      ) {
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "h") setCleanView((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Icons folder: picked icons and labels, memoised on their values so the tab bar keeps its layout
  // until something actually changes.
  const picked = readIcons(d.Icons, LAB_ICONS);
  const iconsKey = pickedIconsKey(picked);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- iconsKey is the value identity of `picked`
  const icons = useMemo(() => picked, [iconsKey]);
  useEffect(() => {
    setIconFolderState((s) => (s.switchLabels === icons.switchLabels ? s : { switchLabels: icons.switchLabels }));
  }, [icons.switchLabels]);
  const tabs = useMemo<readonly GlassTabItem[]>(
    () => (iconFixture ? FIXTURE_TABS : toTabItems(icons.tabs, icons.fillActiveIcons)),
    [icons, iconFixture],
  );
  // Each preview icon is what the exported code draws: descriptors through the components' icon slots, with
  // --lgw-icon-size / --lgw-icon-stroke set only where they differ from the component's own default.
  const iconStyle = useMemo(() => {
    const vars = (style: ReturnType<typeof slotStyle>) => iconCssVars(style) as CSSProperties | undefined;
    return {
      tabBar: vars(slotStyle("tabBar", icons, LAB_TAB_ICON_SIZE)),
      orb: vars(slotStyle("orb", icons, LAB_ORB_ICON_SIZE)),
      switch: vars(slotStyle("switch", icons, packageIconSize("switch"))),
      slider: vars(slotStyle("slider", icons, packageIconSize("slider"))),
    };
  }, [icons]);
  const desc = (choice: Parameters<typeof iconDescriptor>[0]) => iconDescriptor(choice) ?? undefined;
  const switchIcons = icons.switchLabels ? { onIcon: desc(icons.onIcon), offIcon: desc(icons.offIcon) } : {};
  const sliderIcons = { minIcon: desc(icons.minIcon), maxIcon: desc(icons.maxIcon) };
  const hasSwitchIcons = switchIcons.onIcon !== undefined || switchIcons.offIcon !== undefined;
  const hasSliderIcons = sliderIcons.minIcon !== undefined || sliderIcons.maxIcon !== undefined;

  const ior = d.Optics["refractive index"];
  const bezel = d.Optics.bezel;
  const thickness = d.Optics.thickness;
  const bodyOpacity = d.Material["body opacity"];
  const lightAngle = d["Light and shadow"]["light angle"];
  const specular = d["Light and shadow"].specular;
  const backBounce = d["Light and shadow"]["back bounce"];
  const shadowStrength = d["Light and shadow"].shadow;
  const pressCompression = d.Motion["press compression"];

  const opticsOverride = useMemo(
    () => ({
      ior,
      bezel,
      thickness,
      tintColor: tintCss,
      bodyOpacity,
      lightAngle,
      specular,
      backBounce,
      shadowStrength,
      pressCompression,
      edgeRingLight: variant !== "tinted" && backdrop !== "feed" && backdrop !== "grid",
    }),
    [
      ior,
      bezel,
      thickness,
      tintCss,
      bodyOpacity,
      lightAngle,
      specular,
      backBounce,
      shadowStrength,
      pressCompression,
      variant,
      backdrop,
    ],
  );

  const motionResponse = d.Motion.response;
  const motionBounce = d.Motion.bounce;
  const motionElasticity = d.Motion.elasticity;

  const motionConfig = useMemo(
    () => ({
      preset: motionFeel,
      response: motionResponse,
      bounce: motionBounce,
      elasticity: motionElasticity,
    }),
    [motionFeel, motionResponse, motionBounce, motionElasticity],
  );

  const exportConfig: ExportableLabConfig = {
    variant,
    profile,
    adaptiveContrast: d.Material["adaptive contrast"],
    tintColor: tintCss,
    frost: d.Material.frost,
    bodyOpacity,
    refraction: d.Optics.refraction,
    ior,
    bezel,
    thickness,
    loupeDispersion: d.Optics.dispersion,
    lightAngle,
    specular,
    backBounce,
    shadowStrength,
    mergeRadius: d.Motion["merge radius"],
    fuseOrb,
    interactiveGlow: d.Motion["interactive glow"],
    pressCompression,
    motionPreset: motionFeel,
    motionResponse,
    motionBounce,
    motionElasticity,
    engine: enginePref,
    icons,
  };

  const centeredKit = backdrop === "plasma" || backdrop === "ribbon";

  const onDragStart = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: dragPos.x,
      originY: dragPos.y,
    };
  };

  const onDragMove = (e: PointerEvent<HTMLButtonElement>) => {
    const dr = dragRef.current;
    if (!dr.active || dr.pointerId !== e.pointerId) return;
    setDragPos({
      x: dr.originX + (e.clientX - dr.startX),
      y: dr.originY + (e.clientY - dr.startY),
    });
    setLayoutVersion((v) => v + 1);
  };

  const onDragEnd = (e: PointerEvent<HTMLButtonElement>) => {
    const dr = dragRef.current;
    if (!dr.active || dr.pointerId !== e.pointerId) return;
    dr.active = false;
  };

  const onDragKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 40 : 10;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = delta[e.key];
    if (!move) return;
    e.preventDefault();
    setDragPos((p) => ({ x: p.x + move[0], y: p.y + move[1] }));
    setLayoutVersion((v) => v + 1);
  };

  const activeTabLabel = tabs.find((t) => t.id === activeTab)?.label ?? "Home";

  return (
    <div
      data-lab-engine={resolvedTier}
      data-lab-backdrop={backdrop}
      data-lab-contrast={diag?.legibility ? diag.legibility.worstContrast.toFixed(2) : ""}
    >
      <GlassStage
        engine={enginePref}
        proMotion120Hz={d.Engine["proMotion 120Hz"]}
        variant={variant}
        shapeProfile={profile}
        refraction={d.Optics.refraction}
        dispersion={d.Optics.dispersion}
        frost={d.Material.frost}
        interactive={d.Motion["interactive glow"]}
        adaptiveContrast={d.Material["adaptive contrast"]}
        motion={motionConfig}
        optics={opticsOverride}
        continuousScene={backdrop === "plasma" && !plasmaPaused}
        sceneKey={`${backdrop}-${plasmaPaused ? "p" : "r"}`}
        layoutVersion={layoutVersion}
        sceneClassName={`lab-scene-bg--${backdrop}`}
        onTierChange={setResolvedTier}
      >
        {backdrop === "plasma" && <LiquidPlasmaBackdrop paused={plasmaPaused} />}
        {backdrop === "ribbon" && <TwistedRibbonBackdrop />}
        {backdrop === "feed" && (
          <DaylightFeedBackdrop activeLabel={activeTabLabel} repeat={benchFeed ? 10 : 1} />
        )}
        {backdrop === "grid" && <OpticsGridBackdrop />}
        {backdrop === "split" && <SplitPolarityBackdrop />}

        <GlassStage.Chrome>
          <div
            className={`lab-chrome-dock${centeredKit ? " lab-chrome-dock--centered" : ""}`}
            style={
              centeredKit
                ? {
                    transform: `translate3d(calc(-50% + ${dragPos.x}px), ${dragPos.y}px, 0)`,
                  }
                : undefined
            }
          >
            {centeredKit && !cleanView && (
              <button
                type="button"
                className="lab-drag-handle"
                aria-label="Move the glass. Drag, or use the arrow keys."
                title="Drag to move the glass"
                onPointerDown={onDragStart}
                onPointerMove={onDragMove}
                onPointerUp={onDragEnd}
                onPointerCancel={onDragEnd}
                onKeyDown={onDragKey}
              >
                <GripIcon size={14} />
              </button>
            )}

            {benchFeed && (
              <div className="lab-bench-row" data-lab-bench="feed">
                {BENCH_BUTTONS.map((label) => (
                  <GlassButton key={label} size="sm">
                    {label}
                  </GlassButton>
                ))}
              </div>
            )}

            {benchFusion && (
              <GlassContainer
                id="fusion-bench"
                mergeRadius={d.Motion["merge radius"]}
                style={{ gap: "4px" }}
              >
                {FUSION_BENCH_BUTTONS.map((label) => (
                  <GlassButton key={label} size="sm">
                    {label}
                  </GlassButton>
                ))}
              </GlassContainer>
            )}

            <GlassContainer id="nav" mergeRadius={d.Motion["merge radius"]}>
              <GlassTabBar
                items={tabs}
                value={activeTab}
                onChange={(next) => {
                  if (parkedLoupe) ctrl.setValue("Scene.park loupe", false);
                  setActiveTab(next);
                }}
                parkedLoupe={parkedLoupe}
                onDiagnostics={setDiag}
                style={iconFixture ? undefined : iconStyle.tabBar}
              />
              <GlassOrb
                merged={fuseOrb}
                onClick={() => ctrl.setValue("Scene.fuse orb", !fuseOrb)}
                aria-label={fuseOrb ? "Detach search orb" : "Fuse search orb with tab bar"}
                title="Fuse with the tab bar (M)"
                icon={iconFixture ? FIXTURE_SEARCH : desc(icons.orbIcon)}
                style={iconFixture ? undefined : iconStyle.orb}
              />
            </GlassContainer>

            <div className="lab-chrome-controls">
              <GlassSwitch
                checked={switchChecked}
                onCheckedChange={setSwitchChecked}
                aria-label="Demo switch"
                onIcon={iconFixture ? FIXTURE_CHECK : switchIcons.onIcon}
                offIcon={iconFixture ? FIXTURE_CROSS : switchIcons.offIcon}
                style={iconFixture || !hasSwitchIcons ? undefined : iconStyle.switch}
              />
              <GlassSlider
                value={sliderValue}
                onValueChange={setSliderValue}
                aria-label="Demo slider"
                minIcon={iconFixture ? FIXTURE_QUIET : sliderIcons.minIcon}
                maxIcon={iconFixture ? FIXTURE_LOUD : sliderIcons.maxIcon}
                onMaxIconClick={iconFixture ? () => {} : undefined}
                style={iconFixture || !hasSliderIcons ? undefined : iconStyle.slider}
              />
            </div>
          </div>
        </GlassStage.Chrome>
      </GlassStage>

      <nav className="lab-bar" aria-label="Lab">
        {cleanView ? (
          <button
            type="button"
            className="lab-bar__btn"
            onClick={() => setCleanView(false)}
            aria-keyshortcuts="H"
          >
            Show controls <span className="lab-bar__key">H</span>
          </button>
        ) : (
          <>
            <Link href="/" className="lab-bar__btn">
              <ArrowLeftIcon size={14} />
              Liquid Glass
            </Link>
            <button
              type="button"
              className="lab-bar__btn"
              onClick={() => setCleanView(true)}
              aria-keyshortcuts="H"
            >
              Hide controls <span className="lab-bar__key">H</span>
            </button>
          </>
        )}
      </nav>

      {!cleanView && (
        <p className="lab-credit">
          Controls by{" "}
          <a href="https://dialkit.dev" target="_blank" rel="noreferrer">
            DialKit
          </a>{" "}
          from{" "}
          <a href="https://github.com/joshpuckett/dialkit" target="_blank" rel="noreferrer">
            Josh Puckett
          </a>
        </p>
      )}

      {!cleanView && (
        <DialRoot
          key={isWide ? "wide" : "narrow"}
          position="top-right"
          defaultOpen={isWide}
          theme="dark"
          productionEnabled
        />
      )}

      <CopyCodeDrawer
        open={exportOpen}
        config={exportConfig}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}

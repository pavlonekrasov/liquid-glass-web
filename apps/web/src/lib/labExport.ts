// Builds what the lab's Export dialog copies: the tuned material as TSX or JSX, and a prompt for a coding agent.
// Pure string building, so the package's contract tests run it in Node and type-check what it writes.

import type {
  GlassEnginePreference,
  GlassMotionPreset,
  GlassShapeProfile,
  GlassVariant,
} from "@pavlonekrasov/liquid-glass-web";
import { DEFAULT_PICKED_ICONS, catalogIcon, type PickedIcons } from "./iconCatalog";
import { IconCode, iconStyleProp, jsxString, packageIconSize, slotStyle } from "./iconExport";

export interface ExportableLabConfig {
  variant: GlassVariant;
  profile: GlassShapeProfile;
  adaptiveContrast: boolean;
  tintColor: string;
  frost: number;
  bodyOpacity: number;
  refraction: number;
  ior: number;
  bezel: number;
  thickness: number;
  loupeDispersion: number;
  lightAngle: number;
  specular: number;
  backBounce: number;
  shadowStrength: number;
  mergeRadius: number;
  fuseOrb: boolean;
  interactiveGlow: boolean;
  pressCompression: boolean;
  motionPreset?: GlassMotionPreset;
  motionResponse?: number;
  motionBounce?: number;
  motionElasticity?: number;
  engine: GlassEnginePreference;
  /** The icons the lab shows (its Icons folder). Omitted: the lab's defaults. */
  icons?: PickedIcons;
}

/** The lab draws tab icons at 20 px (the package's compact tab bar default is 17 px); the orb's default is 20. */
export const LAB_TAB_ICON_SIZE = 20;
export const LAB_ORB_ICON_SIZE = 20;

/** The icons the lab shows before anything is picked. */
export function defaultLabIcons(): PickedIcons {
  return DEFAULT_PICKED_ICONS;
}

/** "material": only the tuned glass, for the user's own controls. "scene": the lab's tab bar, orb, switch and slider. */
export type ExportScope = "material" | "scene";
export type ExportLanguage = "tsx" | "jsx";
export type ExportFormat = ExportLanguage | "prompt";

export const PACKAGE_NAME = "@pavlonekrasov/liquid-glass-web";
export const SKILL_SOURCE = "pavlonekrasov/liquid-glass-web";

/** Per-stage limits of the Tier 0 engine (MAX_HIC_SURFACES, MAX_HIC_LOUPES). The contract test keeps them in sync. */
export const GLASS_BUDGET = { surfaces: 8, lenses: 4 } as const;

export function exportFilename(scope: ExportScope, format: ExportFormat): string {
  if (format === "prompt") return "prompt.md";
  return `${scope === "material" ? "GlassLayer" : "Example"}.${format}`;
}

/** Per-variant optics defaults matching GLASS_VARIANTS in presets.ts (verified by lab-export-contract). */
const VARIANT_DEFAULTS: Readonly<
  Record<
    GlassVariant,
    {
      readonly tintHex: string;
      readonly bodyOpacity: number;
      readonly lightAngle: number;
      readonly specular: number;
      readonly backBounce: number;
      readonly shadowStrength: number;
    }
  >
> = {
  regular: {
    tintHex: "#0e121c",
    bodyOpacity: 0.18,
    lightAngle: -125,
    specular: 0.82,
    backBounce: 0.55,
    shadowStrength: 0.13,
  },
  clear: {
    tintHex: "#0e121c",
    bodyOpacity: 0.06,
    lightAngle: -120,
    specular: 0.84,
    backBounce: 0.58,
    shadowStrength: 0.12,
  },
  tinted: {
    tintHex: "#fafbfe",
    bodyOpacity: 0.45,
    lightAngle: -95,
    specular: 0.86,
    backBounce: 0.48,
    shadowStrength: 0.09,
  },
};

/** Formats a fixed-decimal number without emitting "-0.0" or "-0.00". */
function fmtFixed(value: number, digits: number): string {
  const s = value.toFixed(digits);
  return Number(s) === 0 ? (0).toFixed(digits) : s;
}

/** Rounds to an integer without emitting "-0". */
function fmtInt(value: number): number {
  const n = Math.round(value);
  return n === 0 ? 0 : n;
}

/** The variant's default hex tint is left out; any other color or CSS syntax is exported as written. */
function isDefaultTint(tint: string, variant: GlassVariant): boolean {
  const trimmed = tint.trim().toLowerCase();
  if (!trimmed) return true;
  const def = VARIANT_DEFAULTS[variant].tintHex;
  return trimmed === def || trimmed === `${def}ff`;
}

/** Optics keys that differ from the chosen variant's defaults, as `key: value,` lines. */
function opticsLines(c: ExportableLabConfig): string[] {
  const def = VARIANT_DEFAULTS[c.variant] ?? VARIANT_DEFAULTS.regular;
  const lines: string[] = [];
  if (fmtFixed(c.ior, 4) !== "1.5168") lines.push(`ior: ${fmtFixed(c.ior, 4)},`);
  // Whole-number sliders are rounded so float noise never reaches the file.
  const bezel = fmtInt(c.bezel);
  const thickness = fmtInt(c.thickness);
  const lightAngle = fmtInt(c.lightAngle);
  if (bezel !== 16) lines.push(`bezel: ${bezel},`);
  if (thickness !== 22) lines.push(`thickness: ${thickness},`);
  // JSON.stringify escapes any quote or backslash, so the string literal always parses.
  if (!isDefaultTint(c.tintColor, c.variant)) {
    lines.push(`tintColor: ${JSON.stringify(c.tintColor.trim())},`);
  }
  if (fmtFixed(c.bodyOpacity, 2) !== fmtFixed(def.bodyOpacity, 2)) {
    lines.push(`bodyOpacity: ${fmtFixed(c.bodyOpacity, 2)},`);
  }
  if (lightAngle !== def.lightAngle) lines.push(`lightAngle: ${lightAngle},`);
  if (fmtFixed(c.specular, 2) !== fmtFixed(def.specular, 2)) {
    lines.push(`specular: ${fmtFixed(c.specular, 2)},`);
  }
  if (fmtFixed(c.backBounce, 2) !== fmtFixed(def.backBounce, 2)) {
    lines.push(`backBounce: ${fmtFixed(c.backBounce, 2)},`);
  }
  if (fmtFixed(c.shadowStrength, 2) !== fmtFixed(def.shadowStrength, 2)) {
    lines.push(`shadowStrength: ${fmtFixed(c.shadowStrength, 2)},`);
  }
  // resolveGlassConfig defaults pressCompression to interactiveGlow; emit whenever they differ.
  if (c.pressCompression !== c.interactiveGlow) {
    lines.push(`pressCompression: ${c.pressCompression},`);
  }
  return lines;
}

/** Per-preset SwiftUI motion defaults matching GLASS_MOTION_PRESETS in motion.ts. */
const MOTION_PRESET_DEFAULTS: Readonly<
  Record<
    GlassMotionPreset,
    { readonly response: number; readonly bounce: number; readonly elasticity: number }
  >
> = {
  snappy: { response: 0.36, bounce: 0.14, elasticity: 1.0 },
  smooth: { response: 0.44, bounce: 0.0, elasticity: 0.6 },
  bouncy: { response: 0.42, bounce: 0.28, elasticity: 1.35 },
};

/** Motion keys that differ from the chosen SwiftUI preset's defaults, as `key: value,` lines. */
function motionLines(c: ExportableLabConfig): string[] {
  const preset: GlassMotionPreset = c.motionPreset ?? "snappy";
  const seed = MOTION_PRESET_DEFAULTS[preset] ?? MOTION_PRESET_DEFAULTS.snappy;
  const response = c.motionResponse ?? seed.response;
  const bounce = c.motionBounce ?? seed.bounce;
  const elasticity = c.motionElasticity ?? seed.elasticity;
  const lines: string[] = [];

  if (preset !== "snappy") lines.push(`preset: "${preset}",`);
  if (fmtFixed(response, 2) !== fmtFixed(seed.response, 2)) {
    lines.push(`response: ${fmtFixed(response, 2)},`);
  }
  if (fmtFixed(bounce, 2) !== fmtFixed(seed.bounce, 2)) {
    lines.push(`bounce: ${fmtFixed(bounce, 2)},`);
  }
  if (fmtFixed(elasticity, 2) !== fmtFixed(seed.elasticity, 2)) {
    lines.push(`elasticity: ${fmtFixed(elasticity, 2)},`);
  }
  return lines;
}

/** The `const glass = { ... };` declaration both scopes and the prompt share. */
function glassDecl(c: ExportableLabConfig, ts: boolean, exported: boolean): string {
  const motion = motionLines(c);
  const motionBlock = motion.length
    ? `\n  motion: {\n${motion.map((line) => `    ${line}`).join("\n")}\n  },`
    : "";
  const optics = opticsLines(c);
  const opticsBlock = optics.length
    ? `\n  optics: {\n${optics.map((line) => `    ${line}`).join("\n")}\n  },`
    : "";
  return `${exported ? "export " : ""}const glass${ts ? ": GlassMaterialProps" : ""} = {
  variant: "${c.variant}",
  shapeProfile: "${c.profile}",
  refraction: ${fmtFixed(c.refraction, 2)},
  dispersion: ${fmtFixed(c.loupeDispersion, 2)},
  frost: ${fmtFixed(c.frost, 1)},
  interactive: ${c.interactiveGlow},
  adaptiveContrast: ${c.adaptiveContrast},${motionBlock}${opticsBlock}
};`;
}

const MATERIAL_COMMENT = `/**
 * The material tuned in the Liquid Glass Lab. Put it on <GlassStage> and every
 * glass component inside inherits it; a prop set on one component overrides it there.
 */`;

/** The viewport layer the chrome sits in. Shared by both scopes so they position chrome the same way. */
function overlayDecl(ts: boolean): string {
  return `/**
 * <GlassStage.Chrome> has no layout of its own: on most engines it would follow the
 * page content. This layer pins it to the viewport. The HTML-in-canvas engine already
 * draws chrome in a viewport-sized layer, so there the layer is absolute, not fixed.
 */
function overlayStyle(tier${ts ? ": ResolvedGlassTier | null" : ""})${ts ? ": CSSProperties" : ""} {
  return {
    position: tier === "html-in-canvas" ? "absolute" : "fixed",
    inset: 0,
    zIndex: 60,
    pointerEvents: "none",
  };
}`;
}

function materialCode(c: ExportableLabConfig, ts: boolean): string {
  const imports = [
    `"use client";`,
    ``,
    `import { useState } from "react";`,
    ...(ts ? [`import type { CSSProperties, ReactNode } from "react";`] : []),
    `import { GlassStage } from "${PACKAGE_NAME}";`,
    ...(ts ? [`import type { GlassMaterialProps, ResolvedGlassTier } from "${PACKAGE_NAME}";`] : []),
    `import "${PACKAGE_NAME}/styles.css";`,
  ].join("\n");

  const propsDecl = ts
    ? `

interface GlassLayerProps {
  /** Scrollable page content the glass refracts. Keep it solid, not glass. */
  children: ReactNode;
  /** Floating glass controls (GlassTabBar, GlassOrb, GlassButton, GlassSurface), each placed with position: absolute. */
  chrome: ReactNode;
}`
    : "";

  return `${imports}

${MATERIAL_COMMENT}
${glassDecl(c, ts, false)}

${overlayDecl(ts)}${propsDecl}

/**
 * Place each control in the layer with position: absolute, for example:
 *
 * <GlassLayer
 *   chrome={
 *     <GlassSurface radius={24} style={{ position: "absolute", bottom: 24, left: "50%", translate: "-50% 0" }}>
 *       …
 *     </GlassSurface>
 *   }
 * >
 *   <YourPage />
 * </GlassLayer>
 */
export function GlassLayer({ children, chrome }${ts ? ": GlassLayerProps" : ""}) {
  const [tier, setTier] = useState${ts ? "<ResolvedGlassTier | null>" : ""}(null);

  return (
    <GlassStage engine="${c.engine}" {...glass} onTierChange={setTier}>
      {children}
      <GlassStage.Chrome>
        <div style={overlayStyle(tier)}>{chrome}</div>
      </GlassStage.Chrome>
    </GlassStage>
  );
}
`;
}

function sceneCode(c: ExportableLabConfig, ts: boolean): string {
  const icons = c.icons ?? DEFAULT_PICKED_ICONS;
  const code = new IconCode(ts);

  const tabLines = icons.tabs.map((tab) => {
    const icon = code.expr(tab.icon);
    const filled = icons.fillActiveIcons ? code.expr(tab.icon, { filled: true }) : null;
    const slots = `${icon ? `, icon: ${icon}` : ""}${filled && filled !== icon ? `, activeIcon: ${filled}` : ""}`;
    return `  { id: ${JSON.stringify(tab.id)}, label: ${JSON.stringify(tab.label)}${slots} },`;
  });
  const tabsDecl = `const tabs${ts ? ": readonly GlassTabItem[]" : ""} = [\n${tabLines.join("\n")}\n];`;

  const tabBarStyle = iconStyleProp(slotStyle("tabBar", icons, LAB_TAB_ICON_SIZE), ts);
  const orbIcon = code.expr(icons.orbIcon);
  const orbStyle = orbIcon ? iconStyleProp(slotStyle("orb", icons, LAB_ORB_ICON_SIZE), ts) : "";
  const onIcon = icons.switchLabels ? code.expr(icons.onIcon) : null;
  const offIcon = icons.switchLabels ? code.expr(icons.offIcon) : null;
  const switchSlots = `${onIcon ? ` onIcon={${onIcon}}` : ""}${offIcon ? ` offIcon={${offIcon}}` : ""}`;
  const switchStyle = switchSlots ? iconStyleProp(slotStyle("switch", icons, packageIconSize("switch")), ts) : "";
  const minIcon = code.expr(icons.minIcon);
  const maxIcon = code.expr(icons.maxIcon);
  const sliderSlots = `${minIcon ? ` minIcon={${minIcon}}` : ""}${maxIcon ? ` maxIcon={${maxIcon}}` : ""}`;
  const sliderStyle = sliderSlots ? iconStyleProp(slotStyle("slider", icons, packageIconSize("slider")), ts) : "";

  const iconsImport = code.importLine();
  const imports = [
    `"use client";`,
    ``,
    `import { useState } from "react";`,
    ...(ts ? [`import type { CSSProperties, ReactNode } from "react";`] : []),
    `import {`,
    `  GlassStage,`,
    `  GlassContainer,`,
    `  GlassTabBar,`,
    `  GlassOrb,`,
    `  GlassSwitch,`,
    `  GlassSlider,`,
    `} from "${PACKAGE_NAME}";`,
    ...(ts
      ? [`import type { GlassMaterialProps, GlassTabItem, ResolvedGlassTier } from "${PACKAGE_NAME}";`]
      : []),
    ...(iconsImport ? [iconsImport] : []),
    `import "${PACKAGE_NAME}/styles.css";`,
  ].join("\n");
  const customIcons = code.declarations();

  const css = ts ? ": CSSProperties" : "";
  const layoutDecl = `/** Centers the controls at the bottom of the viewport, clear of the home indicator. */
const dockStyle${css} = {
  position: "absolute",
  left: "50%",
  bottom: "max(24px, env(safe-area-inset-bottom))",
  translate: "-50% 0",
  width: "max-content",
  maxWidth: "calc(100vw - 32px)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
};

const rowStyle${css} = { display: "flex", alignItems: "center", gap: 16 };`;

  const propsDecl = ts
    ? `

interface ExampleProps {
  /** Scrollable page content that the glass chrome refracts. */
  children: ReactNode;
}`
    : "";

  const state = (type: string) => (ts ? `<${type}>` : "");
  // The lab's orb has no name field: name it after its pack icon.
  const orbName = (icons.orbIcon.kind === "catalog" && catalogIcon(icons.orbIcon.id)?.label) || "Main action";

  return `${imports}
${customIcons ? `\n${customIcons}\n` : ""}
${MATERIAL_COMMENT}
${glassDecl(c, ts, false)}

${tabsDecl}

${overlayDecl(ts)}

${layoutDecl}${propsDecl}

export function Example({ children }${ts ? ": ExampleProps" : ""}) {
  const [tier, setTier] = useState${state("ResolvedGlassTier | null")}(null);
  const [activeTab, setActiveTab] = useState${state("string")}(${JSON.stringify(icons.tabs[0]?.id ?? "home")});
  const [orbFused, setOrbFused] = useState${state("boolean")}(${c.fuseOrb});
  const [enabled, setEnabled] = useState${state("boolean")}(true);
  const [level, setLevel] = useState${state("number")}(0.5);

  return (
    <GlassStage engine="${c.engine}" {...glass} onTierChange={setTier}>
      {children}

      <GlassStage.Chrome>
        <div style={overlayStyle(tier)}>
          <div style={dockStyle}>
            <GlassContainer id="nav" mergeRadius={${Math.round(c.mergeRadius)}}>
              <GlassTabBar items={tabs} value={activeTab} onChange={setActiveTab}${tabBarStyle} />
              <GlassOrb
                merged={orbFused}
                onClick={() => setOrbFused((v) => !v)}
                aria-label=${jsxString(orbName)}${orbIcon ? `
                icon={${orbIcon}}` : ""}${orbStyle ? `
               ${orbStyle}` : ""}
              />
            </GlassContainer>

            <div style={rowStyle}>
              <GlassSwitch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled"${switchSlots}${switchStyle} />
              <GlassSlider value={level} onValueChange={setLevel} aria-label="Level"${sliderSlots}${sliderStyle} />
            </div>
          </div>
        </div>
      </GlassStage.Chrome>
    </GlassStage>
  );
}
`;
}

export function generateLabCode(
  c: ExportableLabConfig,
  language: ExportLanguage = "tsx",
  scope: ExportScope = "material",
): string {
  const ts = language === "tsx";
  return scope === "material" ? materialCode(c, ts) : sceneCode(c, ts);
}

/** A note on the chosen variant, so the agent places it over the right kind of content. */
function variantNote(variant: GlassVariant): string {
  if (variant === "clear") {
    return `This material uses the "clear" variant, which is meant for glass over photos and video. Where that media is bright, add a dark layer of about 35% opacity to the media itself, under the glass, so labels stay legible. If the glass will sit over text-heavy content instead, tell me, because "regular" suits that better.`;
  }
  if (variant === "tinted") {
    return `This material uses the "tinted" variant: more frost, for glass over dense, light typography.`;
  }
  return `This material uses the "regular" variant, which suits glass over mixed scrolling content.`;
}

/** Articulates deliberate off-default tuning and contrast trade-offs so the agent preserves them. */
function tunedNotes(c: ExportableLabConfig): string {
  const notes: string[] = [];

  if (!c.adaptiveContrast) {
    notes.push(
      `I turned \`adaptiveContrast\` off in the lab, which locks the foreground color and turns off the automatic contrast scrim. Keep it off only over a uniform background where labels hold at least 4.5:1 contrast; if mixed light and dark content scrolls behind the glass, tell me and turn it back on.`,
    );
  } else if (!isDefaultTint(c.tintColor, c.variant)) {
    notes.push(
      `Because \`adaptiveContrast\` is on, CSS/SVG tiers swap the body tint to neutral dark or light as the backdrop changes so labels stay legible. The custom \`tintColor\` will show fully on the HTML-in-canvas tier and whenever \`adaptiveContrast\` is off.`,
    );
  }

  if (c.profile === "c2squircle") {
    notes.push(`Uses the "c2squircle" bezel curve for tighter shoulders than the default circular edge.`);
  } else if (c.profile === "squircle") {
    notes.push(`Uses the "squircle" bezel curve for a flatter edge shoulder than the default circular edge.`);
  }

  if (Number(fmtFixed(c.refraction, 2)) === 0) {
    notes.push(`Refraction is set to 0 intentionally: frosted glass with rim highlights and no lens bending.`);
  }

  const frostVal = Number(fmtFixed(c.frost, 1));
  if (frostVal === 0) {
    notes.push(`Frost is set to 0 intentionally: crisp, unblurred content behind the glass.`);
  } else if (frostVal >= 8) {
    notes.push(`Frost is dialed high (${fmtFixed(c.frost, 1)} px) to calm busy content behind the glass; keep it rather than lowering it.`);
  }

  if (Number(fmtFixed(c.loupeDispersion, 2)) === 0) {
    notes.push(`Dispersion is set to 0 intentionally: lifted lenses refract without rainbow edge fringes.`);
  }

  if (!c.interactiveGlow && !c.pressCompression) {
    notes.push(`Interactive touch glow and press compression are turned off intentionally for a calm, non-reactive surface.`);
  } else if (!c.interactiveGlow) {
    notes.push(`Touch-point glow is turned off (\`interactive: false\`) for a calmer surface while keeping tactile press compression on.`);
  } else if (!c.pressCompression) {
    notes.push(`Press compression is turned off intentionally (\`pressCompression: false\`) while keeping the touch-point highlight on.`);
  }

  const preset: GlassMotionPreset = c.motionPreset ?? "snappy";
  const motionSeed = MOTION_PRESET_DEFAULTS[preset] ?? MOTION_PRESET_DEFAULTS.snappy;
  const response = c.motionResponse ?? motionSeed.response;
  const bounce = c.motionBounce ?? motionSeed.bounce;
  const elasticity = c.motionElasticity ?? motionSeed.elasticity;
  const customTiming =
    fmtFixed(response, 2) !== fmtFixed(motionSeed.response, 2) ||
    fmtFixed(bounce, 2) !== fmtFixed(motionSeed.bounce, 2);

  if (preset === "smooth") {
    notes.push(
      `Motion uses the "smooth" feel (calm settling with no overshoot on pointer release${customTiming ? `, tuned to response ${fmtFixed(response, 2)} s and bounce ${fmtFixed(bounce, 2)}` : ""}).`,
    );
  } else if (preset === "bouncy") {
    notes.push(
      `Motion uses the "bouncy" feel (livelier spring rebound on pointer drag, lens lift and orb merging${customTiming ? `, tuned to response ${fmtFixed(response, 2)} s and bounce ${fmtFixed(bounce, 2)}` : ""}; keyboard navigation stays crisp with no bounce).`,
    );
  } else if (customTiming) {
    notes.push(
      `Spring timing is tuned (response ${fmtFixed(response, 2)} s, bounce ${fmtFixed(bounce, 2)}) while keyboard navigation stays crisp without bounce.`,
    );
  }

  if (Number(fmtFixed(elasticity, 2)) === 0) {
    notes.push(`Elasticity is set to 0 intentionally: glass surfaces stay rigid without gelatinous pull or drag stretch.`);
  } else if (fmtFixed(elasticity, 2) !== fmtFixed(motionSeed.elasticity, 2)) {
    notes.push(`Gelatinous stretch and press-pull elasticity is tuned to ${fmtFixed(elasticity, 2)}.`);
  }

  if (notes.length === 0) return "";
  return `\nTuned choices to preserve:\n\n${notes.map((n) => `- ${n}`).join("\n")}\n`;
}

function engineNote(engine: GlassEnginePreference): string {
  if (engine === "auto") return "";
  return `\nThe lab was forcing the \`${engine}\` engine for testing. Use \`engine="auto"\` so every browser gets its fastest working engine, unless I ask you to force one.\n`;
}

function placementSection(c: ExportableLabConfig, scope: ExportScope): string {
  const mergeR = fmtInt(c.mergeRadius);

  if (scope === "material") {
    const mergeBullet =
      mergeR > 0
        ? `- Controls that sit next to each other go in one \`GlassContainer\` so they share one fused shape. Give it an \`id\` and \`mergeRadius={${mergeR}}\`.`
        : `- Keep adjacent controls as separate surfaces (liquid merging is turned off at \`mergeRadius={0}\`; omit \`GlassContainer\` or pass \`mergeRadius={0}\`).`;

    return `## 4. Where the glass goes

Apply the material to the floating controls this app already has. Don't invent new ones. Replace each control's own background, border, shadow and blur with the glass component that fits it:

- A tab bar becomes \`GlassTabBar\`. Keep the app's own sections, labels and icons, and connect \`value\` and \`onChange\` to the router.
- A floating icon button becomes \`GlassOrb\` or \`GlassButton\`, with an \`aria-label\`.
- A toolbar, floating panel, popover or menu becomes \`GlassSurface\` (set \`radius\` to match its current corners).
${mergeBullet}
- Where content scrolls under a bar, add \`GlassScrollEdge\` at that edge so the content fades under it.

If the app has no floating controls yet, stop and ask me which ones to make before you add any.`;
  }

  const orbBullet =
    mergeR > 0
      ? `- Use the orb for the app's search or main action. \`merged\` pulls it into the tab bar so they fuse; in the lab it ${c.fuseOrb ? "started fused" : "started apart"}.`
      : `- Use the orb for the app's search or main action. Liquid merging is turned off (\`mergeRadius={0}\`), so the orb stays separate from the tab bar instead of fusing.`;

  return `## 4. What to build

Rebuild the app's main navigation as this composition inside the \`GlassLayer\` from step 3, using the app's real sections and actions:

\`\`\`tsx
const dock: CSSProperties = {
  position: "absolute",
  left: "50%",
  bottom: "max(24px, env(safe-area-inset-bottom))",
  translate: "-50% 0",
  width: "max-content",
  maxWidth: "calc(100vw - 32px)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
};

<GlassLayer
  chrome={
    <div style={dock}>
      <GlassContainer id="nav" mergeRadius={${mergeR}}>
        <GlassTabBar items={sections} value={current} onChange={navigate} />
        <GlassOrb merged={searchOpen} onClick={toggleSearch} aria-label="Search" icon={lgwSearch} />
      </GlassContainer>
      <GlassSwitch checked={on} onCheckedChange={setOn} aria-label="…" />
      <GlassSlider value={level} onValueChange={setLevel} aria-label="…" />
    </div>
  }
>
  {pageContent}
</GlassLayer>
\`\`\`

- \`GlassTabBar\` items come from the app's routes, not placeholder tabs. Keep its labels and icons, and connect \`value\` and \`onChange\` to the router.
- Icons are descriptors drawn in \`currentColor\`, so they follow the glass's adaptive text colour: the matching ones from \`${PACKAGE_NAME}/icons\` (\`lgwHome\`, \`lgwHomeFilled\` as a tab's \`activeIcon\`, \`lgwSearch\`, …), or the app's own SVG as \`{ kind: "svg", svg }\`.
${orbBullet}
- Add \`GlassSwitch\` and \`GlassSlider\` only where the app has a real setting for them, and leave them out otherwise. Their thumbs turn to glass only while pressed or dragged, which is intended.
- Where content scrolls under the bar, add \`GlassScrollEdge\` at that edge.`;
}

export function generateLabPrompt(c: ExportableLabConfig, scope: ExportScope = "material"): string {
  const goal =
    scope === "material"
      ? "Add Liquid Glass to this project's floating controls with the material below."
      : "Rebuild this project's main navigation in Liquid Glass with the material and composition below.";

  return `${goal} Work it into the app as it is: keep its structure, routing, styling system and naming, and change only what the glass needs.

## 1. Read the project first

- Find the framework and the root layout or entry module, and the floating controls the app already has (tab bar, toolbar, nav bar, floating buttons, popovers).
- If the \`liquid-glass-web\` agent skill is available, read it and follow it. If it isn't, suggest I install it with \`npx skills add ${SKILL_SOURCE}\`, and work from this prompt meanwhile.
- If it is unclear which elements should become glass, ask me before you change them.

## 2. Install

- Add \`${PACKAGE_NAME}\` with the project's package manager. It needs React 18+ and \`motion\`; npm, pnpm and bun install \`motion\` automatically, but with Yarn add it too.
- Import \`${PACKAGE_NAME}/styles.css\` once, in the root layout or entry module. Never copy or rewrite its CSS.
- With server rendering (Next.js App Router, Remix, Astro), add this to \`<head>\` so Chromium picks its engine before first paint (import it from \`${PACKAGE_NAME}/core\` so Server Components pull zero client JS):
  \`<script dangerouslySetInnerHTML={{ __html: CHROMIUM_REFRACT_INIT_SCRIPT }} />\`, with \`CHROMIUM_REFRACT_INIT_SCRIPT\` imported from \`${PACKAGE_NAME}/core\`.
- The glass components are client components. In the Next.js App Router, put them in a file that starts with \`"use client"\`.

## 3. The material

Use these values as they are; I tuned them by eye. Put \`glass\` on \`<GlassStage>\` and every glass component inside inherits it. Declare it in the same client component as the stage, not exported from a \`"use client"\` file, because a Server Component can't read values from one.

\`\`\`tsx
"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { GlassStage } from "${PACKAGE_NAME}";
import type { GlassMaterialProps, ResolvedGlassTier } from "${PACKAGE_NAME}";

${glassDecl(c, true, false)}

export function GlassLayer({ children, chrome }: { children: ReactNode; chrome: ReactNode }) {
  const [tier, setTier] = useState<ResolvedGlassTier | null>(null);

  return (
    <GlassStage engine="auto" {...glass} onTierChange={setTier}>
      {children}
      <GlassStage.Chrome>
        <div
          style={{
            position: tier === "html-in-canvas" ? "absolute" : "fixed",
            inset: 0,
            zIndex: 60,
            pointerEvents: "none",
          }}
        >
          {chrome}
        </div>
      </GlassStage.Chrome>
    </GlassStage>
  );
}
\`\`\`

How the stage lays out, which is easy to get wrong:

- Wrap the content that scrolls under the glass, once per screen. Glass goes only inside \`<GlassStage.Chrome>\`.
- \`<GlassStage.Chrome>\` must be a direct child of \`<GlassStage>\`. Inside a fragment, a wrapper element or another component, the stage treats it as page content.
- \`<GlassStage.Chrome>\` has no layout of its own; on most engines it would sit after the page content. The layer above pins it to the viewport: \`fixed\` normally, \`absolute\` on the HTML-in-canvas engine, which already draws chrome in a viewport-sized layer. Keep that switch.
- Place each control inside the layer with \`position: absolute\`. To center one, use \`left: 50%\` with \`translate: -50% 0\`, not \`transform\`: \`GlassOrb\` and \`GlassButton\` set \`transform\` themselves while they animate.

${variantNote(c.variant)}
${tunedNotes(c)}${engineNote(c.engine)}
${placementSection(c, scope)}

## 5. Rules

- Glass is the control layer. Page backgrounds, articles, cards, list items and table rows stay solid. Never place glass on top of glass.
- Use glass for a few key controls. On the fastest engine a stage draws at most ${GLASS_BUDGET.surfaces} glass surfaces and leaves any more out without a warning. Only ${GLASS_BUDGET.lenses} of them get a moving lens (each \`GlassTabBar\`, \`GlassSwitch\` and \`GlassSlider\` has one), so a fifth such control loses its lens.
- Don't add backgrounds, borders, shadows or \`backdrop-filter\` to glass components, and don't imitate the library with \`backdrop-filter: blur()\`. To change the body color, use \`optics.tintColor\` and \`optics.bodyOpacity\`. Leave spring motion to the library: don't wrap glass controls in competing \`transform\` transitions or animate layout properties (\`width\`, \`height\`, \`top\`, \`left\`) around them. Keep surrounding motion to GPU-composited \`transform\` and \`opacity\`.
- ${
    c.adaptiveContrast
      ? `Keep controls at least 44×44 px, give icon-only controls an \`aria-label\`, preserve visible keyboard focus rings (\`:focus-visible\`), and keep \`adaptiveContrast\` on wherever mixed content scrolls behind the glass.`
      : `Keep controls at least 44×44 px, give icon-only controls an \`aria-label\`, preserve visible keyboard focus rings (\`:focus-visible\`), and verify labels hold at least 4.5:1 contrast since \`adaptiveContrast\` is turned off.`
  }
- Don't override the library's styles for reduced motion, reduced transparency, increased contrast or forced colors.

## 6. When you're done

- The project builds and type-checks, and there are no new console errors.
- In the browser, the glass matches this tuned material and refracts the content scrolling beneath it, every control works with a mouse, touch and the keyboard with visible \`:focus-visible\` states, and \`prefers-reduced-motion\` tones motion down without breaking interactions.
- Tell me which elements you turned into glass, which you left solid and why, and any trade-offs or places you couldn't decide.
`;
}

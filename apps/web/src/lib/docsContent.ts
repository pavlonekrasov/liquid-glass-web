import type { ResolvedGlassTier } from "@pavlonekrasov/liquid-glass-web";
import { GITHUB_URL, NPM_URL, PACKAGE_VERSION, SITE_URL } from "./github";

export interface DocSectionLink {
  readonly id: string;
  readonly num: string;
  readonly label: string;
  readonly group: "Engine" | "Toolkit" | "Reference";
  readonly note: string;
}

export const DOC_SECTIONS: readonly DocSectionLink[] = [
  {
    id: "overview",
    num: "01",
    label: "Overview",
    group: "Engine",
    note: "Live optics, motion, and adaptive contrast.",
  },
  {
    id: "install",
    num: "02",
    label: "Installation",
    group: "Engine",
    note: "Package setup, peer dependency, and agent skill.",
  },
  {
    id: "stage",
    num: "03",
    label: "Stage & Surface",
    group: "Engine",
    note: "GlassStage, GlassContainer, and GlassSurface.",
  },
  {
    id: "controls",
    num: "04",
    label: "Controls",
    group: "Toolkit",
    note: "Tab bar, orb, button, switch, slider, scroll edge.",
  },
  {
    id: "lab",
    num: "05",
    label: "Material Lab",
    group: "Toolkit",
    note: "Tune every optical slider live and export code.",
  },
  {
    id: "engines",
    num: "06",
    label: "How it renders",
    group: "Reference",
    note: "Automatic 4-tier rendering across every browser.",
  },
  {
    id: "api",
    num: "07",
    label: "Props & Defaults",
    group: "Reference",
    note: "Shared material props and motion presets.",
  },
  {
    id: "accessibility",
    num: "08",
    label: "Accessibility",
    group: "Reference",
    note: "WCAG AA contrast, keyboard navigation, and reduced motion.",
  },
];

export type PackageManagerId = "npm" | "pnpm" | "yarn" | "bun";

export const INSTALL_COMMANDS: Record<PackageManagerId, string> = {
  npm: "npm install @pavlonekrasov/liquid-glass-web",
  pnpm: "pnpm add @pavlonekrasov/liquid-glass-web",
  yarn: "yarn add @pavlonekrasov/liquid-glass-web motion",
  bun: "bun add @pavlonekrasov/liquid-glass-web",
};

export const AGENT_SKILL_CMD = "npx skills add pavlonekrasov/liquid-glass-web";

export const LAYOUT_SNIPPET = `import { CHROMIUM_REFRACT_INIT_SCRIPT } from "@pavlonekrasov/liquid-glass-web/core";
import "@pavlonekrasov/liquid-glass-web/styles.css";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: CHROMIUM_REFRACT_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}`;

export const CORE_SNIPPET = `import {
  resolveGlassConfig,
  GLASS_SPRINGS,
  polySmin,
} from "@pavlonekrasov/liquid-glass-web/core";

const material = resolveGlassConfig({
  variant: "regular",
  shapeProfile: "circle",
  refraction: 1.0,
  dispersion: 0.62,
});

// Pure math entrypoints run in Node, Workers, or Server Components.
const bridge = polySmin(1.5, 1.5, 22);`;

export function buildQuickStartSnippet(
  variant: string,
  orbMerged: boolean,
  motionPreset: string,
): { code: string; highlightLines: number[] } {
  const lines = [
    `import {`,
    `  GlassStage, GlassContainer, GlassTabBar,`,
    `  GlassOrb, GlassSwitch, GlassSlider,`,
    `} from "@pavlonekrasov/liquid-glass-web";`,
    `import "@pavlonekrasov/liquid-glass-web/styles.css";`,
    ``,
    `export function NavigationShell() {`,
    `  return (`,
    `    <GlassStage`,
    `      engine="auto"`,
    `      variant="${variant}"`,
    `      motion={{ preset: "${motionPreset}" }}`,
    `    >`,
    `      <PageContent />`,
    ``,
    `      <GlassStage.Chrome>`,
    `        <GlassContainer id="nav" mergeRadius={22}>`,
    `          <GlassTabBar items={tabs} value={tab} onChange={setTab} />`,
    `          <GlassOrb merged={${orbMerged}} onClick={toggleMerge} aria-label="Search">`,
    `            <SearchIcon />`,
    `          </GlassOrb>`,
    `        </GlassContainer>`,
    `        <GlassSwitch checked={on} onCheckedChange={setOn} aria-label="Enabled" />`,
    `        <GlassSlider value={level} onValueChange={setLevel} aria-label="Level" />`,
    `      </GlassStage.Chrome>`,
    `    </GlassStage>`,
    `  );`,
    `}`,
  ];
  const highlightLines: number[] = [];
  if (variant !== "regular") highlightLines.push(11);
  if (motionPreset !== "snappy") highlightLines.push(12);
  if (orbMerged) highlightLines.push(19);
  return { code: lines.join("\n"), highlightLines };
}

export interface ComponentEntry {
  readonly name: string;
  readonly layer: "Primitive" | "Control";
  readonly role: string;
  readonly summary: string;
  readonly keyProps: string;
}

export const COMPONENT_ENTRIES: readonly ComponentEntry[] = [
  {
    name: "GlassStage",
    layer: "Primitive",
    role: "Scene host",
    summary:
      "Wraps scrollable page content and GlassStage.Chrome so every browser refracts what sits behind floating controls.",
    keyProps: "engine, variant, fullscreen, proMotion120Hz, onTierChange",
  },
  {
    name: "GlassContainer",
    layer: "Primitive",
    role: "Fusion group",
    summary:
      "Groups up to 8 sibling shapes so nearby controls melt into one continuous surface within mergeRadius.",
    keyProps: "id, mergeRadius",
  },
  {
    name: "GlassSurface",
    layer: "Primitive",
    role: "Base surface",
    summary:
      "Refracting body for custom toolbars, bars, and popovers with configurable corner radius and bezel curve.",
    keyProps: "radius, variant, shapeProfile, applyScrim, optics",
  },
  {
    name: "GlassTabBar",
    layer: "Control",
    role: "Tabs",
    summary:
      "Floating tab bar with a draggable lifting lens pill, flick momentum, and scroll-adaptive WCAG AA text contrast.",
    keyProps: 'items, value, onChange, size ("compact" | "icons" | "text"), activePill',
  },
  {
    name: "GlassOrb",
    layer: "Control",
    role: "Circular action",
    summary:
      "Round action button that docks into or detaches from a sibling bar inside GlassContainer.",
    keyProps: 'merged, mergeOffsetPx, size ("sm" | "md" | "lg")',
  },
  {
    name: "GlassButton",
    layer: "Control",
    role: "Action button",
    summary:
      "Pill button with a 44 px minimum target, press compression, and elastic drag yield.",
    keyProps: 'size ("sm" | "md" | "lg"), variant, interactive',
  },
  {
    name: "GlassSwitch",
    layer: "Control",
    role: "Switch",
    summary:
      "Solid pill thumb at rest that lifts into a refracting glass droplet while pressed or dragged.",
    keyProps: "checked, onCheckedChange, disabled, aria-label",
  },
  {
    name: "GlassSlider",
    layer: "Control",
    role: "Slider",
    summary:
      "Range track whose thumb stays crisp at rest and lifts into a refracting bead as you scrub.",
    keyProps: "value, onValueChange, min, max, step, disabled",
  },
  {
    name: "GlassScrollEdge",
    layer: "Control",
    role: "Scroll fade",
    summary:
      "Progressive top or bottom blur-and-tint fade where page content scrolls under floating bars.",
    keyProps: 'position ("bottom" | "top"), height, tintColor, alwaysVisible',
  },
];

export interface PropRow {
  readonly prop: string;
  readonly values: string;
  readonly defaultValue: string;
  readonly description: string;
}

export const MATERIAL_PROPS: readonly PropRow[] = [
  {
    prop: "variant",
    values: '"regular" | "clear" | "tinted"',
    defaultValue: '"regular"',
    description:
      "Balances see-through refraction and frost. Use clear over rich photos or video; tinted over bright text.",
  },
  {
    prop: "shapeProfile",
    values: '"circle" | "c2squircle" | "squircle"',
    defaultValue: '"circle"',
    description:
      "Controls the bezel shoulder curvature. Circle stays distortion-free at every edge; c2squircle gives a tighter shoulder.",
  },
  {
    prop: "refraction",
    values: "0 .. 1.3",
    defaultValue: "1.0",
    description:
      "How strongly the glass edge bends the backdrop behind it. Lower toward 0.5 for quieter secondary surfaces.",
  },
  {
    prop: "dispersion",
    values: "0 .. 1.0",
    defaultValue: "0.62",
    description:
      "Subtle rainbow prism spread on lifted lenses and droplets. Resting bars stay crisp and dispersion-free.",
  },
  {
    prop: "frost",
    values: "0 .. 16 (px)",
    defaultValue: "1.4",
    description:
      "Soft diffusion behind the glass. Keeps busy backgrounds calm without washing out edge refraction.",
  },
  {
    prop: "interactive",
    values: "boolean",
    defaultValue: "true",
    description:
      "Enables pointer illumination, press compression, and elastic yield on touch or mouse input.",
  },
  {
    prop: "adaptiveContrast",
    values: "boolean",
    defaultValue: "true",
    description:
      "Monitors the brightness behind glass and flips text polarity with a soft scrim to hold 4.5:1 WCAG AA.",
  },
  {
    prop: "motion",
    values: '{ preset?, response?, bounce?, elasticity? }',
    defaultValue: '"snappy"',
    description:
      'Tunes spring feel ("snappy" | "smooth" | "bouncy") and drag elasticity across a stage or individual control.',
  },
  {
    prop: "engine",
    values: '"auto" | "html-in-canvas" | "svg-backdrop" | "svg-content" | "gpu-scene" | "frost"',
    defaultValue: '"auto"',
    description:
      "Picks the fastest verified rendering path per browser. Override to test a specific tier or opt into gpu-scene.",
  },
];

export type TierCell = "used" | "fallback" | "no" | "asked";

export const ENGINE_BROWSERS: readonly {
  readonly name: string;
  readonly tier: ResolvedGlassTier;
}[] = [
  { name: "Chrome 157+", tier: "html-in-canvas" },
  { name: "Chromium", tier: "svg-backdrop" },
  { name: "Safari / iOS", tier: "svg-content" },
  { name: "Firefox", tier: "svg-content" },
];

export const ENGINE_CELL_LABELS: Record<TierCell, string> = {
  used: "Used",
  fallback: "Fallback",
  no: "No",
  asked: "When asked",
};

export const ENGINE_TIERS: readonly {
  readonly tier: ResolvedGlassTier;
  readonly index: string;
  readonly name: string;
  readonly summary: string;
  readonly cells: readonly [TierCell, TierCell, TierCell, TierCell];
}[] = [
  {
    tier: "html-in-canvas",
    index: "0",
    name: "HTML in canvas",
    summary: "Full-stage WebGL refraction, prism lenses, and multi-shape liquid fusion.",
    cells: ["used", "no", "no", "no"],
  },
  {
    tier: "svg-backdrop",
    index: "1",
    name: "SVG backdrop",
    summary: "Live page refraction with consistent Display-P3 color and fused container shapes.",
    cells: ["fallback", "used", "no", "no"],
  },
  {
    tier: "svg-content",
    index: "2",
    name: "Content path",
    summary: "Shared WebGL2 scene refraction in a background worker with idle-zero redraws.",
    cells: ["fallback", "fallback", "used", "used"],
  },
  {
    tier: "frost",
    index: "3",
    name: "Frost",
    summary: "High-contrast solid surface for reduced transparency, more contrast, or forced colors.",
    cells: ["asked", "asked", "asked", "asked"],
  },
];

export const VARIANT_GUIDE = [
  {
    id: "regular" as const,
    name: "Regular",
    look: "Light frost with clear bent edges",
    bestFor: "Navigation bars, floating toolbars, and mixed scrolling pages.",
  },
  {
    id: "clear" as const,
    name: "Clear",
    look: "Minimal frost, maximum see-through refraction",
    bestFor: "Rich photos, video, or dark scenes. Dim bright media beneath it so labels stay crisp.",
  },
  {
    id: "tinted" as const,
    name: "Tinted",
    look: "Heavier frost and stronger body fill",
    bestFor: "Dense daylight typography or high-contrast reading pages.",
  },
];

export const ACCESSIBILITY_PILLARS = [
  {
    title: "Keyboard & semantics",
    body: "Real HTML buttons, tabs, switches, and range sliders with roving focus, arrow-key navigation, and 44 × 44 px minimum targets.",
  },
  {
    title: "Automatic contrast",
    body: "Samples what scrolls beneath floating glass and switches between light and dark foreground colors to hold 4.5:1 WCAG AA legibility.",
  },
  {
    title: "System preferences",
    body: "Reduced motion swaps spring bounce for calm fades. Reduced transparency, increased contrast, and forced colors switch cleanly to solid surfaces.",
  },
];

export function buildLlmsTxt(): string {
  return [
    `# liquid-glass-web`,
    ``,
    `> Apple's Liquid Glass material engine for the web: React primitives and controls that bend light behind your UI, fuse nearby shapes, adapt text contrast, and work across every major browser.`,
    ``,
    `- Version: ${PACKAGE_VERSION}`,
    `- Documentation: ${SITE_URL}/`,
    `- Material Lab (interactive optical tuner & code export): ${SITE_URL}/lab`,
    `- Full Markdown reference: ${SITE_URL}/llms-full.txt`,
    `- GitHub: ${GITHUB_URL}`,
    `- npm: ${NPM_URL}`,
    ``,
    `## Install`,
    ``,
    "```bash",
    INSTALL_COMMANDS.npm,
    AGENT_SKILL_CMD,
    "```",
    ``,
    `## Primitives & Controls`,
    ``,
    ...COMPONENT_ENTRIES.map((c) => `- **${c.name}** (${c.layer}): ${c.summary}`),
    ``,
    `## Browser Engines (engine="auto")`,
    ``,
    ...ENGINE_TIERS.map((t) => `- **Tier ${t.index} — ${t.name}** (\`${t.tier}\`): ${t.summary}`),
    ``,
    `## Key Rules`,
    ``,
    `- Import \`@pavlonekrasov/liquid-glass-web/styles.css\` once at the root.`,
    `- In SSR apps (Next.js App Router, Remix), inject \`CHROMIUM_REFRACT_INIT_SCRIPT\` from \`@pavlonekrasov/liquid-glass-web/core\` into \`<head>\`.`,
    `- Place floating controls in \`<GlassStage.Chrome>\` as a direct child of \`<GlassStage>\`.`,
    `- Reserve glass for the functional control layer (bars, toolbars, floating controls), never content cards or stacked glass-on-glass.`,
    `- Stay within the stage budget: up to 8 glass surfaces, 4 lifted lenses, and 3 fusion groups per \`<GlassStage>\`.`,
    ``,
  ].join("\n");
}

export function buildLlmsFullTxt(): string {
  const quick = buildQuickStartSnippet("regular", false, "snappy").code;
  return [
    buildLlmsTxt().trimEnd(),
    ``,
    `---`,
    ``,
    `## Quick Start`,
    ``,
    "```tsx",
    quick,
    "```",
    ``,
    `## SSR Head Script (Next.js App Router)`,
    ``,
    "```tsx",
    LAYOUT_SNIPPET,
    "```",
    ``,
    `## Pure Core Entrypoint (\`@pavlonekrasov/liquid-glass-web/core\`)`,
    ``,
    "```ts",
    CORE_SNIPPET,
    "```",
    ``,
    `## Shared Material Props`,
    ``,
    `| Prop | Values | Default | Description |`,
    `| --- | --- | --- | --- |`,
    ...MATERIAL_PROPS.map(
      (p) => `| \`${p.prop}\` | \`${p.values}\` | \`${p.defaultValue}\` | ${p.description} |`,
    ),
    ``,
    `## Variants`,
    ``,
    ...VARIANT_GUIDE.map((v) => `- **${v.name}** (\`"${v.id}"\`): ${v.look}. Best for: ${v.bestFor}`),
    ``,
    `## Accessibility`,
    ``,
    ...ACCESSIBILITY_PILLARS.map((a) => `- **${a.title}:** ${a.body}`),
    ``,
    `## Material Lab`,
    ``,
    `Visit ${SITE_URL}/lab to tune refraction, bezel curvature, frost, body tint (Hex, RGB, HSL, OKLCH, Display P3), lighting angle, and spring presets live over five optical backdrops, then export copy-ready TSX, JSX, or an agent prompt.`,
    ``,
  ].join("\n");
}

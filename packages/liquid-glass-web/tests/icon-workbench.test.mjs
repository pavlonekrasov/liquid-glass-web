import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { svgXssPayloads } from "./fixtures/svg-xss.mjs";
import { allResolvedToDist, compileSnippetsAgainstDist, jsxParseErrors } from "./helpers/compile-snippets.mjs";

// Phase I-0 on the public site: Icons.tsx draws from the ./icons pack with byte-identical output, the DialKit
// "Icons" folder covers every icon slot, uploads are sanitised before they reach the page, and the lab's
// exported scene shows (and compiles with) the icons the lab shows. Needs `pnpm build:pkg` (site code
// imports the package by name, which resolves to dist/).

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers/web-src-loader.mjs")));

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, "../../../apps/web/src");
const fixture = JSON.parse(readFileSync(path.join(here, "fixtures/site-icons-ssr.json"), "utf8"));
const Icons = await import("../../../apps/web/src/components/Icons.tsx");
const catalog = await import("../../../apps/web/src/lib/iconCatalog.ts");
const dials = await import("../../../apps/web/src/components/iconDials.tsx");
const iconExport = await import("../../../apps/web/src/lib/iconExport.ts");
const lab = await import("../../../apps/web/src/lib/labExport.ts");
// By package name, so the test holds the same module instance the site code imports (dist/icons).
const pack = await import("@pavlonekrasov/liquid-glass-web/icons");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

const SITE_ONLY = new Set(["GitHubIcon", "SlidersIcon"]);
const silenceFilledWarning = (fn) => {
  const original = console.error;
  console.error = (...args) => (String(args[0]).includes("non-boolean attribute") ? undefined : original(...args));
  try {
    return fn();
  } finally {
    console.error = original;
  }
};

test("Icons.tsx renders byte-identical markup to feat/icon-slots for every icon and prop mix", () => {
  const names = Object.keys(Icons).filter((k) => typeof Icons[k] === "function").sort();
  assert.deepEqual(names, Object.keys(fixture.markup).sort());
  silenceFilledWarning(() => {
    for (const name of names) {
      fixture.props.forEach((props, i) => {
        assert.equal(renderToStaticMarkup(createElement(Icons[name], props)), fixture.markup[name][i], `${name} ${JSON.stringify(props)}`);
      });
    }
  });
});

test("one source of truth: no pack geometry is written in Icons.tsx or iconCatalog.ts", () => {
  const sources = ["components/Icons.tsx", "lib/iconCatalog.ts"].map((f) => readFileSync(path.join(webSrc, f), "utf8"));
  for (const [name, icon] of Object.entries(pack)) {
    for (const [, value] of icon.svg.matchAll(/ (?:d|points)="([^"]{12,})"/g)) {
      for (const src of sources) assert.equal(src.includes(value), false, `${name} path data is duplicated in site code`);
    }
  }
  const iconsSrc = sources[0];
  assert.match(iconsSrc, /from "@pavlonekrasov\/liquid-glass-web\/icons"/);
  // Only the site-only icons keep hand-written drawings.
  const handDrawn = [...iconsSrc.matchAll(/export function (\w+Icon)\([^)]*\) \{\s+return \(\s+<svg/g)].map((m) => m[1]);
  assert.deepEqual(handDrawn.sort(), [...SITE_ONLY].sort());
});

test("every pack icon is the site's drawing: same root and children as the Icons.tsx component", () => {
  for (const icon of catalog.ICON_CATALOG) {
    assert.equal(pack[icon.exportName], icon.icon, icon.id);
    const site = fixture.markup[icon.component][0];
    const inner = site.replace(/^<svg [^>]*>/, "").replace(/<\/svg>$/, "");
    assert.equal(icon.icon.svg.replace(/^<svg [^>]*>/, "").replace(/<\/svg>$/, ""), inner, icon.id);
    if (catalog.isFillable(icon)) {
      assert.equal(pack[icon.filledExportName], icon.filledIcon, `${icon.id} filled`);
      const filled = fixture.markup[icon.component][2].replace(/^<svg [^>]*>/, "").replace(/<\/svg>$/, "");
      assert.equal(icon.filledIcon.svg.replace(/^<svg [^>]*>/, "").replace(/<\/svg>$/, ""), filled, `${icon.id} filled`);
    }
  }
  const packNames = new Set(Object.keys(pack));
  const used = new Set(catalog.ICON_CATALOG.flatMap((i) => [i.exportName, i.filledExportName].filter(Boolean)));
  assert.deepEqual([...used].sort(), [...packNames].sort(), "the catalog offers every pack icon");
});

test("DialKit thumbnails are byte-identical, so values people already picked still resolve", () => {
  const now = Object.fromEntries(catalog.ICON_IMAGE_OPTIONS.map((o) => [o.label, o.value]));
  assert.deepEqual(now, fixture.thumbnails);
});

const svgDataUrl = (svg, base64 = true) =>
  base64 ? `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}` : `data:image/svg+xml,${encodeURIComponent(svg)}`;
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const fallback = { kind: "catalog", id: "search" };

test("uploads: SVG goes through sanitizeSvgMarkup (64 KB cap), raster becomes a mask, anything else falls back", () => {
  const ok = '<svg viewBox="0 0 24 24"><path d="M2 2h20v20z" onclick="x()"/><script>alert(1)</script></svg>';
  for (const b64 of [true, false]) {
    const choice = catalog.resolveIconChoice(svgDataUrl(ok, b64), fallback);
    assert.equal(choice.kind, "svg");
    assert.equal(choice.svg, '<svg viewBox="0 0 24 24"><path d="M2 2h20v20z"></path></svg>');
  }
  // UTF-8 survives base64 decoding.
  assert.match(catalog.resolveIconChoice(svgDataUrl('<svg viewBox="0 0 1 1"><title>Café ✓</title></svg>'), fallback).svg, /Café ✓/);
  for (const payload of svgXssPayloads()) {
    const choice = catalog.resolveIconChoice(svgDataUrl(payload), fallback);
    if (choice.kind === "svg") {
      const kept = choice.svg.replace(/ xmlns(?::xlink)?="[^"]*"/g, "");
      assert.doesNotMatch(kept, /<script|<foreignObject|<image|<use|<style|\son\w+=|javascript:|https?:/i, payload);
    } else {
      assert.deepEqual(choice, fallback, payload);
    }
  }
  const huge = `<svg viewBox="0 0 24 24"><path d="${"M1 1L2 2".repeat(9000)}"/></svg>`;
  assert.ok(huge.length > 64 * 1024);
  assert.deepEqual(catalog.resolveIconChoice(svgDataUrl(huge), fallback), fallback, "an SVG over 64 KB is refused");
  assert.deepEqual(catalog.resolveIconChoice(svgDataUrl("<div>not an svg</div>"), fallback), fallback);
  assert.deepEqual(catalog.resolveIconChoice(png, fallback), { kind: "mask", src: png });
  for (const bad of ["javascript:alert(1)", "http://example.com/a.png", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png;base64,AAA) ; x"]) {
    assert.deepEqual(catalog.resolveIconChoice(bad, fallback), fallback, bad);
  }
  assert.deepEqual(catalog.resolveIconChoice(catalog.NONE_IMAGE_OPTION.value, fallback), { kind: "none" });
  assert.deepEqual(catalog.resolveIconChoice(catalog.iconThumbnailUrl(catalog.catalogIcon("home")), fallback), { kind: "catalog", id: "home" });
});

test("a picked icon becomes the descriptor the package draws", () => {
  assert.equal(catalog.iconDescriptor({ kind: "catalog", id: "home" }), pack.lgwHome);
  assert.equal(catalog.iconDescriptor({ kind: "catalog", id: "home" }, { filled: true }), pack.lgwHomeFilled);
  assert.equal(catalog.iconDescriptor({ kind: "catalog", id: "search" }, { filled: true }), pack.lgwSearch, "no filled search");
  assert.deepEqual(catalog.iconDescriptor({ kind: "svg", svg: "<svg></svg>" }), { kind: "svg", svg: "<svg></svg>" });
  assert.deepEqual(catalog.iconDescriptor({ kind: "mask", src: png }), { kind: "mask", src: png });
  assert.equal(catalog.iconDescriptor({ kind: "none" }), null);
});

const SIZE = (d) => [d, 12, 28, 1];
const STROKE = [1.9, 1.25, 2.5, 0.05];

test("the Icons folder has a control for every icon slot, plus icon size and stroke", () => {
  const tabBar = dials.iconsFolder({ tabs: 4, size: 17 });
  assert.deepEqual(tabBar["icon size"], SIZE(17));
  assert.deepEqual(tabBar.stroke, STROKE);
  assert.equal(tabBar["fill active tab"], true);
  assert.equal(tabBar["Tab 4"].icon.type, "image");
  assert.equal(tabBar["Tab 4"].label.type, "text");

  const orb = dials.iconsFolder({ orb: "named", size: 18 });
  assert.equal(orb.Orb.icon.type, "image");
  assert.equal(orb.Orb.label.type, "text");
  assert.deepEqual(orb["icon size"], SIZE(18));

  const button = dials.iconsFolder({ button: true, size: 17 });
  for (const key of ["leading icon", "trailing icon"]) {
    assert.equal(button.Button[key].type, "image");
    assert.deepEqual(button.Button[key].options[0], catalog.NONE_IMAGE_OPTION, `${key}: "None" comes first`);
    assert.equal(button.Button[key].default, catalog.NONE_IMAGE_OPTION.value);
  }
  assert.equal(button.Button["icon only"], false);
  assert.equal(button.Button["accessible name"], undefined, "hidden until icon only is on");
  const iconOnly = dials.iconsFolder({ button: true, size: 17 }, { iconOnly: true });
  assert.equal(iconOnly.Button["accessible name"].type, "text");

  const slider = dials.iconsFolder({ slider: true, size: 17 });
  for (const key of ["min icon", "max icon"]) assert.equal(slider.Slider[key].default, catalog.NONE_IMAGE_OPTION.value);

  const sw = dials.iconsFolder({ switch: true, size: 12 });
  assert.equal(sw.Switch["on/off labels"], false, "HIG: off by default (decision § 5.2)");
  assert.equal(sw.Switch["on icon"], undefined);
  const labelled = dials.iconsFolder({ switch: true, size: 12 }, { switchLabels: true });
  assert.equal(labelled.Switch["on icon"].type, "image");
  assert.equal(labelled.Switch["off icon"].type, "image");
});

test("readIcons maps the folder back, defaults first, and size/stroke at their defaults mean 'unchanged'", () => {
  const spec = { tabs: 4, orb: "icon", button: true, slider: true, switch: true, size: 20 };
  const empty = dials.readIcons(undefined, spec);
  assert.deepEqual(empty.tabs.map((t) => t.icon), catalog.DEFAULT_DEMO_TABS.map((t) => t.icon));
  assert.equal(empty.fillActiveIcons, true);
  assert.deepEqual(empty.orbIcon, { kind: "catalog", id: "search" });
  assert.deepEqual([empty.leadingIcon, empty.trailingIcon, empty.minIcon, empty.maxIcon], Array(4).fill({ kind: "none" }));
  assert.equal(empty.switchLabels, false);
  assert.equal(empty.size, null);
  assert.equal(empty.stroke, null);

  const home = catalog.iconThumbnailUrl(catalog.catalogIcon("home"));
  const picked = dials.readIcons(
    {
      "icon size": 24,
      stroke: 2.2,
      Button: { "leading icon": home, "trailing icon": catalog.NONE_IMAGE_OPTION.value, "icon only": true, "accessible name": " Go home " },
      Slider: { "min icon": png, "max icon": "javascript:alert(1)" },
      Switch: { "on/off labels": true },
    },
    spec,
  );
  assert.equal(picked.size, 24);
  assert.equal(picked.stroke, 2.2);
  assert.deepEqual(picked.leadingIcon, { kind: "catalog", id: "home" });
  assert.deepEqual(picked.trailingIcon, { kind: "none" });
  assert.equal(picked.iconOnly, true);
  assert.equal(picked.buttonLabel, "Go home");
  assert.deepEqual(picked.minIcon, { kind: "mask", src: png });
  assert.deepEqual(picked.maxIcon, { kind: "none" }, "unsafe values fall back to the slot default");
  assert.equal(picked.switchLabels, true);
  assert.deepEqual(picked.onIcon, { kind: "catalog", id: "check" });
  assert.deepEqual(picked.offIcon, { kind: "catalog", id: "close" });
  assert.equal(dials.readIcons({ "icon size": 20, stroke: 1.9 }, spec).size, null);
  assert.notEqual(dials.pickedIconsKey(picked), dials.pickedIconsKey(empty));
});

test("tab items carry descriptors: icon, plus activeIcon only for fillable icons with fill on", () => {
  const tabs = dials.toTabItems(catalog.DEFAULT_DEMO_TABS, true);
  assert.deepEqual(
    tabs.map((t) => [t.id, t.label, t.icon, t.activeIcon]),
    [
      ["home", "Home", pack.lgwHome, pack.lgwHomeFilled],
      ["search", "Search", pack.lgwSearch, undefined],
      ["saved", "Saved", pack.lgwHeart, pack.lgwHeartFilled],
      ["library", "Library", pack.lgwLayers, pack.lgwLayersFilled],
    ],
  );
  assert.ok(dials.toTabItems(catalog.DEFAULT_DEMO_TABS, false).every((t) => t.activeIcon === undefined));
});

test("icon size and stroke become CSS custom properties only where they differ from the package default", () => {
  const { slotStyle, iconCssVars, packageIconSize } = iconExport;
  assert.equal(packageIconSize("tabBar", { tabSize: "compact" }), 17);
  assert.equal(packageIconSize("tabBar", { tabSize: "icons" }), 20);
  assert.equal(packageIconSize("orb"), 20);
  assert.deepEqual([15, 17, 19], ["sm", "md", "lg"].map((s) => packageIconSize("button", { buttonSize: s })));
  assert.equal(packageIconSize("slider"), 17);
  assert.equal(packageIconSize("switch"), 12);
  // The lab draws tab icons at 20 px: that pins the tab bar, not the orb (20 is its default).
  assert.deepEqual(slotStyle("tabBar", { size: null, stroke: null }, 20, { tabSize: "compact" }), { size: 20, stroke: null });
  assert.deepEqual(slotStyle("orb", { size: null, stroke: null }, 20), { size: null, stroke: null });
  assert.deepEqual(slotStyle("switch", { size: 24, stroke: 2.2 }, 12), { size: 24, stroke: 2.2 });
  assert.equal(iconCssVars({ size: null, stroke: null }), undefined);
  assert.deepEqual(iconCssVars({ size: 20, stroke: 2.25 }), { "--lgw-icon-size": "20px", "--lgw-icon-stroke": "2.25" });
});

/** The lab with every icon slot filled in a different way. */
function labIconVariants() {
  const base = lab.defaultLabIcons();
  const svgUpload = catalog.resolveIconChoice(svgDataUrl('<svg viewBox="0 0 24 24"><title>a `tick` ${x} \\ "q"</title><path d="M4 12l5 5L20 6"/></svg>'), fallback);
  assert.equal(svgUpload.kind, "svg");
  const bigPng = `data:image/png;base64,${"A".repeat(70 * 1024)}`;
  return [
    ["default", base],
    ["no-fill", { ...base, fillActiveIcons: false }],
    ["every-icon", { ...base, tabs: base.tabs.map((t, i) => ({ ...t, icon: { kind: "catalog", id: catalog.ICON_CATALOG[(i * 5) % catalog.ICON_CATALOG.length].id } })), orbIcon: { kind: "catalog", id: "star" } }],
    ["uploads", { ...base, tabs: base.tabs.map((t, i) => ({ ...t, icon: i % 2 ? { kind: "mask", src: png } : svgUpload })), orbIcon: { kind: "mask", src: bigPng } }],
    ["slots", { ...base, minIcon: { kind: "catalog", id: "moon" }, maxIcon: svgUpload, switchLabels: true, onIcon: { kind: "catalog", id: "check" }, offIcon: { kind: "mask", src: png } }],
    ["sized", { ...base, size: 24, stroke: 2.2, minIcon: { kind: "catalog", id: "sun" } }],
    ["labels", { ...base, tabs: base.tabs.map((t) => ({ ...t, label: `${t.label} "q" \\ \`b\` \${x}` })) }],
  ];
}

const labDefaults = {
  variant: "regular",
  profile: "circle",
  adaptiveContrast: true,
  tintColor: "#0e121c",
  frost: 1.4,
  bodyOpacity: 0.18,
  refraction: 1,
  ior: 1.5168,
  bezel: 16,
  thickness: 22,
  loupeDispersion: 0.62,
  lightAngle: -125,
  specular: 0.82,
  backBounce: 0.55,
  shadowStrength: 0.13,
  mergeRadius: 22,
  fuseOrb: false,
  interactiveGlow: true,
  pressCompression: true,
  engine: "auto",
};

test("the lab's scene export shows the lab's icons: pack imports, uploads inline, sizes as CSS vars", () => {
  const code = lab.generateLabCode({ ...labDefaults, icons: lab.defaultLabIcons() }, "tsx", "scene");
  assert.match(code, /^import \{ lgwHeart, lgwHeartFilled, lgwHome, lgwHomeFilled, lgwLayers, lgwLayersFilled, lgwSearch \} from "@pavlonekrasov\/liquid-glass-web\/icons";$/m);
  for (const [id, label, icon, active] of [
    ["home", "Home", "lgwHome", "lgwHomeFilled"],
    ["search", "Search", "lgwSearch", null],
    ["saved", "Saved", "lgwHeart", "lgwHeartFilled"],
    ["library", "Library", "lgwLayers", "lgwLayersFilled"],
  ]) {
    assert.ok(code.includes(`{ id: "${id}", label: "${label}", icon: ${icon}${active ? `, activeIcon: ${active}` : ""} },`), id);
  }
  assert.match(code, /<GlassOrb[\s\S]*?icon=\{lgwSearch\}[\s\S]*?\/>/);
  assert.doesNotMatch(code, /<svg|function \w+Icon/, "no hand-drawn or inline icon components");
  // The lab draws tab icons at 20 px; the package's compact tab default is 17 px.
  assert.match(code, /<GlassTabBar [^\n]*style=\{\{ "--lgw-icon-size": "20px" \} as CSSProperties\}/);
  assert.doesNotMatch(code.match(/<GlassOrb[\s\S]*?\/>/)[0], /--lgw-icon-size/, "orb draws at its default 20 px");

  const uploads = Object.fromEntries(labIconVariants())["uploads"];
  const up = lab.generateLabCode({ ...labDefaults, icons: uploads }, "tsx", "scene");
  // Sanitised markup in a template literal: backticks, `${` and backslashes escaped, nothing else touched.
  assert.match(up, /^const customIcon1 = \{ kind: "svg", svg: `<svg viewBox="0 0 24 24"><title>a \\`tick\\` \\\$\{x\} \\\\ "q"<\/title><path d="M4 12l5 5L20 6"><\/path><\/svg>` \} as const;$/m);
  assert.match(up, /^const customIcon2 = \{ kind: "mask", src: "data:image\/png;base64,iVBOR[^"]+" \} as const;$/m);
  assert.match(up, /too large to inline[\s\S]*const customIcon3 = \{ kind: "mask", src: "https:\/\/[^"]+" \} as const;/);
  assert.ok(up.length < 20_000, "a >64 KB upload is never inlined");
  const js = lab.generateLabCode({ ...labDefaults, icons: uploads }, "jsx", "scene");
  assert.match(js, /^const customIcon1 = \{ kind: "svg", svg: `[^`]*(?:\\`[^`]*)*` \};$/m, "JSX has no `as const`");

  const slots = lab.generateLabCode({ ...labDefaults, icons: Object.fromEntries(labIconVariants())["slots"] }, "tsx", "scene");
  assert.match(slots, /<GlassSwitch[^>]*onIcon=\{lgwCheck\} offIcon=\{customIcon\d\}/);
  assert.match(slots, /<GlassSlider[^>]*minIcon=\{lgwMoon\} maxIcon=\{customIcon\d\}/);

  const sized = lab.generateLabCode({ ...labDefaults, icons: Object.fromEntries(labIconVariants())["sized"] }, "tsx", "scene");
  for (const c of ["GlassTabBar", "GlassOrb", "GlassSlider"]) {
    assert.match(sized, new RegExp(`<${c}[^]*?style=\\{\\{ "--lgw-icon-size": "24px", "--lgw-icon-stroke": "2.2" \\} as CSSProperties\\}`), c);
  }
});

test("every lab scene export x icon combo type-checks against the built dist/ (and its JSX parses)", () => {
  const snippets = [];
  for (const [name, icons] of labIconVariants()) {
    for (const cfg of [labDefaults, { ...labDefaults, variant: "clear", fuseOrb: true, mergeRadius: 0 }]) {
      const label = `lab-${name}-${cfg.variant}`;
      snippets.push([label, lab.generateLabCode({ ...cfg, icons }, "tsx", "scene")]);
      assert.deepEqual(jsxParseErrors(label, lab.generateLabCode({ ...cfg, icons }, "jsx", "scene")), [], label);
    }
  }
  snippets.push(["lab-material", lab.generateLabCode({ ...labDefaults, icons: lab.defaultLabIcons() }, "tsx", "material")]);
  const { errors, resolved } = compileSnippetsAgainstDist(snippets);
  const failed = Object.entries(errors).filter(([, e]) => e.length);
  assert.deepEqual(failed, [], `${snippets.length - failed.length}/${snippets.length} compile`);
  assert.ok(allResolvedToDist(resolved), JSON.stringify(resolved));
  assert.ok(resolved.some((f) => f.replace(/\\/g, "/").endsWith("dist/icons/index.d.ts")));
});

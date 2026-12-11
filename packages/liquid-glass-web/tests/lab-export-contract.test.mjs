import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { allResolvedToDist, compileSnippetsAgainstDist, jsxParseErrors } from "./helpers/compile-snippets.mjs";

// The lab's Export dialog writes code and an agent prompt that people paste into their own projects. These checks
// fail when either names a component, prop or optics key the library no longer has, quotes a stale limit, drops
// tuned optics on round-trip, emits invalid TSX/JSX, or puts the chrome overlay beneath GlassScrollEdge.

// labExport imports its sibling site modules extensionless, which the loader resolves as Next does.
register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers/web-src-loader.mjs")));
const { GLASS_BUDGET, PACKAGE_NAME, SKILL_SOURCE, generateLabCode, generateLabPrompt } = await import(
  "../../../apps/web/src/lib/labExport.ts"
);
import { formatCssColor, GLASS_VARIANTS, resolveGlassConfig } from "../src/core/index.ts";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const pkg = JSON.parse(read("../package.json"));
const presets = read("../src/core/presets.ts");
const readme = read("../../../README.md");

function sourceFiles(dir) {
  return readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sourceFiles(`${dir}${entry.name}/`)
      : /\.tsx?$/.test(entry.name)
        ? [read(`${dir}${entry.name}`)]
        : [],
  );
}
const exported = new Set(
  [...sourceFiles("../src/").join("\n").matchAll(/^export (?:function|const|class|interface|type) (\w+)/gm)].map(
    (m) => m[1],
  ),
);

function interfaceKeys(name) {
  const m = presets.match(new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `${name} not found in presets.ts`);
  return [...m[1].matchAll(/^\s+readonly (\w+)\??:/gm)].map((x) => x[1]);
}

const defaults = {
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
// Every optics key moved off its default, so every optics line is written.
const tuned = {
  ...defaults,
  variant: "clear",
  tintColor: "oklch(0.4 0.1 250)",
  bodyOpacity: 0.3,
  ior: 1.6,
  bezel: 18,
  thickness: 26,
  lightAngle: -90,
  specular: 0.6,
  backBounce: 0.4,
  shadowStrength: 0.2,
  pressCompression: false,
  engine: "svg-backdrop",
};

const outputs = [];
for (const config of [defaults, tuned]) {
  for (const scope of ["material", "scene"]) {
    for (const language of ["tsx", "jsx"]) {
      outputs.push({ label: `${scope} ${language}`, scope, text: generateLabCode(config, language, scope) });
    }
    outputs.push({ label: `${scope} prompt`, scope, text: generateLabPrompt(config, scope) });
  }
}

/** Keys of the `glass` object and of its `optics` block, as written in an output. */
function glassKeys(text) {
  const block = text.match(/const glass(?:: GlassMaterialProps)? = \{\n([\s\S]*?)\n\};/)?.[1];
  assert.ok(block, "no `const glass = { ... };` block");
  const optics = block.match(/ {2}optics: \{\n([\s\S]*?)\n {2}\},/)?.[1] ?? "";
  const top = block.replace(/ {2}optics: \{[\s\S]*?\n {2}\},/, "  optics: {},");
  return {
    material: [...top.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]),
    optics: [...optics.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]),
  };
}

test("every Glass* name the export writes is exported by the library", () => {
  for (const { label, text } of outputs) {
    const named = new Set([...text.matchAll(/\b(Glass[A-Z]\w*|CHROMIUM_\w+)\b/g)].map((m) => m[1]));
    named.delete("GlassLayer"); // the exported component's own name
    named.delete("GlassLayerProps");
    const missing = [...named].filter((name) => !exported.has(name));
    assert.deepEqual(missing, [], `${label} names things the library does not export: ${missing.join(", ")}`);
  }
});

test("the glass object uses only real material props and optics keys", () => {
  const materialProps = interfaceKeys("GlassMaterialProps");
  const opticsKeys = interfaceKeys("GlassOpticsOverride");
  for (const { label, text } of outputs) {
    const { material, optics } = glassKeys(text);
    const badMaterial = material.filter((key) => !materialProps.includes(key));
    const badOptics = optics.filter((key) => !opticsKeys.includes(key));
    assert.deepEqual(badMaterial, [], `${label} writes unknown material props: ${badMaterial.join(", ")}`);
    assert.deepEqual(badOptics, [], `${label} writes unknown optics keys: ${badOptics.join(", ")}`);
  }
});

test("tuned values reach the code and the prompt; defaults stay out", () => {
  for (const scope of ["material", "scene"]) {
    for (const text of [generateLabCode(tuned, "tsx", scope), generateLabPrompt(tuned, scope)]) {
      assert.match(text, /ior: 1\.6000,/);
      assert.match(text, /tintColor: "oklch\(0\.4 0\.1 250\)",/);
      assert.match(text, /pressCompression: false,/);
      assert.match(text, /variant: "clear",/);
    }
    assert.doesNotMatch(generateLabCode(defaults, "tsx", scope), /optics:/);
  }
});

test("the material reaches every component through the stage", () => {
  for (const { label, scope, text } of outputs) {
    if (!label.endsWith("prompt")) assert.match(text, /<GlassStage engine="[\w-]+" \{\.\.\.glass\}[ >]/, label);
    if (scope === "material" && !label.endsWith("prompt")) {
      for (const component of ["GlassTabBar", "GlassSwitch", "GlassSlider", "GlassOrb"]) {
        assert.ok(!text.includes(`<${component}`), `${label} should not render ${component}`);
      }
    }
  }
});

test("chrome floats over the page on every engine", () => {
  for (const { label, text } of outputs) {
    // The stage finds its chrome only among its direct children.
    assert.match(text, /\{children\}\s*<GlassStage\.Chrome>/, `${label}: Chrome must follow the content as a direct child`);
    // Chrome has no layout of its own, so it needs the viewport layer, absolute only on html-in-canvas.
    assert.match(text, /position: tier === "html-in-canvas" \? "absolute" : "fixed"/, `${label}: no viewport layer`);
    assert.match(text, /onTierChange=\{setTier\}/, `${label}: the layer must follow the tier`);
    // A value exported from a "use client" file can't be read by a Server Component.
    assert.doesNotMatch(text, /export const glass/, `${label}: glass must not be exported`);
  }
  const prompt = generateLabPrompt(tuned, "material");
  assert.ok(prompt.includes("must be a direct child"), "the prompt should warn that Chrome must be a direct child");
  assert.ok(prompt.includes("`translate: -50% 0`"), "the prompt should steer centring away from transform");
});

test("odd tint strings and float noise still give valid code", () => {
  const odd = {
    ...tuned,
    tintColor: 'color(display-p3 1 0 0) /* "x" \\ */',
    bezel: 17.000000000000004,
    lightAngle: -89.99999999,
    mergeRadius: 21.9999999,
  };
  const code = generateLabCode(odd, "tsx", "scene");
  assert.ok(code.includes(`tintColor: ${JSON.stringify(odd.tintColor)},`), "tint must be an escaped string literal");
  assert.match(code, /bezel: 17,/);
  assert.match(code, /lightAngle: -90,/);
  assert.match(code, /mergeRadius=\{22\}/);
  assert.match(generateLabPrompt(odd, "scene"), /mergeRadius=\{22\}/);
});

test("the prompt quotes the real package, skill source and glass budget", () => {
  const shaders = read("../src/core/hicShaders.ts");
  assert.equal(PACKAGE_NAME, pkg.name);
  assert.ok(readme.includes(`npx skills add ${SKILL_SOURCE}`), "the README installs the skill from another source");
  assert.equal(String(GLASS_BUDGET.surfaces), shaders.match(/MAX_HIC_SURFACES = (\d+)/)?.[1]);
  assert.equal(String(GLASS_BUDGET.lenses), shaders.match(/MAX_HIC_LOUPES = (\d+)/)?.[1]);
  const prompt = generateLabPrompt(tuned, "material");
  assert.ok(prompt.includes('engine="auto"'), "the prompt should steer the agent to the auto engine");
  assert.ok(prompt.includes("`svg-backdrop`"), "a forced lab engine should be named in the prompt");
});

/** Builds an untouched lab config seeded straight from GLASS_VARIANTS[variant]. */
function presetLabConfig(variant) {
  const seed = GLASS_VARIANTS[variant];
  return {
    variant,
    profile: seed.profile,
    adaptiveContrast: seed.adaptiveContrast,
    tintColor: formatCssColor(seed.tintColor, "hex"),
    frost: seed.blur,
    bodyOpacity: seed.tintAlpha,
    refraction: seed.strength,
    ior: seed.ior,
    bezel: seed.bezel,
    thickness: seed.thickness,
    loupeDispersion: seed.loupeDispersion,
    lightAngle: seed.lightAngleDeg,
    specular: seed.highlightColor.a,
    backBounce: seed.backBounce,
    shadowStrength: seed.shadowAlpha,
    mergeRadius: 22,
    fuseOrb: false,
    interactiveGlow: seed.interactive,
    pressCompression: seed.pressCompression,
    engine: "auto",
  };
}

/** Parses `const glass = { ... };` via the TypeScript AST into a plain JS object without eval. */
function parseGlassLiteral(text, label) {
  const m = text.match(/const glass(?:: GlassMaterialProps)? = (\{[\s\S]*?\n\});/);
  assert.ok(m, `${label}: missing const glass declaration`);
  const sf = ts.createSourceFile("glass.ts", `const g = ${m[1]};`, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  assert.equal(sf.parseDiagnostics?.length ?? 0, 0, `${label}: glass literal failed to parse`);
  const decl = sf.statements[0].declarationList.declarations[0];
  const evalNode = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const obj = {};
      for (const prop of node.properties) {
        assert.ok(ts.isPropertyAssignment(prop), `${label}: unexpected property kind`);
        const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
        assert.ok(key, `${label}: unexpected property name`);
        obj[key] = evalNode(prop.initializer);
      }
      return obj;
    }
    if (ts.isStringLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      return -evalNode(node.operand);
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    assert.fail(`${label}: unsupported literal node kind ${ts.SyntaxKind[node.kind]}`);
  };
  return evalNode(decl.initializer);
}

/** Resolves a lab config the same way MaterialLab passes it to <GlassStage>. */
function resolveAsLab(c) {
  return resolveGlassConfig({
    variant: c.variant,
    shapeProfile: c.profile,
    refraction: c.refraction,
    dispersion: c.loupeDispersion,
    frost: c.frost,
    interactive: c.interactiveGlow,
    adaptiveContrast: c.adaptiveContrast,
    engine: c.engine,
    optics: {
      ior: c.ior,
      bezel: Math.round(c.bezel),
      thickness: Math.round(c.thickness),
      ...(c.tintColor.trim() ? { tintColor: c.tintColor.trim() } : {}),
      bodyOpacity: c.bodyOpacity,
      lightAngle: Math.round(c.lightAngle) || 0,
      specular: c.specular,
      backBounce: c.backBounce,
      shadowStrength: c.shadowStrength,
      pressCompression: c.pressCompression,
    },
  });
}

test("untouched regular, clear and tinted presets emit no redundant optics block", () => {
  for (const variant of ["regular", "clear", "tinted"]) {
    const cfg = presetLabConfig(variant);
    for (const scope of ["material", "scene"]) {
      assert.doesNotMatch(
        generateLabCode(cfg, "tsx", scope),
        /optics:/,
        `untouched ${variant} (${scope} tsx) should not emit redundant optics`,
      );
      assert.doesNotMatch(
        generateLabPrompt(cfg, scope),
        /optics:/,
        `untouched ${variant} (${scope} prompt) should not emit redundant optics`,
      );
    }
  }
});

test("exported glass round-trips through resolveGlassConfig across every variant and 1-step edit", () => {
  const cases = [
    ["untouched regular", presetLabConfig("regular")],
    ["untouched clear", presetLabConfig("clear")],
    ["untouched tinted", presetLabConfig("tinted")],
    [
      "tinted tuned to regular's dark defaults",
      {
        ...presetLabConfig("tinted"),
        tintColor: "#0e121c",
        bodyOpacity: 0.18,
        lightAngle: -125,
        specular: 0.82,
        backBounce: 0.55,
        shadowStrength: 0.13,
      },
    ],
    [
      "clear tuned to regular's defaults",
      {
        ...presetLabConfig("clear"),
        bodyOpacity: 0.18,
        lightAngle: -125,
        specular: 0.82,
        backBounce: 0.55,
        shadowStrength: 0.13,
      },
    ],
    [
      "1-step slider nudges down on regular (IEEE-754 edge)",
      {
        ...presetLabConfig("regular"),
        bodyOpacity: 0.17,
        ior: 1.518,
        specular: 0.81,
        backBounce: 0.54,
        shadowStrength: 0.12,
      },
    ],
    [
      "interactive off with pressCompression explicitly on",
      {
        ...presetLabConfig("regular"),
        interactiveGlow: false,
        pressCompression: true,
      },
    ],
    [
      "interactive off with pressCompression off",
      {
        ...presetLabConfig("regular"),
        interactiveGlow: false,
        pressCompression: false,
      },
    ],
    [
      "wide-gamut oklch tint with alpha",
      {
        ...presetLabConfig("tinted"),
        tintColor: "oklch(0.45 0.14 250 / 0.75)",
        bodyOpacity: 0.4,
      },
    ],
    [
      "whitespace tint and near-zero negatives",
      {
        ...presetLabConfig("regular"),
        tintColor: "   ",
        frost: -0.01,
        refraction: -0.001,
        lightAngle: -0.1,
      },
    ],
  ];

  for (const [name, cfg] of cases) {
    const code = generateLabCode(cfg, "tsx", "material");
    assert.doesNotMatch(code, /:\s*-0(?:\.0+)?\b/, `${name}: must not emit negative zero`);
    assert.doesNotMatch(code, /tintColor:\s*""/, `${name}: must not emit empty tintColor`);

    const expected = resolveAsLab(cfg);
    for (const [label, text] of [
      [`${name} (tsx)`, code],
      [`${name} (prompt)`, generateLabPrompt(cfg, "material")],
    ]) {
      const parsed = parseGlassLiteral(text, label);
      const actual = resolveGlassConfig({ ...parsed, engine: cfg.engine });
      assert.equal(actual.variant, expected.variant, `${label}: variant`);
      assert.equal(actual.profile, expected.profile, `${label}: profile`);
      assert.equal(actual.bezel, expected.bezel, `${label}: bezel`);
      assert.equal(actual.thickness, expected.thickness, `${label}: thickness`);
      assert.ok(Math.abs(actual.ior - expected.ior) < 0.0002, `${label}: ior ${actual.ior} vs ${expected.ior}`);
      assert.ok(Math.abs(actual.strength - expected.strength) < 0.01, `${label}: strength`);
      assert.ok(Math.abs(actual.loupeDispersion - expected.loupeDispersion) < 0.01, `${label}: dispersion`);
      assert.ok(Math.abs(actual.blur - expected.blur) < 0.06, `${label}: blur`);
      assert.deepEqual(actual.tintColor, expected.tintColor, `${label}: tintColor`);
      assert.ok(
        Math.abs(actual.tintAlpha - expected.tintAlpha) < 0.006,
        `${label}: tintAlpha ${actual.tintAlpha} vs ${expected.tintAlpha}`,
      );
      assert.equal(actual.lightAngleDeg, expected.lightAngleDeg, `${label}: lightAngle`);
      assert.ok(
        Math.abs(actual.highlightColor.a - expected.highlightColor.a) < 0.006,
        `${label}: specular ${actual.highlightColor.a} vs ${expected.highlightColor.a}`,
      );
      assert.ok(
        Math.abs(actual.backBounce - expected.backBounce) < 0.006,
        `${label}: backBounce ${actual.backBounce} vs ${expected.backBounce}`,
      );
      assert.ok(
        Math.abs(actual.shadowAlpha - expected.shadowAlpha) < 0.006,
        `${label}: shadowAlpha ${actual.shadowAlpha} vs ${expected.shadowAlpha}`,
      );
      assert.equal(actual.interactive, expected.interactive, `${label}: interactive`);
      assert.equal(actual.pressCompression, expected.pressCompression, `${label}: pressCompression`);
      assert.equal(actual.adaptiveContrast, expected.adaptiveContrast, `${label}: adaptiveContrast`);
    }
  }
});

test("chrome viewport overlay sits above GlassScrollEdge in z-index", () => {
  const css = read("../src/styles/styles.css");
  const start = css.indexOf(".lgw-scroll-edge {");
  assert.ok(start >= 0, ".lgw-scroll-edge rule not found in styles.css");
  const scrollEdgeRule = css.slice(start, css.indexOf("}", start));
  const scrollEdgeZ = Number(scrollEdgeRule.match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(Number.isFinite(scrollEdgeZ), "could not parse .lgw-scroll-edge z-index");

  for (const { label, text } of outputs) {
    const match = text.match(/position: tier === "html-in-canvas" \? "absolute" : "fixed"[\s\S]{0,120}zIndex:\s*(\d+)/);
    assert.ok(match, `${label}: missing overlay zIndex`);
    const overlayZ = Number(match[1]);
    assert.ok(
      overlayZ > scrollEdgeZ,
      `${label}: overlay zIndex (${overlayZ}) must exceed .lgw-scroll-edge z-index (${scrollEdgeZ})`,
    );
  }
});

test("generated TSX compiles cleanly under strict TypeScript and JSX leaks zero TS syntax", () => {
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const virtualDir = path.join(pkgRoot, "__virtual_export_check__");
  const ambientPath = path.join(virtualDir, "css.d.ts");
  const virtualFiles = new Map([
    [ambientPath, `declare module "${PACKAGE_NAME}/styles.css";\n`],
  ]);

  const tsxEntries = [];
  for (const [cfgName, cfg] of [
    ["defaults", defaults],
    ["tuned", tuned],
    ["tinted", presetLabConfig("tinted")],
    [
      "motion-tuned",
      { ...defaults, motionPreset: "bouncy", motionResponse: 0.28, motionBounce: 0.3, motionElasticity: 1.2 },
    ],
  ]) {
    for (const scope of ["material", "scene"]) {
      const file = path.join(virtualDir, `${cfgName}-${scope}.tsx`);
      virtualFiles.set(file, generateLabCode(cfg, "tsx", scope));
      tsxEntries.push(file);

      // Verify JSX parses cleanly with zero TypeScript-only syntax nodes.
      const jsxCode = generateLabCode(cfg, "jsx", scope);
      const sf = ts.createSourceFile(`${cfgName}-${scope}.jsx`, jsxCode, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
      assert.equal(
        sf.parseDiagnostics?.length ?? 0,
        0,
        `${cfgName}-${scope}.jsx parse errors: ${sf.parseDiagnostics?.map((d) => d.messageText).join("; ")}`,
      );
      const visit = (node) => {
        assert.ok(!ts.isInterfaceDeclaration(node), `${cfgName}-${scope}.jsx contains TS interface`);
        assert.ok(!ts.isTypeAliasDeclaration(node), `${cfgName}-${scope}.jsx contains TS type alias`);
        assert.ok(!ts.isTypeNode(node), `${cfgName}-${scope}.jsx contains TS type annotation`);
        if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) {
          assert.fail(`${cfgName}-${scope}.jsx contains import type`);
        }
        if (ts.isCallExpression(node) && node.typeArguments?.length) {
          assert.fail(`${cfgName}-${scope}.jsx contains generic type arguments`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }

  const options = {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
    baseUrl: pkgRoot,
    paths: {
      [PACKAGE_NAME]: ["./src/index.ts"],
    },
  };

  const defaultHost = ts.createCompilerHost(options);
  const host = {
    ...defaultHost,
    fileExists: (f) => virtualFiles.has(path.resolve(f)) || defaultHost.fileExists(f),
    readFile: (f) => virtualFiles.get(path.resolve(f)) ?? defaultHost.readFile(f),
    getSourceFile: (f, langVersion, onError, shouldCreate) => {
      const content = virtualFiles.get(path.resolve(f));
      if (content !== undefined) return ts.createSourceFile(f, content, langVersion);
      return defaultHost.getSourceFile(f, langVersion, onError, shouldCreate);
    },
  };
  assert.ok(existsSync(path.join(pkgRoot, "src/index.ts")));

  const program = ts.createProgram([ambientPath, ...tsxEntries], options, host);
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && virtualFiles.has(path.resolve(d.file.fileName)));
  assert.deepEqual(
    diagnostics.map((d) => `${path.basename(d.file.fileName)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`),
    [],
    "generated TSX must compile with zero TypeScript errors",
  );
});

test("prompt uses precise design-engineering language without vague vibe words", () => {
  for (const cfg of [defaults, tuned, presetLabConfig("tinted")]) {
    for (const scope of ["material", "scene"]) {
      const prompt = generateLabPrompt(cfg, scope);
      assert.doesNotMatch(
        prompt,
        /\b(clean|modern|sleek|make it pop|feels nice|intuitive)\b/i,
        `${scope} prompt should name observable properties instead of vague vibe words`,
      );
      assert.match(prompt, /:focus-visible/, `${scope} prompt should require visible keyboard focus`);
      assert.match(prompt, /prefers-reduced-motion/, `${scope} prompt should verify reduced motion`);
      assert.match(prompt, /transform.*opacity|opacity.*transform/i, `${scope} prompt should keep surrounding motion GPU-composited`);
    }
  }
});

test("prompt has no contradictions when adaptiveContrast is off, tint is custom, or mergeRadius is 0", () => {
  // 1. adaptiveContrast: false must NOT tell the agent to keep adaptiveContrast on.
  const noAdaptive = { ...defaults, adaptiveContrast: false };
  for (const scope of ["material", "scene"]) {
    const prompt = generateLabPrompt(noAdaptive, scope);
    assert.doesNotMatch(prompt, /keep `adaptiveContrast` on/i, `${scope}: contradicts adaptiveContrast: false`);
    assert.match(prompt, /4\.5:1/, `${scope}: should state the 4.5:1 contrast trade-off when adaptiveContrast is off`);
  }

  // 2. Custom tintColor + adaptiveContrast: true must warn about the CSS/SVG tier override trade-off.
  const customTint = { ...defaults, adaptiveContrast: true, tintColor: "oklch(0.42 0.14 250)" };
  const tintPrompt = generateLabPrompt(customTint, "material");
  assert.match(tintPrompt, /tintColor.*adaptiveContrast|adaptiveContrast.*tintColor/is, "should note adaptiveContrast overrides custom tint on CSS/SVG tiers");
  // Untouched defaults should NOT emit the custom-tint trade-off warning.
  const defaultPrompt = generateLabPrompt(defaults, "material");
  assert.doesNotMatch(defaultPrompt, /custom `tintColor`/i, "default tint should not emit custom-tint trade-off");

  // 3. mergeRadius: 0 must NOT tell the agent controls fuse.
  const noMerge = { ...defaults, mergeRadius: 0 };
  const matNoMerge = generateLabPrompt(noMerge, "material");
  assert.doesNotMatch(matNoMerge, /share one fused shape/i, "material prompt must not promise fusion at mergeRadius 0");
  assert.match(matNoMerge, /mergeRadius=\{0\}|merging is turned off/i);

  const sceneNoMerge = generateLabPrompt(noMerge, "scene");
  assert.doesNotMatch(sceneNoMerge, /fuses it into the tab bar/i, "scene prompt must not claim orb fuses at mergeRadius 0");
  assert.match(sceneNoMerge, /merging is turned off/i);
});

test("prompt dynamically articulates deliberate off-default DialKit material and motion choices", () => {
  const custom = {
    ...defaults,
    profile: "c2squircle",
    refraction: 0,
    frost: 0,
    loupeDispersion: 0,
    interactiveGlow: false,
    pressCompression: false,
  };
  const prompt = generateLabPrompt(custom, "material");
  assert.match(prompt, /c2squircle/i);
  assert.match(prompt, /refraction is set to 0/i);
  assert.match(prompt, /frost is set to 0/i);
  assert.match(prompt, /dispersion is set to 0/i);
  assert.match(prompt, /non-reactive|turned off intentionally/i);

  // High frost should also be articulated so agents don't dial it back.
  const frosted = { ...defaults, frost: 9.5 };
  assert.match(generateLabPrompt(frosted, "material"), /9\.5 px/);
});

test("export defaults to material-only so demo controls are opt-in", () => {
  const defaultCode = generateLabCode(defaults);
  assert.ok(defaultCode.includes("export function GlassLayer"), "default code export should be Material only (GlassLayer)");
  for (const demo of ["GlassTabBar", "GlassOrb", "GlassSwitch", "GlassSlider"]) {
    assert.ok(!defaultCode.includes(`<${demo}`), `default code export should not render demo ${demo}`);
  }
  const defaultPrompt = generateLabPrompt(defaults);
  assert.ok(
    defaultPrompt.includes("Add Liquid Glass to this project's floating controls"),
    "default prompt export should target the user's own controls (material-only)",
  );
  assert.ok(!defaultPrompt.includes("<GlassTabBar"), "default prompt export should not emit demo GlassTabBar JSX");
});

test("tuned SwiftUI motion settings round-trip through resolveGlassConfig and articulate in prompt", () => {
  // Default motion (snappy, 0.36, 0.14, 1.0) should not emit a redundant motion block
  assert.doesNotMatch(generateLabCode(defaults, "tsx", "material"), /\bmotion:/);

  // Untouched smooth preset emits only preset: "smooth"
  const smooth = { ...defaults, motionPreset: "smooth", motionResponse: 0.44, motionBounce: 0, motionElasticity: 0.6 };
  const smoothCode = generateLabCode(smooth, "tsx", "material");
  assert.match(smoothCode, /motion:\s*\{\s*preset:\s*"smooth",\s*\}/);
  const smoothResolved = resolveGlassConfig(parseGlassLiteral(smoothCode, "smooth"));
  assert.equal(smoothResolved.motion.preset, "smooth");
  assert.equal(smoothResolved.motion.bounce, 0);
  assert.match(generateLabPrompt(smooth, "material"), /smooth/i);

  // Custom bouncy overrides round-trip accurately and articulate zero elasticity
  const customMotion = {
    ...defaults,
    motionPreset: "bouncy",
    motionResponse: 0.28,
    motionBounce: 0.3,
    motionElasticity: 0,
  };
  const customCode = generateLabCode(customMotion, "tsx", "material");
  const parsed = parseGlassLiteral(customCode, "custom motion");
  const resolved = resolveGlassConfig(parsed);
  assert.equal(resolved.motion.preset, "bouncy");
  assert.equal(resolved.motion.response, 0.28);
  assert.equal(resolved.motion.bounce, 0.3);
  assert.equal(resolved.motion.elasticity, 0);
  const prompt = generateLabPrompt(customMotion, "material");
  assert.match(prompt, /bouncy/i);
  assert.match(prompt, /elasticity is set to 0/i);
});

// Icons come from the user's own library. The scene export shows the lab's four tabs and its orb with their
// lucide-react twins, drawn at the sizes the lab draws them.
test("the scene export shows the lab's icons from lucide-react, at the lab's sizes", () => {
  const code = generateLabCode(defaults, "tsx", "scene");
  assert.match(code, /^import \{ Heart, House, Layers, Search \} from "lucide-react";$/m);
  for (const [id, label, icon] of [["home", "Home", "House"], ["search", "Search", "Search"], ["saved", "Saved", "Heart"], ["library", "Library", "Layers"]]) {
    assert.ok(code.includes(`{ id: "${id}", label: "${label}", icon: <${icon} /> },`), `${id} tab`);
  }
  assert.match(code, /npm install lucide-react/);
  // The lab's compact tab bar draws its icons at 20 px; the package's compact slot is 17 px.
  assert.match(code, /<GlassTabBar items=\{tabs\} value=\{activeTab\} onChange=\{setActiveTab\} style=\{tabIconSize\} \/>/);
  assert.match(code, /^const tabIconSize = \{ "--lgw-icon-size": "20px" \} as CSSProperties;$/m);
  const orb = code.match(/<GlassOrb[\s\S]*?\n\s*\/>/)?.[0] ?? "";
  assert.match(orb, /icon=\{<Search \/>\}/);
  assert.match(orb, /aria-label="Search"/);
  assert.doesNotMatch(orb, /--lgw-icon-size/, "the orb draws at its default 20 px");
  assert.doesNotMatch(code, /<svg|function \w+Icon|\/icons"/, "no hand-drawn or inline icons");
  assert.match(generateLabCode(defaults, "jsx", "scene"), /^const tabIconSize = \{ "--lgw-icon-size": "20px" \};$/m, "no cast in JSX");
  assert.doesNotMatch(generateLabCode(defaults, "tsx", "material"), /lucide-react/, "the material export has no icons");
  const prompt = generateLabPrompt(defaults, "scene");
  assert.match(prompt, /lucide-react[\s\S]*--lgw-icon-size/, "the prompt says how icons are passed");
  assert.doesNotMatch(prompt, /SearchIcon/, "the prompt names no icon it never defines");
});

test("scene and material exports type-check against the built dist/ and lucide-react (100%)", () => {
  const snippets = [];
  for (const [label, cfg] of [["regular", defaults], ["tuned", tuned], ["clear-fused", { ...defaults, variant: "clear", fuseOrb: true, mergeRadius: 0 }]]) {
    for (const mode of ["scene", "material"]) {
      snippets.push([`lab-${label}-${mode}`, generateLabCode(cfg, "tsx", mode)]);
      assert.deepEqual(jsxParseErrors(`lab-${label}-${mode}`, generateLabCode(cfg, "jsx", mode)), [], `${label}-${mode}.jsx`);
    }
  }
  const { errors, resolved } = compileSnippetsAgainstDist(snippets);
  const failed = Object.entries(errors).filter(([, e]) => e.length);
  assert.deepEqual(failed, [], `${snippets.length - failed.length}/${snippets.length} compile`);
  assert.ok(allResolvedToDist(resolved), JSON.stringify(resolved));
});

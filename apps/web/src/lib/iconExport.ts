// Icons in exported code, shared by the lab's Export dialog and the docs workbench. Pack icons are imported by name
// from the package's ./icons entry; uploads become one inline descriptor const each; icon size and stroke become
// the package's CSS custom properties, written only where they differ from what the component draws by default.
// Plain string building, so the package's contract tests run it in Node and type-check what it writes.

import { isSafeGlassIconMaskSrc } from "@pavlonekrasov/liquid-glass-web";
import { MAX_INLINE_MASK_BYTES, catalogIcon, type IconChoice, type PickedIcons } from "./iconCatalog";

const PACKAGE_NAME = "@pavlonekrasov/liquid-glass-web";

/** Components with icon slots, by the default `--lgw-icon-size` their CSS gives descriptor icons. */
export type IconSlotComponent = "tabBar" | "orb" | "button" | "slider" | "switch";

export interface IconSlotOptions {
  readonly tabSize?: "compact" | "icons" | "text";
  readonly buttonSize?: "sm" | "md" | "lg";
}

/** The px a component draws descriptor icons at when `--lgw-icon-size` isn't set (styles.css). */
export function packageIconSize(component: IconSlotComponent, { tabSize = "compact", buttonSize = "md" }: IconSlotOptions = {}): number {
  switch (component) {
    case "tabBar":
      return tabSize === "icons" ? 20 : 17;
    case "orb":
      return 20;
    case "button":
      return buttonSize === "sm" ? 15 : buttonSize === "lg" ? 19 : 17;
    case "slider":
      return 17;
    case "switch":
      return 12;
  }
}

export interface IconStyle {
  /** `--lgw-icon-size` in px, or null to leave the component's default. */
  readonly size: number | null;
  /** `--lgw-icon-stroke`, or null for the default 1.9. */
  readonly stroke: number | null;
}

/**
 * What one component needs set so it draws what the preview draws: the picked size (or the preview's own default
 * for that component) where it differs from the package's default, and the picked stroke.
 */
export function slotStyle(
  component: IconSlotComponent,
  picked: Pick<PickedIcons, "size" | "stroke">,
  previewSize: number,
  options?: IconSlotOptions,
): IconStyle {
  const size = picked.size ?? previewSize;
  return { size: size === packageIconSize(component, options) ? null : size, stroke: picked.stroke };
}

/** The custom properties for a style prop, or undefined when there is nothing to set. */
export function iconCssVars(style: IconStyle): Record<string, string> | undefined {
  if (style.size === null && style.stroke === null) return undefined;
  return {
    ...(style.size === null ? {} : { "--lgw-icon-size": `${style.size}px` }),
    ...(style.stroke === null ? {} : { "--lgw-icon-stroke": String(style.stroke) }),
  };
}

/** ` style={{ "--lgw-icon-size": "20px" } as CSSProperties}` (no cast in JSX), or "" when nothing differs. */
export function iconStyleProp(style: IconStyle, ts: boolean): string {
  const vars = iconCssVars(style);
  if (!vars) return "";
  const body = Object.entries(vars)
    .map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    .join(", ");
  return ` style={{ ${body} }${ts ? " as CSSProperties" : ""}}`;
}

/** A JSX attribute value: `"plain"` when that reads the same, else `{"…"}` with JSON escapes. */
export function jsxString(value: string): string {
  return /^[^"\\{}<>&\n]*$/.test(value) ? `"${value}"` : `{${JSON.stringify(value)}}`;
}

const templateLiteral = (s: string) => `\`${s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;

const MASK_EXTENSION: Readonly<Record<string, string>> = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp", avif: "avif" };

/**
 * Collects the icons one snippet uses: `expr()` returns the expression for a slot and remembers what it needs;
 * `importLine()` and `declarations()` then give the import and the upload consts, each icon once.
 */
export class IconCode {
  private readonly packNames = new Set<string>();
  private readonly customs = new Map<string, { name: string; lines: string[] }>();

  constructor(private readonly ts: boolean) {}

  /** The expression for a picked icon (`lgwHome`, `customIcon1`), or null for none. */
  expr(choice: IconChoice, { filled = false }: { filled?: boolean } = {}): string | null {
    switch (choice.kind) {
      case "none":
        return null;
      case "catalog": {
        const icon = catalogIcon(choice.id);
        if (!icon) return null;
        const name = filled && icon.filledExportName ? icon.filledExportName : icon.exportName;
        this.packNames.add(name);
        return name;
      }
      case "svg":
        return this.custom(`svg:${choice.svg}`, (name) => [
          `const ${name} = { kind: "svg", svg: ${templateLiteral(choice.svg)} }${this.ts ? " as const" : ""};`,
        ]);
      case "mask": {
        if (!isSafeGlassIconMaskSrc(choice.src)) return null;
        return this.custom(`mask:${choice.src}`, (name, n) => {
          const asConst = this.ts ? " as const" : "";
          if (choice.src.length <= MAX_INLINE_MASK_BYTES) {
            return [`const ${name} = { kind: "mask", src: ${JSON.stringify(choice.src)} }${asConst};`];
          }
          const mime = /^data:image\/([a-z+]+)/i.exec(choice.src)?.[1]?.toLowerCase() ?? "png";
          const kb = Math.round(choice.src.length / 1024);
          return [
            `// This upload is too large to inline (${kb} KB of data URL). Host the image and put its https URL here.`,
            `const ${name} = { kind: "mask", src: "https://example.com/icons/custom-icon-${n}.${MASK_EXTENSION[mime] ?? "png"}" }${asConst};`,
          ];
        });
      }
    }
  }

  private custom(key: string, lines: (name: string, n: number) => string[]): string {
    const known = this.customs.get(key);
    if (known) return known.name;
    const n = this.customs.size + 1;
    const name = `customIcon${n}`;
    this.customs.set(key, { name, lines: lines(name, n) });
    return name;
  }

  /** `import { lgwHome, … } from "…/icons";`, or null when the snippet uses no pack icon. */
  importLine(): string | null {
    if (this.packNames.size === 0) return null;
    return `import { ${[...this.packNames].sort().join(", ")} } from "${PACKAGE_NAME}/icons";`;
  }

  /** The upload consts, one block, or "" when there are none. */
  declarations(): string {
    if (this.customs.size === 0) return "";
    const header = "// Your uploaded icons: SVGs as sanitised markup in their own colours, images as an alpha mask in currentColor.";
    return [header, ...[...this.customs.values()].flatMap((c) => c.lines)].join("\n");
  }
}

import type { DialConfig, ImageConfig } from "dialkit";
import type { GlassTabItem } from "@pavlonekrasov/liquid-glass-web";
import {
  DEFAULT_DEMO_TABS,
  DEFAULT_ICON_STROKE,
  DEFAULT_PICKED_ICONS,
  ICON_IMAGE_OPTIONS,
  NONE_IMAGE_OPTION,
  NO_ICON,
  catalogIcon,
  iconChoiceKey,
  iconChoiceThumbnail,
  iconDescriptor,
  isFillable,
  resolveIconChoice,
  type DemoTab,
  type IconChoice,
  type PickedIcons,
} from "@/lib/iconCatalog";

// The DialKit "Icons" folder shared by the docs workbench and /lab: one control per icon slot the preview shows
// (tab bar, orb, button, slider, switch), plus icon size and stroke weight. Image pickers offer the ./icons pack
// and take uploads; optional slots start with "None". Uploads are read in the browser and sanitised there
// (lib/iconCatalog): nothing is sent anywhere.

export type { PickedIcons } from "@/lib/iconCatalog";

/** Which slots a preview shows. `size` is the px its icons draw at when the size slider is untouched. */
export interface IconsSpec {
  readonly tabs?: number;
  /** `"named"` adds the orb's accessible name, for previews where the orb is the action itself. */
  readonly orb?: "none" | "icon" | "named";
  readonly button?: boolean;
  readonly slider?: boolean;
  readonly switch?: boolean;
  readonly size: number;
}

/** Folder state that adds or removes controls: the accessible name shows only for icon-only buttons, and the
 *  switch's icon pickers only when its on/off labels are on. */
export interface IconsFolderState {
  readonly iconOnly?: boolean;
  readonly switchLabels?: boolean;
}

export const ICON_SIZE_RANGE = [12, 28, 1] as const;
export const ICON_STROKE_RANGE = [1.25, 2.5, 0.05] as const;

const imageControl = (choice: IconChoice, optional: boolean): ImageConfig => ({
  type: "image",
  options: optional ? [NONE_IMAGE_OPTION, ...ICON_IMAGE_OPTIONS] : [...ICON_IMAGE_OPTIONS],
  default: iconChoiceThumbnail(choice),
});

export function iconsFolder(spec: IconsSpec, state: IconsFolderState = {}): DialConfig {
  const d = DEFAULT_PICKED_ICONS;
  const folder: DialConfig = {
    "icon size": [spec.size, ...ICON_SIZE_RANGE],
    stroke: [DEFAULT_ICON_STROKE, ...ICON_STROKE_RANGE],
  };
  const tabCount = spec.tabs ?? 0;
  if (tabCount > 0) folder["fill active tab"] = true;
  DEFAULT_DEMO_TABS.slice(0, tabCount).forEach((tab, i) => {
    folder[`Tab ${i + 1}`] = {
      _collapsed: i > 0,
      icon: imageControl(tab.icon, false),
      label: { type: "text", default: tab.label, placeholder: tab.label },
    };
  });
  if (spec.orb && spec.orb !== "none") {
    folder.Orb = {
      icon: imageControl(d.orbIcon, false),
      ...(spec.orb === "named" ? { label: { type: "text", default: d.orbLabel, placeholder: "Describe the action" } } : {}),
    };
  }
  if (spec.button) {
    folder.Button = {
      "leading icon": imageControl(NO_ICON, true),
      "trailing icon": imageControl(NO_ICON, true),
      "icon only": false,
      ...(state.iconOnly ? { "accessible name": { type: "text", default: "", placeholder: "Names the action" } } : {}),
    };
  }
  if (spec.slider) {
    folder.Slider = {
      "min icon": imageControl(NO_ICON, true),
      "max icon": imageControl(NO_ICON, true),
    };
  }
  if (spec.switch) {
    folder.Switch = {
      "on/off labels": false,
      ...(state.switchLabels
        ? { "on icon": imageControl(d.onIcon, true), "off icon": imageControl(d.offIcon, true) }
        : {}),
    };
  }
  return folder;
}

type Raw = Record<string, unknown>;
const group = (folder: Raw, key: string) => (folder[key] ?? {}) as Raw;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Reads the Icons folder back, falling back to each slot's default for anything missing or unsafe. */
export function readIcons(raw: unknown, spec: IconsSpec): PickedIcons {
  const folder = (raw ?? {}) as Raw;
  const d = DEFAULT_PICKED_ICONS;
  const tabs = DEFAULT_DEMO_TABS.map((tab, index): DemoTab => {
    const f = folder[`Tab ${index + 1}`] as Raw | undefined;
    const label = str(f?.label);
    return { id: tab.id, label: label?.trim() ? label : tab.label, icon: resolveIconChoice(str(f?.icon), tab.icon) };
  });
  const orb = group(folder, "Orb");
  const button = group(folder, "Button");
  const slider = group(folder, "Slider");
  const sw = group(folder, "Switch");
  const size = num(folder["icon size"]);
  const stroke = num(folder.stroke);
  const roundedStroke = stroke === undefined ? undefined : Math.round(stroke * 100) / 100;
  return {
    tabs,
    fillActiveIcons: folder["fill active tab"] !== false,
    orbIcon: resolveIconChoice(str(orb.icon), d.orbIcon),
    orbLabel: str(orb.label)?.trim() || d.orbLabel,
    leadingIcon: resolveIconChoice(str(button["leading icon"]), NO_ICON),
    trailingIcon: resolveIconChoice(str(button["trailing icon"]), NO_ICON),
    iconOnly: button["icon only"] === true,
    buttonLabel: str(button["accessible name"])?.trim() ?? "",
    minIcon: resolveIconChoice(str(slider["min icon"]), NO_ICON),
    maxIcon: resolveIconChoice(str(slider["max icon"]), NO_ICON),
    switchLabels: sw["on/off labels"] === true,
    onIcon: resolveIconChoice(str(sw["on icon"]), d.onIcon),
    offIcon: resolveIconChoice(str(sw["off icon"]), d.offIcon),
    size: size === undefined || size === spec.size ? null : size,
    stroke: roundedStroke === undefined || roundedStroke === DEFAULT_ICON_STROKE ? null : roundedStroke,
  };
}

/** A string that only changes when a picked icon, label or setting changes: a stable memo key. */
export function pickedIconsKey(p: PickedIcons): string {
  const k = iconChoiceKey;
  return JSON.stringify([
    p.tabs.map((t) => [t.label, k(t.icon)]),
    p.fillActiveIcons,
    k(p.orbIcon),
    p.orbLabel,
    [k(p.leadingIcon), k(p.trailingIcon), p.iconOnly, p.buttonLabel],
    [k(p.minIcon), k(p.maxIcon)],
    [p.switchLabels, k(p.onIcon), k(p.offIcon)],
    p.size,
    p.stroke,
  ]);
}

/** Tab items for `GlassTabBar`, drawn by the package from descriptors. Fillable pack icons get their filled twin
 *  as `activeIcon` when `fillActive` is on. */
export function toTabItems(tabs: readonly DemoTab[], fillActive: boolean): GlassTabItem[] {
  return tabs.map((tab) => {
    const icon = tab.icon.kind === "catalog" ? catalogIcon(tab.icon.id) : undefined;
    const fills = fillActive && icon !== undefined && isFillable(icon);
    return {
      id: tab.id,
      label: tab.label,
      icon: iconDescriptor(tab.icon) ?? undefined,
      activeIcon: fills ? (iconDescriptor(tab.icon, { filled: true }) ?? undefined) : undefined,
    };
  });
}

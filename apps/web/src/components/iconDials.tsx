import type { DialConfig, ImageConfig } from "dialkit";
import type { GlassTabItem } from "@pavlonekrasov/liquid-glass-web";
import { IconChoiceView } from "@/components/IconChoiceView";
import {
  ICON_IMAGE_OPTIONS,
  catalogIcon,
  iconChoiceKey,
  iconThumbnailUrl,
  isFillable,
  resolveIconChoice,
  DEFAULT_DEMO_TABS,
  type DemoTab,
  type IconChoice,
} from "@/lib/iconCatalog";

// The DialKit "Icons" folder shared by the docs workbench and /lab: an image picker (catalog icons plus upload)
// and a label per tab, a fill-on-active toggle, and a picker for the orb.

function thumbnailFor(choice: IconChoice): string {
  return choice.kind === "catalog" ? iconThumbnailUrl(catalogIcon(choice.id)!) : choice.src;
}

const imageControl = (choice: IconChoice): ImageConfig => ({
  type: "image",
  options: [...ICON_IMAGE_OPTIONS],
  default: thumbnailFor(choice),
});

/**
 * DialKit folder for the first `tabCount` tabs and the orb. `orb: "named"` adds a `label` field, the orb's
 * accessible name, for previews where the orb is the action itself; `"icon"` is for previews whose orb label
 * describes a demo action instead.
 */
export function iconsFolder(tabCount: number, orb: "none" | "icon" | "named"): DialConfig {
  const folder: DialConfig = {};
  if (tabCount > 0) folder["fill active tab"] = true;
  DEFAULT_DEMO_TABS.slice(0, tabCount).forEach((tab, i) => {
    folder[`Tab ${i + 1}`] = {
      _collapsed: i > 0,
      icon: imageControl(tab.icon),
      label: { type: "text", default: tab.label, placeholder: tab.label },
    };
  });
  if (orb !== "none") {
    folder.Orb = {
      icon: imageControl({ kind: "catalog", id: "search" }),
      ...(orb === "named"
        ? { label: { type: "text", default: "Search", placeholder: "Describe the action" } }
        : {}),
    };
  }
  return folder;
}

export interface PickedIcons {
  readonly tabs: readonly DemoTab[];
  readonly fillActiveIcons: boolean;
  readonly orbIcon: IconChoice;
  readonly orbLabel: string;
}

/** Reads the Icons folder back, falling back to the defaults for anything missing or unsafe. */
export function readIcons(raw: unknown): PickedIcons {
  const folder = (raw ?? {}) as Record<string, unknown>;
  const tabs = DEFAULT_DEMO_TABS.map((tab, index): DemoTab => {
    const f = folder[`Tab ${index + 1}`] as { icon?: string; label?: string } | undefined;
    const fallback = tab.icon.kind === "catalog" ? tab.icon.id : "search";
    return {
      id: tab.id,
      label: typeof f?.label === "string" && f.label.trim() ? f.label : tab.label,
      icon: f ? resolveIconChoice(f.icon, fallback) : tab.icon,
    };
  });
  const orb = folder.Orb as { icon?: string; label?: string } | undefined;
  return {
    tabs,
    fillActiveIcons: folder["fill active tab"] !== false,
    orbIcon: resolveIconChoice(orb?.icon, "search"),
    orbLabel: (orb?.label ?? "").trim() || "Search",
  };
}

/** A string that only changes when a picked icon, label or setting changes: a stable memo key. */
export function pickedIconsKey(p: PickedIcons): string {
  return JSON.stringify([
    p.tabs.map((t) => [t.label, iconChoiceKey(t.icon)]),
    p.fillActiveIcons,
    iconChoiceKey(p.orbIcon),
    p.orbLabel,
  ]);
}

/** Tab items for `GlassTabBar`. Fillable catalog icons draw filled on the active tab when `fillActive` is on. */
export function toTabItems(tabs: readonly DemoTab[], fillActive: boolean, size: number): GlassTabItem[] {
  return tabs.map((tab) => {
    const icon = tab.icon.kind === "catalog" ? catalogIcon(tab.icon.id) : undefined;
    const fills = fillActive && icon !== undefined && isFillable(icon);
    return {
      id: tab.id,
      label: tab.label,
      icon: (active: boolean) => <IconChoiceView choice={tab.icon} size={size} filled={fills && active} />,
    };
  });
}

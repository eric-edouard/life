/** Minimal appearance shape accepted by plugin icon resolution without importing `integration.ts`. */
interface PluginIconAppearance {
  iconPaths?: string[];
  path?: string;
  symbol?: string;
}

/** Maximum byte length for a custom 24x24 SVG path string. */
export const MAX_PLUGIN_ICON_PATH_LENGTH = 4096;

/**
 * Validates that `raw` is a safe SVG path `d` string using only path commands supported natively by both
 * iOS (`SVGPath`) and Android (`PathParser`): M, L, H, V, C, Q, A, Z (absolute or relative) plus numbers/separators.
 */
export function isSafeSvgPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PLUGIN_ICON_PATH_LENGTH) {
    return false;
  }
  if (!/^[Mm]/.test(trimmed)) return false;
  return /^[MmLlHhVvCcQqAaZz0-9.,+\-\s]+$/.test(trimmed);
}

/**
 * Curated Lucide 24x24 SVG paths (`lucide-static`, ISC) for common plugin icon symbols so the host can resolve
 * named symbols without requiring an app update for each new plugin icon.
 */
const LUCIDE_PLUGIN_ICONS: Readonly<Record<string, readonly string[]>> = {
  ghost: [
    "M15 10v1",
    "M7.528 20.472a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.114 1.114a1.4 1.4 0 0 0 2.414-1V10a8 8 0 0 0-16 0v10.586a1.4 1.4 0 0 0 2.414 1z",
    "M9 10v1",
  ],
  phantom: [
    "M15 10v1",
    "M7.528 20.472a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.114 1.114a1.4 1.4 0 0 0 2.414-1V10a8 8 0 0 0-16 0v10.586a1.4 1.4 0 0 0 2.414 1z",
    "M9 10v1",
  ],
  flame: [
    "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z",
  ],
  zap: [
    "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z",
  ],
  bot: [
    "M12 8V4H8",
    "M4 8h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M2 14h2",
    "M20 14h2",
    "M15 13v2",
    "M9 13v2",
  ],
  terminal: ["M12 19h8", "m4 17 6-6-6-6"],
  "eye-off": [
    "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",
    "M14.084 14.158a3 3 0 0 1-4.242-4.242",
    "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",
    "m2 2 20 20",
  ],
};

/**
 * Resolves a plugin's `appearance` into safe 24x24 SVG path strings for native rendering across iOS, Mac, and Android.
 * Custom `appearance.path` wins over `appearance.symbol`.
 */
export function resolvePluginIconPaths(
  appearance?: PluginIconAppearance
): string[] | undefined {
  if (!appearance) return undefined;
  if (appearance.path !== undefined) {
    const trimmed = appearance.path.trim();
    if (isSafeSvgPath(trimmed)) return [trimmed];
  }
  const key = appearance.symbol?.trim().toLowerCase();
  if (key !== undefined && key !== "") {
    const paths = LUCIDE_PLUGIN_ICONS[key];
    if (paths !== undefined) {
      return [...paths];
    }
  }
  return undefined;
}

/** Attaches server-resolved `iconPaths` to `appearance` when available. */
export function withResolvedPluginIcon<T extends PluginIconAppearance>(
  appearance?: T
): (T & { iconPaths?: string[] }) | undefined {
  if (!appearance) return undefined;
  const iconPaths = resolvePluginIconPaths(appearance);
  return iconPaths ? { ...appearance, iconPaths } : appearance;
}

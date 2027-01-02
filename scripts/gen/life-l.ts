// Life's L everywhere it is drawn, from its one outline (`assets/brand/life-l.svg`, kept as drawn, at full size). Each
// place keeps the outline's `d` byte for byte and gets only its own placement, drawn at `MARK_SCALE` of the size it was
// first placed at, about the same centre. `bun scripts/gen/draw-life-l.ts` writes every copy, the text files and the
// pictures; this file's test fails on a stale one. Every place is listed in assets/brand/README.md.
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import svgpath from "svgpath";

const ROOT = join(import.meta.dir, "../..");
const SCALE_TOKEN = /--mark-scale:\s*(?<scale>[\d.]+);/u;
const OUTLINE_D = /d="(?<d>[^"]+)"/u;
/** Decimals a file writes a position with, and a scale with. */
const POSITION_DIGITS = 2;
const SCALE_DIGITS = 4;
/** The phone glyph's grid: the L's full height spans 22 of its 24 points (1 to 23). */
const GLYPH_L_HEIGHT = 22;
const OUTLINE_HEIGHT = 625;

/** The L in a setup mark and the menu bar's flag dot, in points at full size (`LifeLSize.swift`). */
const SETUP_MARK_FULL = 22;
const MENU_BAR_DOT_FULL = 7;

/** How big the L is drawn, against the size each place first drew it at: the brand's `--mark-scale` (`tokens.css`). */
const MARK_SCALE = Number(
  SCALE_TOKEN.exec(await Bun.file(join(ROOT, "assets/brand/tokens.css")).text())
    ?.groups?.scale
);
if (!(MARK_SCALE > 0)) {
  throw new Error("assets/brand/tokens.css has no --mark-scale");
}

/** The outline, in its own units: y up, the foot on 0. */
const LIFE_L_OUTLINE: string =
  OUTLINE_D.exec(await Bun.file(join(ROOT, "assets/brand/life-l.svg")).text())
    ?.groups?.d ?? "";
if (!LIFE_L_OUTLINE) {
  throw new Error("assets/brand/life-l.svg has no outline");
}

/** The centre of the outline's box, in its units. Pure. */
const centreOf = (d: string): { x: number; y: number } => {
  const xs: number[] = [];
  const ys: number[] = [];
  svgpath(d)
    .abs()
    .iterate((segment: (string | number)[]): void => {
      const [command] = segment;
      const values = segment.filter((v): v is number => typeof v === "number");
      if (command === "H") {
        xs.push(...values);
      } else if (command === "V") {
        ys.push(...values);
      } else {
        for (const [i, v] of values.entries()) {
          (i % 2 ? ys : xs).push(v);
        }
      }
    });
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
};
const CENTRE = centreOf(LIFE_L_OUTLINE);

/**
 * Where a place draws the outline at full size: `translate(x y) scale(scale -scale)`, the right way up in a y-down
 * picture.
 */
interface Placement {
  scale: number;
  x: number;
  y: number;
}

/** The placement at `MARK_SCALE`, about the same centre. Pure. */
const markPlacementOf = (full: Placement): Placement => {
  const scale = full.scale * MARK_SCALE;
  return {
    scale,
    x: full.x + (full.scale - scale) * CENTRE.x,
    y: full.y - (full.scale - scale) * CENTRE.y,
  };
};

/** A number as a file writes it: at most `digits` decimals, no trailing zeros. Pure. */
const numberOf = (n: number, digits: number): string =>
  String(Number(n.toFixed(digits)));

/** An SVG `transform` for a full placement, at `MARK_SCALE`. Pure. */
const markTransformOf = (full: Placement): string => {
  const { scale, x, y } = markPlacementOf(full);
  return `translate(${numberOf(x, POSITION_DIGITS)} ${numberOf(y, POSITION_DIGITS)}) scale(${numberOf(scale, SCALE_DIGITS)} ${numberOf(-scale, SCALE_DIGITS)})`;
};

/** Each place's full-size placement, as it was first drawn. */
const PLACEMENTS: Record<
  | "androidLauncher"
  | "androidNotification"
  | "icon"
  | "iphoneIcon"
  | "launch"
  | "phoneGlyph"
  | "phoneSymbol"
  | "tab"
  | "tray",
  Placement
> = {
  /** The Android launcher's adaptive foreground (and monochrome icon), on its 1536 grid. */
  androidLauncher: { scale: 1.024, x: 510.38, y: 1088 },
  /** The Android notification's small icon, on a 625 square. */
  androidNotification: { scale: 1, x: 66, y: 625 },
  /** The icon (`assets/icon/icon.svg`, also the Mac's through `app.svg`, and the connector's), on 1024. */
  icon: { scale: 1.024, x: 254.38, y: 832 },
  /** The iPhone icon's glyph layer (`AppIcon.icon`), on 1024. */
  iphoneIcon: { scale: 0.9933, x: 267.69, y: 822.4 },
  /** The iPhone launch screen's L, on the outline's own box (`0 0 492 625`). */
  launch: { scale: 1, x: 0, y: 625 },
  /** `Glyph(.life)` on the phone, on its 24 grid. */
  phoneGlyph: { scale: GLYPH_L_HEIGHT / OUTLINE_HEIGHT, x: 3.337, y: 23 },
  /**
   * `life.mark`, the symbol iOS draws on its controls: at the brand's size the L stands exactly on the outer edges of
   * the Small template's capital line and baseline, as a capital letter does.
   */
  phoneSymbol: { scale: 0.14556, x: 1411.319, y: 706.258 },
  /** The iPhone's Life tab, in its padded box (`-20 -20 532 665`). */
  tab: { scale: 1, x: 0, y: 625 },
  /** The Windows tray, on its 512 square. */
  tray: { scale: 0.39, x: 160, y: 377.75 },
};

/** In the catalog the app and its widgets both hold. */
const PHONE_SYMBOL =
  "apps/ios/Shared/ProviderMarks.xcassets/life.mark.symbolset/life.mark.svg";

const GENERATED =
  "Generated by scripts/gen/draw-life-l.ts from assets/brand/life-l.svg. Do not edit.";

/** The outline with its placement in the numbers: SwiftUI's `SVGPath` takes no transform, nor should a symbol. */
const placedPathOf = (full: Placement): string => {
  const { scale, x, y } = markPlacementOf(full);
  return svgpath(LIFE_L_OUTLINE)
    .matrix([scale, 0, 0, -scale, x, y])
    .round(POSITION_DIGITS)
    .toString();
};

/** An Android vector drawable of the L: the outline verbatim in a placed group. */
const androidXmlOf = (
  comment: string,
  size: { dp: number; viewport: number },
  full: Placement
): string => {
  const { scale, x, y } = markPlacementOf(full);
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${comment} ${GENERATED} -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${size.dp}dp" android:height="${size.dp}dp"
    android:viewportWidth="${size.viewport}" android:viewportHeight="${size.viewport}">
    <group android:translateX="${numberOf(x, POSITION_DIGITS)}" android:translateY="${numberOf(y, POSITION_DIGITS)}" android:scaleX="${numberOf(scale, SCALE_DIGITS)}" android:scaleY="${numberOf(-scale, SCALE_DIGITS)}">
        <path android:fillColor="#FFFFFF" android:pathData="${LIFE_L_OUTLINE}" />
    </group>
</vector>
`;
};

/** Characters of path words on one line of the generated Swift file. */
const SWIFT_LINE_WORDS = 90;

/** A long SVG path as a Swift multi-line string's lines, broken at spaces (`\\` joins them), so no format check is switched off. */
const swiftLinesOf = (path: string): string => {
  const lines: string[] = [];
  let line = "";
  for (const word of path.split(" ")) {
    if (line !== "" && line.length + word.length > SWIFT_LINE_WORDS) {
      lines.push(`        ${line} \\`);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  lines.push(`        ${line}`);
  return lines.join("\n");
};

/**
 * Variable SF Symbols v3 weight anchors (`Ultralight-S`, `Regular-S`, `Black-S`): ControlWidget on the Lock Screen
 * and Control Center asks CoreUI for interpolated weights/scales and renders blank if only `Regular-M` is present.
 */
const SYMBOL_ANCHORS = [
  { dx: -890, id: "Ultralight-S", left: 510, right: 606 },
  { dx: 0, id: "Regular-S", left: 1400, right: 1496 },
  { dx: 1484, id: "Black-S", left: 2884, right: 2980 },
] as const;

/** An SF Symbols variable template (v3) holding the L across the three weight anchors iOS needs for controls. */
const symbolSvgOf = (): string => {
  const margins = SYMBOL_ANCHORS.map(
    ({ id, left, right }) =>
      `  <line id="left-margin-${id}" x1="${left}" x2="${left}" y1="600.79" y2="720.12" stroke="#00AEEF" stroke-width="0.5"/>\n` +
      `  <line id="right-margin-${id}" x1="${right}" x2="${right}" y1="600.79" y2="720.12" stroke="#00AEEF" stroke-width="0.5"/>`
  ).join("\n");
  const symbols = SYMBOL_ANCHORS.map(({ dx, id }) => {
    const path = placedPathOf({
      ...PLACEMENTS.phoneSymbol,
      x: PLACEMENTS.phoneSymbol.x + dx,
    });
    return `  <g id="${id}">\n   <path d="${path}"/>\n  </g>`;
  }).join("\n");
  return `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="3300" height="2200">
 <!-- ${GENERATED} -->
 <g id="Notes">
  <text id="template-version" x="2950" y="1200">Template v.3.0</text>
 </g>
 <g id="Guides">
  <line id="Baseline-S" x1="263" x2="3036" y1="696" y2="696" stroke="#27aae1" stroke-width="0.5"/>
  <line id="Capline-S" x1="263" x2="3036" y1="625.541" y2="625.541" stroke="#27aae1" stroke-width="0.5"/>
  <line id="Baseline-M" x1="263" x2="3036" y1="1126" y2="1126" stroke="#27aae1" stroke-width="0.5"/>
  <line id="Capline-M" x1="263" x2="3036" y1="1055.54" y2="1055.54" stroke="#27aae1" stroke-width="0.5"/>
  <line id="Baseline-L" x1="263" x2="3036" y1="1556" y2="1556" stroke="#27aae1" stroke-width="0.5"/>
  <line id="Capline-L" x1="263" x2="3036" y1="1485.54" y2="1485.54" stroke="#27aae1" stroke-width="0.5"/>
${margins}
 </g>
 <g id="Symbols">
${symbols}
 </g>
</svg>
`;
};

/** Each text file the L is drawn in, by its path from the root, with its contents. */
const markFilesOf = (): Record<string, string> => ({
  "apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml":
    androidXmlOf(
      "Life's L, placed in the adaptive icon's safe zone.",
      { dp: 108, viewport: 1536 },
      PLACEMENTS.androidLauncher
    ),
  "apps/android/app/src/main/res/drawable/ic_mark.xml": androidXmlOf(
    "The L alone, for the notification.",
    { dp: 24, viewport: 625 },
    PLACEMENTS.androidNotification
  ),
  "apps/ios/Life/AppIcon.icon/Assets/glyph.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><!-- ${GENERATED} --><g fill="#000000"><path d="${LIFE_L_OUTLINE}" transform="${markTransformOf(PLACEMENTS.iphoneIcon)}"/></g></svg>
`,
  "apps/ios/Life/Marks.xcassets/tab.life.imageset/tab.life.svg": `<svg viewBox="-20 -20 532 665" width="20" height="25" xmlns="http://www.w3.org/2000/svg">
  <!-- ${GENERATED} -->
  <path d="${LIFE_L_OUTLINE}" fill="#000" transform="${markTransformOf(PLACEMENTS.tab)}"/>
</svg>
`,
  [PHONE_SYMBOL]: symbolSvgOf(),
  "apps/ios/LifeUI/Design/LifeLMark.swift": `// ${GENERATED}

/// Life's L on \`Glyph\`'s 24 grid, the right way up, at the size every place draws it (\`MARK_SCALE\`).
internal enum LifeLMark {
    internal static let path: String = """
${swiftLinesOf(placedPathOf(PLACEMENTS.phoneGlyph))}
        """
}
`,
  "apps/mac/Sources/LifeApp/LifeLSize.swift": `// Generated by scripts/gen/draw-life-l.ts from assets/brand/tokens.css (--mark-scale). Do not edit.

import CoreGraphics

/// Sizes that follow Life's L, in whole points at the brand's \`--mark-scale\`.
enum LifeLSize {
    /// The L in a setup mark: ${SETUP_MARK_FULL} at full size.
    static let setupMark: CGFloat = ${Math.round(SETUP_MARK_FULL * MARK_SCALE)}
    /// The menu bar L's flag dot: ${MENU_BAR_DOT_FULL} at full size, so it always covers as much of the L.
    static let menuBarDot: CGFloat = ${Math.round(MENU_BAR_DOT_FULL * MARK_SCALE)}
}
`,
  "assets/icon/icon.svg": `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <title>Life</title>
  <!-- ${GENERATED} -->
  <rect fill="#181818" height="1024" rx="225" width="1024" />
  <path
    d="${LIFE_L_OUTLINE}"
    fill="#ffffff"
    id="l"
    transform="${markTransformOf(PLACEMENTS.icon)}"
  />
</svg>
`,
});

/** The brand's black, cream, ink and flag (`tokens.css`), as the pictures below draw them. */
const BLACK = "#000000";
const CREAM = "#fff8ea";
const INK = "#0d0e11";
const FLAG = "#f0896f";

/** The L in one colour at a placement. Pure. */
const lOf = (fill: string, full: Placement): string =>
  `<path d="${LIFE_L_OUTLINE}" fill="${fill}" transform="${markTransformOf(full)}"/>`;

/**
 * The tray's square: the mark the Mac's menu bar shows (the flag's dot top right, clear of the L's foot, while something
 * needs him). Pure.
 */
const traySvgOf = (dot: boolean): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="${BLACK}"/>${lOf(CREAM, PLACEMENTS.tray)}${dot ? `<circle cx="404" cy="108" r="68" fill="${FLAG}"/>` : ""}</svg>`;

/** The launch screen's L alone, on the outline's own box. Pure. */
const launchSvgOf = (fill: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 492 625">${lOf(fill, PLACEMENTS.launch)}</svg>`;

const ICON_DOCUMENT = "apps/ios/Life/AppIcon.icon";
const SVG_WRAPPER = /^<svg[^>]*>|<\/svg>\s*$/gu;

/** Each drawing the pictures are made from: `draw-life-l.ts` renders them at each place's sizes. */
const pictureDrawingsOf = async (): Promise<
  Record<
    "icon" | "launchDark" | "launchLight" | "tray" | "trayBroken" | "webApp",
    string
  >
> => {
  const glow = await Bun.file(
    join(ROOT, ICON_DOCUMENT, "Assets/glow.svg")
  ).text();
  return {
    icon: markFilesOf()["assets/icon/icon.svg"] ?? "",
    launchDark: launchSvgOf(CREAM),
    launchLight: launchSvgOf(INK),
    tray: traySvgOf(false),
    trayBroken: traySvgOf(true),
    /** The iPhone icon, flat on black: the design app's. */
    webApp: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BLACK}"/>${lOf(CREAM, PLACEMENTS.iphoneIcon)}${glow.replaceAll(SVG_WRAPPER, "")}</svg>`,
  };
};

/** Where `draw-life-l.ts` records what it last drew the pictures from. */
const PICTURES_DRAWN_FROM = "assets/brand/pictures-drawn-from.sha256";

/**
 * One hash of all the pictures are drawn from. A renderer's bytes differ between machines, so the test compares this
 * with the recorded one instead of the pictures.
 */
const pictureSourceHashOf = async (): Promise<string> => {
  const document = await Bun.file(
    join(ROOT, ICON_DOCUMENT, "icon.json")
  ).text();
  const glyph = markFilesOf()[`${ICON_DOCUMENT}/Assets/glyph.svg`];
  return sha256Hex(
    JSON.stringify([await pictureDrawingsOf(), document, glyph])
  );
};

export type { Placement };
export {
  ICON_DOCUMENT,
  LIFE_L_OUTLINE,
  MARK_SCALE,
  markFilesOf,
  markPlacementOf,
  PHONE_SYMBOL,
  pictureDrawingsOf,
  pictureSourceHashOf,
  PICTURES_DRAWN_FROM,
  PLACEMENTS,
};

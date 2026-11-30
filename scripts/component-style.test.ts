// Source-only style ratchet. The exception inventory records today's exact declarations/uses, not approval of their look.
// Network chat, system notification/QR, aura geometry and legacy deviations stay as drawn until a design decision.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

const SYSTEM = "docs/design/system";
const IOS = "apps/lifelog/apps/ios";
const EXCEPTIONS = "scripts/component-style-exceptions.json";
const read = (path: string) => readFileSync(join(LIFE_CODE_DIR, path), "utf8");
const comments = /\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm;
const colour =
  /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?)\([^;{}"']+?\)/gi;
const cssProperty = /(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)(?=[;{}])/gm;
const number = /(?<![\w.-])-?(?:\d*\.)?\d+(?:px|pt|rem|em|%)?\b/g;
const cssMetric =
  /^(?:font(?:-size|-weight|-family)?|(?:row-|column-)?gap|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|(?:min-|max-)?(?:width|height)|border(?:-[\w-]+)?-radius|opacity|stroke-width|border-width|outline-width|letter-spacing)$/;
const namedColour =
  /\b(?:white|black|red|blue|green|yellow|orange|purple|pink|gray|grey|cyan|magenta|brown|teal|indigo|mint|clear|rebeccapurple|aliceblue|lime|navy|silver|gold|coral|tomato|salmon)\b/i;
const colourProperty =
  /color|background|(?:box|text)-shadow|(?:^|-)border|outline|fill|stroke/;
const IMPORTANT = /!important$/;
const FONT_WEIGHT = /\b(?:bold|normal|bolder|lighter)\b/;
const SPACE = /\s+/g;
const TOKEN_REFERENCE = /^var\(--([\w-]+)\)$/;
const NON_PRODUCTION = /\/(?:Fixtures|Tests)\/|(?:Previews|Catalog)\.swift$/;
const RGB_TRIPLE = /"\d{1,3},\d{1,3},\d{1,3}"/g;
const RGB_VALUE = /^\d{1,3},\s*\d{1,3},\s*\d{1,3}$/;
const SUCCESS_COLOUR = /\.okt\{[^}]*color:var\(--ok\)/;
const CHECKED_PALETTE =
  /static let \w+ = token\(dark: 0x\w+, light: 0x\w+\)|\("[a-z]+", token\(dark: 0x\w+, light: 0x\w+\)\)|static let (?:tint|glass|wash) = fg\.opacity\([0-9.]+\)/g;
const RAW_COLOUR_KEYWORD =
  /^(?!inherit$|initial$|unset$|revert$|currentColor$|transparent$|none$)[a-z]+$/i;
const UI_IMPORT = /import (?:SwiftUI|UIKit|AppKit)\b/;
const withoutVars = (s: string) => s.replace(/var\(--[\w-]+\)/g, "");

function cssLiterals(source: string) {
  const literals: string[] = [];
  for (const [, property = "", value = ""] of source.matchAll(cssProperty)) {
    const raw = withoutVars(value);
    if (
      colour.test(raw) ||
      RGB_VALUE.test(raw) ||
      (colourProperty.test(property) &&
        (namedColour.test(raw) ||
          RAW_COLOUR_KEYWORD.test(raw.replace("!important", "").trim())))
    ) {
      literals.push(`${property}: ${value}`);
    }
    colour.lastIndex = 0;
    // Zero and 100% are layout primitives, not a new size on the scale. Fully transparent/opaque is also a state.
    if (
      cssMetric.test(property) &&
      ((raw.match(number) ?? []).some(
        (n) => !["0", "0px", "100%"].includes(n)
      ) ||
        (property === "font-family" && raw.trim()) ||
        (property === "font-weight" && FONT_WEIGHT.test(raw)))
    ) {
      literals.push(`${property}: ${value}`);
    }
  }
  return literals;
}

// Match source-level values, not pixels. Include extension and Shared UI, while skipping fixtures and debug catalogs.
const swiftRules = [
  /\b(?:Color|UIColor|CGColor|Palette\.token)\s*\([^)]*\)/g,
  /\b(?:0x[0-9a-fA-F]{6,8}|Color\.(?:white|black|red|blue|green|yellow|orange|purple|pink|gray|cyan|mint|indigo|teal|brown|primary|secondary))\b/g,
  /\.(?:foregroundStyle|foregroundColor|background|fill|stroke|tint)\(\s*\.(?:white|black|red|blue|green|yellow|orange|purple|pink|gray|cyan|mint|indigo|teal|brown|primary|secondary)\b/g,
  /\.font\(\s*\.(?:system\([^)]*\)|custom\([^)]*\)|(?:largeTitle|title\d?|headline|body|callout|subheadline|footnote|caption\d?)\b)/g,
  /\bUIFont\.(?:systemFont|monospacedSystemFont|monospacedDigitSystemFont)\([^)]*\)|\.(?:fontWeight|bold)\([^)]*\)/g,
  /\b(?:spacing|horizontalSpacing|verticalSpacing|(?:min|max|ideal)?[Ww]idth|(?:min|max|ideal)?[Hh]eight|cornerRadius|lineWidth):\s*-?\d+(?:\.\d+)?/g,
  /\.(?:padding|opacity|tracking|kerning|lineSpacing|cornerRadius)\(\s*(?:\.\w+,\s*)?-?\d+(?:\.\d+)?/g,
  /\.padding\(\s*(?:\.\w+)?\s*\)/g,
];

function countsOf(values: string[]) {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = value.replace(SPACE, " ").trim();
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

// These paired roles are already present in both surfaces. Do not settle their differing values by guessing.
function pairedDifferences() {
  const css = read(`${SYSTEM}/system.css`);
  const tokens = read("assets/brand/tokens.css");
  const resolve = (value: string): string => {
    const name = TOKEN_REFERENCE.exec(value)?.[1];
    return name
      ? resolve(tokens.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1] ?? "")
      : value;
  };
  const pairs = [
    [".a-dec .disc", "width", "--disc"],
    [".a-dec .disc", "height", "--disc"],
    [".hero .disc", "width", "--ask-disc"],
    [".hero .disc", "height", "--ask-disc"],
    [".xyn button", "height", "--tap-target"],
    [".box", "border-radius", "--block-radius"],
    [".xsay-t", "font-size", "--text-header"],
    [".a-dec b", "font-weight", "--weight-strong"],
    [".fr.outdated", "opacity", "--opacity-faded"],
    [".a-dec.outdated", "opacity", "--opacity-faded"],
    [".s-card", "padding", "--card-padding"],
    [".s-card", "border-radius", "--block-radius"],
    [".sw", "width", "--switch-width"],
    [".sw", "height", "--switch-height"],
    [".sw::after", "width", "--switch-knob"],
    [".sw::after", "height", "--switch-knob"],
  ];
  return pairs.flatMap(([selector, property, token]) => {
    const body = css.split(`\n${selector}{`)[1]?.split("}")[0] ?? "";
    const actual = resolve(
      `;${body}`
        .match(new RegExp(`;${property}:([^;]+)`))?.[1]
        ?.replace(IMPORTANT, "") ?? "missing"
    );
    const expected = resolve(`var(${token})`);
    return Number(actual) === Number(expected) || actual === expected
      ? []
      : [
          selector +
            " " +
            property +
            ": " +
            actual +
            " vs " +
            token +
            " (" +
            expected +
            ")",
        ];
  });
}

function currentExceptions() {
  const files = repoFiles(
    LIFE_CODE_DIR,
    [
      SYSTEM,
      `${IOS}/Lifelog`,
      `${IOS}/Shared`,
      `${IOS}/Kit/Sources`,
      `${IOS}/Watch`,
      `${IOS}/Widgets`,
      `${IOS}/NotificationContent`,
      `${IOS}/NotificationService`,
    ],
    [".css", ".js", ".swift"]
  );
  return Object.fromEntries(
    [
      ["unresolved design/app roles", countsOf(pairedDifferences())] as const,
      ...files
        .filter((path) => !NON_PRODUCTION.test(path))
        .map((path) => {
          const source = read(path).replace(comments, "");
          let values: string[];
          if (path.endsWith(".css")) {
            values = cssLiterals(source);
          } else if (path.endsWith(".js")) {
            values = [
              ...source.matchAll(colour),
              ...source.matchAll(RGB_TRIPLE),
            ].map((m) => m[0]);
          } else if (path.includes("/Kit/") && !UI_IMPORT.test(source)) {
            values = [];
          } else {
            const swift = path.endsWith("/Shared/Palette.swift")
              ? source.replace(CHECKED_PALETTE, "")
              : source;
            values = swiftRules.flatMap((rule) => swift.match(rule) ?? []);
          }
          return [path, countsOf(values)] as const;
        })
        .filter(([, counts]) => Object.keys(counts).length),
    ].filter(([, counts]) => Object.keys(counts).length)
  );
}

test("literal styles in library CSS, renderers and native UI are exact shrinking exceptions", () => {
  expect(currentExceptions()).toEqual(JSON.parse(read(EXCEPTIONS)));
});

test("style exception counts never increase from the default branch", () => {
  const main = Bun.spawnSync(["git", "show", `origin/main:${EXCEPTIONS}`], {
    cwd: LIFE_CODE_DIR,
  });
  if (!main.success) {
    return; // First landing, as with the props and not-designed-yet exceptions.
  }
  const before = JSON.parse(main.stdout.toString()) as Record<
    string,
    Record<string, number>
  >;
  const after = currentExceptions();
  const increases = Object.entries(after).flatMap(([path, counts]) =>
    Object.entries(counts)
      .filter(([value, count]) => count > (before[path]?.[value] ?? 0))
      .map(([value]) => [path, value])
  );
  expect(increases).toEqual([]);
});

test("library status and selected controls use the semantic palette", () => {
  const css = read(`${SYSTEM}/system.css`);
  for (const [selector, declarations] of [
    [".td", ["color:var(--flag)"]],
    [".prim", ["background:var(--fg)", "color:var(--on)"]],
    [".xyn button.rec", ["background:var(--fg)", "color:var(--on)"]],
    ['.sw[aria-checked="true"]', ["background:var(--fg)"]],
    [
      '.vals button[aria-pressed="true"]',
      ["background:var(--fg)", "color:var(--on)"],
    ],
  ] as const) {
    const rule = css.split(`\n${selector}{`)[1]?.split("}")[0] ?? "";
    for (const declaration of declarations) {
      expect(rule).toContain(declaration);
    }
  }
  expect(css).toMatch(SUCCESS_COLOUR);
  const pieces = read(`${IOS}/Lifelog/DesignSystem/Pieces.swift`);
  expect(pieces).toContain("isFilled ? Palette.on : Palette.fg");
  expect(pieces).toContain("case .ok: Palette.ok");
  expect(pieces).toContain("case .flag: Palette.flag");
  expect(pieces).toContain("isOn ? Palette.fg : Palette.glass");
  expect(read(`${IOS}/Lifelog/Edge/EdgeView.swift`)).toContain(
    '("Life blue", Palette.ai)'
  );
});

test("style scans count literals, not named values, including multiline and nested calls", () => {
  expect(
    cssLiterals(
      ".a{padding:var(--space-s);gap:7px;color:var(--fg);background:#fff;opacity:.4}"
    )
  ).toEqual(["gap: 7px", "background: #fff", "opacity: .4"]);
  const swift =
    "VStack(\n spacing: 7) .padding(Metrics.Spacing.s).frame(minHeight: 23).foregroundStyle(Palette.fg)";
  expect(swiftRules.flatMap((rule) => swift.match(rule) ?? [])).toEqual([
    "spacing: 7",
    "minHeight: 23",
  ]);
});

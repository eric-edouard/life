import { expect, test } from "bun:test";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

import { C, RADIUS, SANS } from "@life/server/src/memory/email";

// Life's brand has one source, assets/brand/tokens.css; the email and the app, which can't read it, copy its values.
// This fails when a copy drifts from it.
const asset = (path: string) => Bun.file(join(LIFE_CODE_DIR, path)).text();
const tokens = await asset("assets/brand/tokens.css");
// Each colour is `#light` or `light-dark(#light, #dark)`.
const tokenColours = [
  ...tokens.matchAll(
    /--([a-z]+):\s*(?:light-dark\()?(#[0-9a-f]{6})(?:,\s*(#[0-9a-f]{6}))?/g
  ),
];
const light = Object.fromEntries(tokenColours.map((m) => [m[1], m[2]]));
const dark = Object.fromEntries(
  tokenColours.filter((m) => m[3]).map((m) => [m[1], m[3]])
);
const hex = (n: string) => `#${n.slice(2)}`;
const HEX_COLOUR = /#[0-9a-f]{6}\b|0x[0-9a-f]{6}\b/i;
const L_OUTLINE = /d="(M14 0[^"]+)"/;

test("the email's colours are tokens.css's", () => {
  for (const [name, value] of Object.entries(C)) {
    expect([name, value]).toEqual([name, light[name] ?? "not a token"]);
  }
});

// The tokens the app copies, each under the token's own name.
const copied = [
  "ai",
  "bg",
  "faint",
  "fg",
  "flag",
  "muted",
  "ok",
  "on",
  "paper",
  "tile",
];

test("the app's colours are tokens.css's, light and dark", async () => {
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const pairs = [
    ...swift.matchAll(
      /static let (\w+) = Color\(light: (0x\w+), dark: (0x\w+)\)/g
    ),
  ];
  expect(pairs.map((m) => m[1]).toSorted()).toEqual(copied);
  for (const [, name = "", l = "", d = ""] of pairs) {
    expect([name, hex(l), hex(d)]).toEqual([
      name,
      light[name],
      dark[name] ?? light[name],
    ]);
  }
});

// The light page inside Life's window (the invite's mail) copies the light theme's tokens under the camelCase of their name (`auraSky` is
// `--aura-sky`).
const kebab = (name: string) =>
  name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

test("the app's light tokens are tokens.css's", async () => {
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const page = [
    ...swift.matchAll(
      /static let (\w+) = Color\(nsColor: colour\((0x[0-9a-f]{6})\)\)/g
    ),
  ];
  expect(page.length).toBeGreaterThan(0);
  for (const [, name = "", value = ""] of page) {
    const token = kebab(name);
    const tokenLight = tokens.match(
      new RegExp(`--${token}:\\s*(?:light-dark\\()?(#[0-9a-f]{6})`)
    )?.[1];
    expect([token, tokenLight]).toEqual([token, hex(value)]);
  }
});

test("the phone's palette is tokens.css's, light and dark", async () => {
  const swift = await asset("apps/lifelog/apps/ios/Shared/Palette.swift");
  const pairs = [
    ...swift.matchAll(
      /static let (\w+) = token\(dark: (0x\w+), light: (0x\w+)\)/g
    ),
  ];
  const names = Object.keys(light).filter((n) => n in dark);
  expect(pairs.map((m) => m[1]).toSorted()).toEqual(names.toSorted());
  for (const [, name = "", d = "", l = ""] of pairs) {
    expect([name, hex(d), hex(l)]).toEqual([name, dark[name], light[name]]);
  }
});

test("the phone's tint, glass, wash, aura colours, radii are tokens.css's", async () => {
  const swift = await asset("apps/lifelog/apps/ios/Shared/Palette.swift");
  for (const name of ["tint", "glass", "wash"]) {
    const percent = tokens.match(
      new RegExp(`--${name}:\\s*color-mix\\(in srgb, var\\(--fg\\) (\\d+)%`)
    )?.[1];
    const opacity = swift.match(
      new RegExp(`static let ${name} = fg\\.opacity\\(([0-9.]+)\\)`)
    )?.[1];
    expect([name, Number(opacity)]).toEqual([name, Number(percent) / 100]);
  }
  const aura = [
    ...tokens.matchAll(
      /--aura-([a-z]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/g
    ),
  ].map((m) => [m[1], m[3], m[2]]);
  const copies = [
    ...swift.matchAll(
      /\("([a-z]+)", token\(dark: (0x\w+), light: (0x\w+)\)\)/g
    ),
  ].map((m) => [m[1], hex(m[2] ?? ""), hex(m[3] ?? "")]);
  expect(aura.length).toBe(8);
  expect(copies).toEqual(aura);
  const metrics = await asset("apps/lifelog/apps/ios/Shared/Metrics.swift");
  for (const [swiftName, cssName] of [
    ["control", "control"],
    ["block", "block"],
    ["sheet", "panel"],
  ] as const) {
    const swiftRadius = metrics.match(
      new RegExp(`static let ${swiftName}: CGFloat = (\\d+)`)
    )?.[1];
    const cssRadius = tokens.match(
      new RegExp(`--${cssName}-radius:\\s*([\\d.]+)px`)
    )?.[1];
    expect([swiftName, Number(swiftRadius)]).toEqual([
      swiftName,
      Number.parseFloat(cssRadius ?? ""),
    ]);
  }
});

test("the email's and the app's radii and the email's font stack are tokens.css's", async () => {
  const value = (name: string) =>
    tokens.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1] ?? "";
  const px = (name: string) => Number.parseFloat(value(name));
  expect(RADIUS).toEqual({
    control: px("control-radius"),
    panel: px("panel-radius"),
  });
  const stack = (s: string) => s.replaceAll(/["'\s]/g, "");
  expect(stack(SANS)).toEqual(stack(value("sans")));
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const radius = (name: string) =>
    Number(
      swift.match(new RegExp(`static let ${name}: CGFloat = (\\d+)`))?.[1]
    );
  for (const [swiftName, cssName] of [
    ["control", "control"],
    ["block", "block"],
  ] as const) {
    expect([swiftName, radius(swiftName)]).toEqual([
      swiftName,
      px(`${cssName}-radius`),
    ]);
  }
});

test("no colour is written anywhere else: every hex colour is in tokens.css or a checked copy", async () => {
  const allowed = new Set([
    "apps/mac/Sources/LifeApp/Brand.swift",
    "assets/brand/tokens.css",
    "apps/server/src/memory/email.ts",
    "apps/lifelog/apps/ios/Shared/Palette.swift",
  ]);
  const read = repoFiles(
    LIFE_CODE_DIR,
    [
      "apps/server/src",
      "assets",
      "apps/mac/Sources",
      "apps/lifelog/apps/ios/Shared",
    ],
    ".ts .tsx .js .css .html .swift .json .jsonl .md".split(" ")
  );
  expect(read).toContain("apps/server/src/memory/email.ts");
  const texts = await Promise.all(read.map(asset));
  const strays = read.filter(
    (path, i) => !allowed.has(path) && HEX_COLOUR.test(texts[i] ?? "")
  );
  expect(strays).toEqual([]);
});

test("the L is one outline: the icons', the wordmark's and the menu bar's are the same", async () => {
  const outline = async (path: string) =>
    (await asset(path)).match(L_OUTLINE)?.[1];
  const l = await outline("assets/brand/life-l.svg");
  expect(l).toBeTruthy();
  expect([
    await outline("assets/brand/life.svg"),
    await outline("assets/icon/icon.svg"),
    await outline(
      "apps/lifelog/apps/ios/Lifelog/AppIcon.icon/Assets/glyph.svg"
    ),
  ]).toEqual([l, l, l]);
});

const TOKEN_REFERENCE = /^var\(--([\w-]+)\)$/;
const PX_VALUE = /^\d+(?:\.\d+)?px$/;
const WEIGHT_VALUE = /^\d+$/;
const FONT_REGISTRATION =
  /<key>UIAppFonts<\/key>\s*<array>\s*<string>Manrope.ttf<\/string>/;
const SWITCH_TRACK = /switchTrack = CGSize\(width: (\d+), height: (\d+)\)/;
const TYPE_FLAGS: Record<string, string> = {
  digits: ", hasFixedDigits: true",
  mono: ", isMono: true",
};

const value = (name: string): string => {
  const raw = tokens.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1] ?? "";
  const reference = TOKEN_REFERENCE.exec(raw)?.[1];
  return reference ? value(reference) : raw;
};

// Membership alone cannot detect swapped roles. Compare each name, including the mono and fixed-digit steps.
test("each phone type step uses its named brand size and weight", async () => {
  const type = await asset(
    "apps/lifelog/apps/ios/Lifelog/DesignSystem/Typography.swift"
  );
  const roles = {
    body15: "body body",
    bodyBold: "body bold",
    bodyStrong: "body strong",
    codeBlock: "heading body mono",
    codeInline: "line body mono",
    greeting: "greeting strong",
    header: "header bold",
    heading: "heading strong",
    idea: "idea strong",
    line: "line body",
    lineStrong: "line strong",
    meta: "meta body",
    metaStrong: "meta bold",
    monoDetail: "meta body digits",
    monoSmall: "meta body digits",
    monoTime: "heading body digits",
    profileName: "profile bold",
    question: "question bold",
    quote: "header body",
    rowTitle: "title strong",
    titleLight: "title body",
  };
  const actual = Object.fromEntries(
    [
      ...type.matchAll(
        /static let (\w+) = TypeStep\(size: ([\d.]+), weight: (\d+), style: \.\w+([^)]*)\)/g
      ),
    ].map(([, name, size, weight, flags]) => [
      name,
      [size, weight, flags?.trim() ?? ""],
    ])
  );
  expect(actual).toEqual(
    Object.fromEntries(
      Object.entries(roles).map(([name, role]) => {
        const [size, weight, flag] = role.split(" ");
        const px = value(`text-${size}`);
        const w = value(`weight-${weight}`);
        expect(px).toMatch(PX_VALUE);
        expect(w).toMatch(WEIGHT_VALUE);
        return [name, [px.replace("px", ""), w, TYPE_FLAGS[flag ?? ""] ?? ""]];
      })
    )
  );
  expect(value("sans")).toStartWith('"Manrope"');
  expect(value("font-mono")).toStartWith("ui-monospace");
  expect(type).toContain('.family: "Manrope"');
  expect(type).toContain("UIFont.monospacedSystemFont");
  expect(type).toContain("font.monospacedDigit()");
  const ios = "apps/lifelog/apps/ios";
  const project = await asset(`${ios}/project.yml`);
  expect(project).toContain("UIAppFonts: [Manrope.ttf]");
  expect(project).toContain("Lifelog/DesignSystem/Fonts/Manrope.ttf");
  expect(await asset(`${ios}/Lifelog/Info.plist`)).toMatch(FONT_REGISTRATION);
  expect(
    await Bun.file(
      join(LIFE_CODE_DIR, `${ios}/Lifelog/DesignSystem/Fonts/Manrope.ttf`)
    ).exists()
  ).toBe(true);
});

test("shared phone layout metrics have the same named CSS value and unit", async () => {
  const metrics = await asset("apps/lifelog/apps/ios/Shared/Metrics.swift");
  const metric = (name: string) =>
    metrics.match(
      new RegExp(`static let ${name}(?:: CGFloat)? = ([\\d.]+)`)
    )?.[1];
  for (const [swift, css] of Object.entries({
    askDisc: "ask-disc",
    disc: "disc",
    gutter: "gutter",
    listRow: "list-row",
    switchKnob: "switch-knob",
    tapTarget: "tap-target",
  })) {
    expect(value(css)).toBe(`${metric(swift)}px`);
  }
  for (const name of ["xs", "s", "m", "l", "xl", "xxl"]) {
    expect(value(`space-${name}`)).toBe(`${metric(name)}px`);
  }
  const opacity = metrics.split("enum Opacity {")[1]?.split("}")[0] ?? "";
  for (const name of ["faded", "dim", "earlier", "wash"]) {
    expect(value(`opacity-${name}`)).toBe(
      opacity.match(new RegExp(`static let ${name} = ([\\d.]+)`))?.[1] ??
        "missing"
    );
  }
  const [, width, height] = metrics.match(SWITCH_TRACK) ?? [];
  expect(value("switch-width")).toBe(`${width}px`);
  expect(value("switch-height")).toBe(`${height}px`);
  expect(metrics).toContain("cardPadding = Spacing.l");
  expect(value("card-padding")).toBe(value("space-l"));
});

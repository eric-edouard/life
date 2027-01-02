import { expect, test } from "bun:test";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIVE_VOICE_PROVIDERS } from "@life/server/src/core/live-voice-providers";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { C, RADIUS, SANS } from "@life/server/src/host/outputs/report-mail";
import { z } from "zod";

const THREAD_GAP = /--thread-speaker-gap:\s*([\d.]+)px/u;
const THREAD_BODY = /--text-thread-body:\s*([\d.]+)px/u;
const THREAD_HEADLINE = /--text-thread-headline:\s*([\d.]+)px/u;
const IS_MONO = /isMono/u;

// Life's brand has one source, assets/brand/tokens.css; the email and the app, which can't read it, copy its values.
// This fails when a copy drifts from it.
const asset = (path: string) => Bun.file(join(LIFE_CODE_DIR, path)).text();
const tokens = await asset("assets/brand/tokens.css");
// Each colour is `light-dark(#light, #dark)`; kebab-case names map to camelCase (`switch-on` → `switchOn`). `--face-*` is parity-tested separately.
const tokenKebabToCamel = (kebab: string) =>
  kebab.replaceAll(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
const tokenColours = [
  ...tokens.matchAll(
    /--(?!face-)([a-z]+(?:-[a-z]+)*):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/gu
  ),
];
const faceColours = [
  ...tokens.matchAll(
    /--(face-[a-z]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/gu
  ),
];
const faceLight = Object.fromEntries(
  faceColours.map((m) => [tokenKebabToCamel(m[1] ?? ""), m[2]])
);
const faceDark = Object.fromEntries(
  faceColours.map((m) => [tokenKebabToCamel(m[1] ?? ""), m[3]])
);
const light = Object.fromEntries(
  tokenColours.map((m) => [tokenKebabToCamel(m[1] ?? ""), m[2]])
);
const dark = Object.fromEntries(
  tokenColours.map((m) => [tokenKebabToCamel(m[1] ?? ""), m[3]])
);
const tokenHexOf = (
  table: Record<string, string | undefined>,
  name: string
): string => {
  const value = table[name];
  if (value === undefined) {
    throw new Error(`missing tokens.css colour for ${name}`);
  }
  return value;
};
const hex = (n: string) => `#${n.slice(2)}`;
const HEX_COLOUR = /#[0-9a-f]{6}\b|0x[0-9a-f]{6}\b/iu;
const L_OUTLINE = /(?:d|pathData)="(M14 0[^"]+)"/u;

test("the email's colours are tokens.css's", (): void => {
  for (const [name, value] of Object.entries(C)) {
    expect([name, value]).toStrictEqual([name, light[name] ?? "not a token"]);
  }
});

// The tokens the app copies, each under the token's own name.
const copied = [
  "ai",
  "bg",
  "faceAmber",
  "faceRose",
  "faceSage",
  "faceSand",
  "faceSky",
  "faint",
  "fg",
  "flag",
  "muted",
  "ok",
  "on",
  "paper",
  "switchOn",
  "tile",
];

test("the app's colours are tokens.css's, light and dark", async (): Promise<void> => {
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const pairs = [
    ...swift.matchAll(
      /static let (\w+) = Color\(light: (0x\w+), dark: (0x\w+)\)/gu
    ),
  ];
  expect(
    pairs.map((m) => m[1] ?? "").toSorted((a, b) => a.localeCompare(b))
  ).toStrictEqual(copied);
  const appLight = { ...light, ...faceLight };
  const appDark = { ...dark, ...faceDark };
  for (const [, name = "", l = "", d = ""] of pairs) {
    const wantLight = tokenHexOf(appLight, name);
    const wantDark = appDark[name] ?? wantLight;
    expect([name, hex(l), hex(d)]).toStrictEqual([name, wantLight, wantDark]);
  }
});

// The light page inside Life's window (the invite's mail) copies the light theme's tokens under the camelCase of their name (`ai` is
// `--ai`).
const kebab = (name: string) =>
  name.replaceAll(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);

test("the app's light tokens are tokens.css's", async (): Promise<void> => {
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const page = [
    ...swift.matchAll(
      /static let (\w+) = Color\(nsColor: colour\((0x[0-9a-f]{6})\)\)/gu
    ),
  ];
  expect(page.length).toBeGreaterThan(0);
  for (const [, name = "", value = ""] of page) {
    const token = kebab(name);
    const tokenLight = new RegExp(
      `--${token}:\\s*(?:light-dark\\()?(#[0-9a-f]{6})`
    ).exec(tokens)?.[1];
    expect([token, tokenLight]).toStrictEqual([token, hex(value)]);
  }
});

test("the phone's palette is tokens.css's, light and dark", async (): Promise<void> => {
  const swift = await asset("apps/ios/Shared/Palette.swift");
  const pairs = [
    ...swift.matchAll(
      /static let (\w+) = token\(dark: (0x\w+), light: (0x\w+)\)/gu
    ),
  ];
  const names = Object.keys(light).filter((n) => n in dark);
  expect(
    pairs.map((m) => m[1] ?? "").toSorted((a, b) => a.localeCompare(b))
  ).toStrictEqual(names.toSorted((a, b) => a.localeCompare(b)));
  for (const [, name = "", d = "", l = ""] of pairs) {
    expect([name, hex(d), hex(l)]).toStrictEqual([
      name,
      tokenHexOf(dark, name),
      tokenHexOf(light, name),
    ]);
  }
});

test("mac-brand-token-parity: phone and Mac composited colours, phone faces, type and radii match tokens.css", async (): Promise<void> => {
  const swift = await asset("apps/ios/Shared/Palette.swift");
  const mac = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const faces = [
    ...tokens.matchAll(
      /--face-([a-z]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/gu
    ),
  ].map((m) => [m[1], m[3], m[2]]);
  const copies = [
    ...swift.matchAll(
      /\("([a-z]+)", token\(dark: (0x\w+), light: (0x\w+)\)\)/gu
    ),
  ].map((m) => [m[1], hex(m[2] ?? ""), hex(m[3] ?? "")]);
  expect(faces.length).toBe(8);
  expect(copies).toStrictEqual(faces);
  for (const name of ["tint", "glass", "wash"]) {
    const percent = new RegExp(
      `--${name}:\\s*color-mix\\(in srgb, var\\(--fg\\) (\\d+)%`
    ).exec(tokens)?.[1];
    const copiesOfToken = name === "wash" ? [swift] : [swift, mac];
    for (const source of copiesOfToken) {
      const opacity = new RegExp(
        `static let ${name} = fg\\.opacity\\(([0-9.]+)\\)`
      ).exec(source)?.[1];
      expect([name, Number(opacity)]).toStrictEqual([
        name,
        Number(percent) / 100,
      ]);
    }
  }
  const type = await asset("apps/ios/LifeUI/Design/Typography.swift");
  const textTokens = Object.fromEntries(
    [...tokens.matchAll(/--text-([a-z-]+):\s*([\d.]+)px/gu)].map((m) => [
      m[1] ?? "",
      Number(m[2]),
    ])
  );
  const sizes = Object.values(textTokens);
  const used = new Set(
    [...type.matchAll(/TypeStep\(\s*size: ([\d.]+), weight: (\d+)/gu)].flatMap(
      (m) =>
        IS_MONO.test(m.input.split("\n").find((l) => l.includes(m[0])) ?? "")
          ? []
          : [Number(m[1]), -Number(m[2])]
    )
  );
  for (const u of used) {
    expect(u > 0 ? sizes : [450, 600, 650]).toContain(Math.abs(u));
  }
  const namedSteps: Record<string, string> = {
    body15: "body",
    bodyBold: "body",
    bodyStrong: "body",
    header: "header",
    heading: "heading",
    line: "line",
    lineStrong: "line",
    meta: "meta",
    metaStrong: "meta",
    onboardingLead: "thread-body",
    onboardingTitle: "onboarding-title",
    profileName: "profile",
    rowTitle: "title",
    titleLight: "title",
  };
  for (const [step, token] of Object.entries(namedSteps)) {
    const expected = textTokens[token];
    expect(expected, `--text-${token} exists`).toBeDefined();
    if (expected === undefined) {
      continue;
    }
    const match = new RegExp(
      `static let ${step} = TypeStep\\(\\s*size: ([\\d.]+),`
    ).exec(type);
    expect(Number(match?.[1]), `TypeStep.${step} matches --text-${token}`).toBe(
      expected
    );
  }
  const metrics = await asset("apps/ios/Shared/Metrics.swift");
  const gap = THREAD_GAP.exec(tokens)?.[1];
  expect(gap).toBeDefined();
  const basics = z
    .record(z.string(), z.object({ default: z.string() }))
    .parse(
      JSON.parse(
        await asset(
          "apps/ios/LifeWire/Sources/LifeWire/Resources/design-basics.json"
        )
      )
    );
  expect(basics["thread.speakerGap"]?.default).toBe(gap);
  const reading = THREAD_BODY.exec(tokens)?.[1];
  expect(reading).toBeDefined();
  for (const step of ["answer.body", "answer.strong", "owner.message"]) {
    expect(basics[`${step}.size`]?.default).toBe(reading);
  }
  expect(basics["greeting.size"]?.default).toBe(
    THREAD_HEADLINE.exec(tokens)?.[1]
  );
  expect(basics["answer.heading2.size"]?.default).toBe("32");
  expect(basics["answer.heading3.size"]?.default).toBe("24");
  for (const [swiftName, cssName] of [
    ["control", "control"],
    ["block", "block"],
    ["sheet", "panel"],
  ] as const) {
    const swiftRadius = new RegExp(
      `static let ${swiftName}: CGFloat = (\\d+)`
    ).exec(metrics)?.[1];
    const cssRadius = new RegExp(`--${cssName}-radius:\\s*([\\d.]+)px`).exec(
      tokens
    )?.[1];
    expect([swiftName, Number(swiftRadius)]).toStrictEqual([
      swiftName,
      Number.parseFloat(cssRadius ?? ""),
    ]);
  }
});

test("the email's and the app's radii and the email's font stack are tokens.css's", async (): Promise<void> => {
  const value = (name: string) =>
    new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens)?.[1] ?? "";
  const px = (name: string) => Number.parseFloat(value(name));
  expect(RADIUS).toStrictEqual({
    control: px("control-radius"),
    panel: px("panel-radius"),
  });
  const stack = (s: string) => s.replaceAll(/["'\s]/gu, "");
  expect(stack(SANS)).toStrictEqual(stack(value("sans")));
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const radius = (name: string) =>
    Number(new RegExp(`static let ${name}: CGFloat = (\\d+)`).exec(swift)?.[1]);
  for (const [swiftName, cssName] of [
    ["control", "control"],
    ["block", "block"],
    ["panel", "panel"],
  ] as const) {
    expect([swiftName, radius(swiftName)]).toStrictEqual([
      swiftName,
      px(`${cssName}-radius`),
    ]);
  }
});

test("the app's type steps are tokens.css's", async (): Promise<void> => {
  const swift = await asset("apps/mac/Sources/LifeApp/Brand.swift");
  const steps = [
    ...(swift.split("enum TextSize")[1] ?? "").matchAll(
      /static let (\w+): CGFloat = ([\d.]+)/gu
    ),
  ];
  expect(steps.length).toBeGreaterThan(0);
  for (const [, name = "", size = ""] of steps) {
    const css = new RegExp(`--text-${kebab(name)}:\\s*([\\d.]+)px`).exec(
      tokens
    )?.[1];
    expect([name, Number(size)]).toStrictEqual([
      name,
      Number.parseFloat(css ?? ""),
    ]);
  }
});

test("each live voice's colour is tokens.css's", (): void => {
  for (const [id, { accent }] of Object.entries(LIVE_VOICE_PROVIDERS)) {
    const token = new RegExp(`--live-voice-${id}:\\s*([^;]+);`).exec(tokens);
    expect([id, accent.toLowerCase()]).toStrictEqual([
      id,
      token?.[1]?.toLowerCase() ?? "",
    ]);
  }
});

test("no colour is written anywhere else: every hex colour is in tokens.css or a checked copy", async (): Promise<void> => {
  const allowed = new Set([
    "apps/mac/Sources/LifeApp/Brand.swift",
    "assets/brand/tokens.css",
    // Anthropic's skill, shipped unchanged: its text names colours to avoid.
    "assets/default-skills/frontend-design/SKILL.md",
    // The phone's shell for a card's drawing, copied; `visual-command.test.ts` compares both.
    "apps/server/src/host/commands/visual-shell.ts",
    "apps/server/src/host/outputs/report-mail.ts",
    // Each live voice's own colour, compared below.
    "apps/server/src/core/live-voice-providers.ts",
    "apps/ios/Shared/Palette.swift",
  ]);
  const read = repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src", "assets", "apps/mac/Sources", "apps/ios/Shared"],
    ".ts .tsx .js .css .html .swift .json .jsonl .md".split(" ")
  );
  expect(read).toContain("apps/server/src/host/outputs/report-mail.ts");
  const texts = await Promise.all(read.map(asset));
  const strays = read.filter(
    (path, i) => !allowed.has(path) && HEX_COLOUR.test(texts[i] ?? "")
  );
  expect(strays).toStrictEqual([]);
});

test("the L is one outline: the icons', the tab's, Android's, the wordmark's and the menu bar's are the same", async (): Promise<void> => {
  const outline = async (path: string) =>
    L_OUTLINE.exec(await asset(path))?.[1];
  const l = await outline("assets/brand/life-l.svg");
  expect(l).toBeTruthy();
  expect([
    await outline("assets/brand/life.svg"),
    await outline("assets/icon/icon.svg"),
    await outline("apps/ios/Life/AppIcon.icon/Assets/glyph.svg"),
    await outline(
      "apps/ios/Life/Marks.xcassets/tab.life.imageset/tab.life.svg"
    ),
    await outline("apps/android/app/src/main/res/drawable/ic_mark.xml"),
    await outline(
      "apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml"
    ),
  ]).toStrictEqual([l, l, l, l, l, l]);
});

test("the ask field floats in clear native Liquid Glass (1 Dec 2026 pick, clear since 16 Dec 2026)", async (): Promise<void> => {
  const field = await asset("apps/ios/Life/Field/AskField.swift");
  const glass = await asset("apps/ios/Life/Field/ComposerGlass.swift");
  expect(field).toContain("ComposerGlass");
  expect(glass).toContain(
    ".glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.pill))"
  );
  expect(field).not.toContain(".background(Palette.tile,");
  expect(glass).not.toContain(".background(Palette.tile,");
});

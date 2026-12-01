import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import exceptions from "../docs/design/control-exceptions.json";

const app = "apps/voice/apps/ios/Life";
const system = "docs/design/system";
const read = (file: string) => readFileSync(join(LIFE_CODE_DIR, file), "utf8");
const glyph = read(`${app}/DesignSystem/Glyphs.swift`);
const swiftMark = /case \.(\w+):\s*\(\s*"([^"]+)",\s*([.\d]+)\s*\)/g;
const markUse = /\bMARK\.(\w+)/g;

const { MARK: marks } = (await import(
  join(LIFE_CODE_DIR, system, "parts.js")
)) as { MARK: Record<string, string> };
const aliases: Record<string, string> = {
  cal: "calendar",
  check: "tick",
  up: "send",
};
const native = new Map(
  [...glyph.matchAll(swiftMark)].map(([, name, d, width]) => [
    name,
    { d, width },
  ])
);

test("each design mark uses the phone’s path, weight, grid and drawing style", () => {
  for (const [name, svg] of Object.entries(marks)) {
    const path = native.get(aliases[name] ?? name);
    expect(path, name).toBeDefined();
    expect(svg).toContain(`d="${path?.d}"`);
    expect(svg).toContain(`stroke-width="${path?.width}"`);
    for (const attr of [
      'viewBox="0 0 24 24"',
      'stroke-linecap="round"',
      'stroke-linejoin="round"',
      'fill="none"',
      'stroke="currentColor"',
      'aria-hidden="true"',
    ]) {
      expect(svg).toContain(attr);
    }
    expect(svg.includes("rotate(180 12 12)")).toBe(name === "fold");
  }
  expect(glyph).toContain(
    "lineWidth: weight * size / 24, lineCap: .round, lineJoin: .round"
  );
  expect(glyph).toContain(".accessibilityHidden(true)");
  for (const file of repoFiles(LIFE_CODE_DIR, [system], [".js"])) {
    for (const [, name] of read(file).matchAll(markUse)) {
      expect(Object.hasOwn(marks, name ?? ""), file).toBe(true);
    }
  }
});

const declaration =
  /^(?:(?:private|fileprivate|nonisolated|final) )*(?:struct|class|enum|extension) (\w+)/;
const symbol =
  /\b(?:systemName|systemImage):\s*("[^"]*"|(?:\w+\([^()\n]*\)|[^)\n]+))/g;
const wrappedArgument = /((?:systemName|systemImage):)\s*\n\s*/g;
const comment = /\/\*[\s\S]*?\*\//g;
const ignored =
  /\/(?:Fixtures|E2E)\/|(?:Previews?|Catalog(?:AdditionalSamples)?)\.swift$/;
const LEGACY_APP_PREFIX = /^apps\/lifelog\/apps\/ios\/Lifelog\//;
type Exception = (typeof exceptions)[number];

test("system symbols and marks without a design only shrink", () => {
  const shared = new Set(
    Object.keys(marks).map((name) => aliases[name] ?? name)
  );
  const found: Exception[] = [...native.keys()]
    .filter((key): key is string => !!key && !shared.has(key))
    .sort()
    .map((detail) => ({
      count: 1,
      detail,
      file: `${app}/DesignSystem/Glyphs.swift`,
      rule: "native-only mark",
      view: "Glyph",
    }));

  for (const file of repoFiles(LIFE_CODE_DIR, [app], [".swift"])
    .filter((f) => !ignored.test(f))
    .sort()) {
    let view = "";
    for (const line of read(file)
      .replace(comment, "")
      .replace(wrappedArgument, "$1 ")
      .split("\n")) {
      if (line.trimStart().startsWith("//")) {
        continue;
      }
      view = declaration.exec(line)?.[1] ?? view;
      for (const [, detail] of line.matchAll(symbol)) {
        if (!detail) {
          continue;
        }
        const existing = found.find(
          (e) => e.file === file && e.view === view && e.detail === detail
        );
        if (existing) {
          existing.count += 1;
        } else {
          found.push({ count: 1, detail, file, rule: "system symbol", view });
        }
      }
    }
  }
  expect(found).toEqual(exceptions);
  const base = Bun.spawnSync(
    ["git", "show", "origin/main:docs/design/control-exceptions.json"],
    { cwd: LIFE_CODE_DIR }
  );
  if (base.success) {
    const before: Exception[] = JSON.parse(base.stdout.toString());
    const norm = (p: string) =>
      p.replace(LEGACY_APP_PREFIX, "apps/voice/apps/ios/Life/");
    for (const e of found) {
      const old = before.find(
        (x) =>
          x.detail === e.detail &&
          norm(x.file) === e.file &&
          x.view === e.view &&
          x.rule === e.rule
      );
      expect(e.count).toBeLessThanOrEqual(old?.count ?? 0);
    }
  }
});

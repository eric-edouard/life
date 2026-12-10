import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKS } from "../../apps/server/src/wire/answer-blocks";
import exceptions from "./gallery-exceptions.json";

const ios = join(import.meta.dir, "../../apps/voice/apps/ios");
const directory = join(ios, "Life/DesignSystem");
// The design system's components: the app's, and the card UI it shares with the expanded notification.
const componentDirectories = [directory, join(ios, "LifeUI")];
const read = (file: string, from = directory) =>
  readFileSync(join(from, file), "utf8");
const catalogs = [
  "Catalog/Catalog.swift",
  "Catalog/CatalogAdditionalSamples.swift",
  "Catalog/CatalogMessagingSamples.swift",
].map((file) => read(file));
const entries = catalogs.flatMap((source) => [
  ...source.matchAll(
    /Sample\("(\w+)"(?:, route: \("\w+", \d+\))?(?:, model: \.(\w+))?\)/g
  ),
]);
const pages = entries.map((entry) => entry[1]);

// Preserve private implementation details. Include public and internal SwiftUI views,
// layout components, toolbar controls and styles even when enclosed by #if DEBUG.
const component =
  /^ *(?:(?:public|internal|final|nonisolated) +)*(?:struct|enum|class)\s+(\w+)(?:<[^>]+>)?\s*:\s*[^\n{]*\b(?:View|ViewModifier|ButtonStyle|LabelStyle|ToolbarContent|Layout)\b/gm;
test("each design component has its own reachable gallery sample", () => {
  const components = componentDirectories.flatMap((from) =>
    readdirSync(from, { encoding: "utf8", recursive: true })
      .filter((file) => file.endsWith(".swift"))
      .flatMap((file) =>
        [...read(file, from).matchAll(component)].map((m) => m[1] ?? "")
      )
  );
  expect(components.filter((name) => !pages.includes(name)).sort()).toEqual(
    Object.keys(exceptions).sort()
  );
  expect(pages.length).toBe(new Set(pages).size);
  // Every sample matches the pattern above, so none drops out of these checks unseen.
  expect(pages.length).toBe(
    catalogs.reduce((n, source) => n + source.split('Sample("').length - 1, 0)
  );
});

test("the named gallery exceptions only shrink", () => {
  const previous = Bun.spawnSync(
    ["git", "show", "origin/main:scripts/gates/gallery-exceptions.json"],
    { cwd: import.meta.dir }
  );
  // Freeze the initial list too, before its first landing on the default branch.
  const baseline = previous.success
    ? Object.keys(JSON.parse(previous.stdout.toString()))
    : ["CatalogGallery", "CatalogView", "ComponentLinkView"];
  expect(
    Object.keys(exceptions).filter((name) => !baseline.includes(name))
  ).toEqual([]);
});

test("every answer block has exactly one indexed gallery page", () => {
  expect(entries.flatMap((entry) => entry[2] ?? []).sort()).toEqual(
    Object.keys(BLOCKS).sort()
  );
});

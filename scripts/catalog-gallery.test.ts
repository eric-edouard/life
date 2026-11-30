import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKS } from "../apps/server/src/records/answer-blocks";
import exceptions from "./gallery-exceptions.json";

const directory = join(
  import.meta.dir,
  "../apps/lifelog/apps/ios/Lifelog/DesignSystem"
);
const read = (file: string) => readFileSync(join(directory, file), "utf8");
const catalogs = ["Catalog.swift", "CatalogAdditionalSamples.swift"].map(read);
const group = /\(\s*"([^"]+)",\s*\[([^\]]+)\]\s*,?\s*\)/g;
const registry =
  /static let (?:groups|additionalGroups):[^=]+=\s*\[([\s\S]*?)\n\s*\](?: \+ additionalGroups)?\s*\n\s*\n/;
const modelKinds = /static let modelKinds:[^=]+=\s*\[([^\]]+)\]/;
const names = /"(\w+)"/g;
const sections = catalogs.flatMap((source) =>
  [...(source.match(registry)?.[1] ?? "").matchAll(group)].map((match) => ({
    group: match[1] ?? "",
    names: [...(match[2] ?? "").matchAll(names)].map((page) => page[1] ?? ""),
  }))
);
const pages = sections.flatMap((section) => section.names);

// Preserve private implementation details. Include public and internal SwiftUI views,
// layout components, toolbar controls and styles even when enclosed by #if DEBUG.
const component =
  /^ *(?:(?:public|internal|final|nonisolated) +)*(?:struct|enum|class)\s+(\w+)(?:<[^>]+>)?\s*:\s*[^\n{]*\b(?:View|ViewModifier|ButtonStyle|LabelStyle|ToolbarContent|Layout)\b/gm;
test("each design component has its own reachable gallery sample", () => {
  const components = readdirSync(directory, {
    encoding: "utf8",
    recursive: true,
  })
    .filter((file) => file.endsWith(".swift"))
    .flatMap((file) =>
      [...read(file).matchAll(component)].map((m) => m[1] ?? "")
    );
  expect(components.filter((name) => !pages.includes(name)).sort()).toEqual(
    Object.keys(exceptions).sort()
  );
  expect(pages.length).toBe(new Set(pages).size);
  expect(missingSamples(catalogs)).toEqual([]);
});

const route = /case "([^"]+)":\s*(\w+)\(name\)/g;
const fallback = /default:\s*(\w+)\(name\)/;
const renderer =
  /func (\w+)\(_ name: String\) -> some View \{\s*switch name \{([\s\S]*?)\bdefault:/g;
const sample = /case "(\w+)":/g;

function missingSamples(sources: string[]) {
  const source = sources.join("\n");
  const routes = new Map([...source.matchAll(route)].map((m) => [m[1], m[2]]));
  const other = source.match(fallback)?.[1];
  const renderers = new Map(
    [...source.matchAll(renderer)].map((m) => [
      m[1],
      new Set([...(m[2] ?? "").matchAll(sample)].map((item) => item[1])),
    ])
  );
  return sections.flatMap((section) =>
    section.names.filter(
      (name) => !renderers.get(routes.get(section.group) ?? other)?.has(name)
    )
  );
}

test("a sample registered under a different renderer is unreachable", () => {
  const misplaced = catalogs.map((source) =>
    source.replace("threadSamples(name)", "askSamples(name)")
  );
  expect(missingSamples(misplaced)).toContain("ThreadTurnQuestion");
});

test("the named gallery exceptions only shrink", () => {
  const previous = Bun.spawnSync(
    ["git", "show", "origin/main:scripts/gallery-exceptions.json"],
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
  const source = read("CatalogGallery.swift");
  const dictionary = source.match(modelKinds)?.[1] ?? "";
  const pairs = [...dictionary.matchAll(/"(\w+)":\s*"(\w+)"/g)];
  expect(pairs.map((pair) => pair[2]).sort()).toEqual(
    Object.keys(BLOCKS).sort()
  );
  expect(pairs.filter((pair) => !pages.includes(pair[1] ?? ""))).toEqual([]);
});

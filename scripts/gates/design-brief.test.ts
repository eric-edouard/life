import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { BLOCKS } from "../../apps/server/src/wire/answer-blocks";

const NUMBERED_SOURCE = /\.(?:ts|swift|js|md)(?::\d+|#L\d+)/;
const HEADING_PREFIX = /^#+ /;

const root = join(import.meta.dir, "../..");
const brief = readFileSync(
  join(root, ".claude/skills/life-ui-ux-design/SKILL.md"),
  "utf8"
);
const locations = [
  "",
  "docs/design",
  "docs/design/system",
  "apps/ios",
  "apps/ios/Life",
  "apps/server/src/records",
  "apps/server/src/memory",
];
const fileName = /\.(?:swift|ts|css|js|md|json|html)(?:#[\w-]+)?$/i;
const tokens = (s: string) =>
  [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");

test("every file and heading in the current brief resolves", () => {
  expect(brief).not.toMatch(NUMBERED_SOURCE);
  const missingAnchors: string[] = [];
  for (const ref of tokens(brief).filter(
    (s) => fileName.test(s) && !s.includes("<")
  )) {
    const [path = "", anchor] = ref.split("#");
    const file = locations.map((dir) => join(root, dir, path)).find(existsSync);
    expect(file, ref).toBeDefined();
    if (
      anchor !== undefined &&
      anchor !== "" &&
      file !== undefined &&
      file !== ""
    ) {
      const titles = (readFileSync(file, "utf8").match(/^#+ .+$/gm) ?? []).map(
        (t) => t.replace(HEADING_PREFIX, "").toLowerCase().replaceAll(" ", "-")
      );
      if (!titles.includes(anchor)) {
        missingAnchors.push(ref);
      }
    }
  }
  expect(missingAnchors).toEqual([]);
});

test("the brief's source lookups name declarations in those files", () => {
  const lookup = brief.split("## Lookup")[1] ?? "";
  const declarations = [
    ...lookup.matchAll(/`([^`]+\.(?:ts|swift))` → ((?:`\w+`(?:, )?)+)/g),
  ];
  expect(declarations.length).toBeGreaterThan(0);
  for (const [, path, names] of declarations) {
    const source = readFileSync(join(root, path ?? ""), "utf8");
    for (const symbol of tokens(names ?? "")) {
      expect(source, path).toMatch(
        new RegExp(
          `^(?:export )?(?:const|type|interface|class|function) ${symbol}\\b`,
          "m"
        )
      );
    }
  }
});

test("semantic-answers", () => {
  const line = brief
    .split("\n")
    .find((l) => l.startsWith("- Semantic blocks only:"));
  expect(tokens(line?.split(".")[0] ?? "").sort()).toEqual(
    Object.keys(BLOCKS).sort()
  );
});

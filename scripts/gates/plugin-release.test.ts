import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { Settings } from "@life/server/src/core/settings";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import { PERSONAL_ADD_ONS } from "@life/server/src/personal/personal-add-ons";
import { nameOf, nodesOf, readCode, type SyntaxNode } from "./gate-source.test";

const PAGES_PROMPT = /memory-pages\.v\d+\.md$/;
const MOVED_ADD_ON_DIRS = /\b(PERSONAS|HISTORIES)\b/;

const PLUGIN = "apps/claude-plugin/";
// The released payload is bound to its version. A payload change requires a different version and a new digest here.
const RELEASE = {
  digest: "f6234c02873886ccb4d8110d3505ec6eb16abc47ccb556e0fb2d9f2d2d3266f6",
  version: "1.4.0",
};
const payloadDigestOf = (files: [string, string][]) => {
  const hash = createHash("sha256");
  for (const [path, text] of [...files].sort(([a], [b]) =>
    a < b ? -1 : Number(a > b)
  )) {
    hash.update(JSON.stringify([path, text]));
  }
  return hash.digest("hex");
};
const releaseMatches = (
  version: string,
  files: [string, string][],
  release = RELEASE
) => version === release.version && payloadDigestOf(files) === release.digest;
const callsOf = (text: string, callee: string) =>
  nodesOf(text).flatMap((node) =>
    node.type === "CallExpression" && nameOf(node.callee) === callee
      ? [nameOf((node.arguments as SyntaxNode[])[0])].filter(
          (value): value is string => value !== undefined
        )
      : []
  );

// Every personal add-on is declared once in `personal/personal-add-ons.ts` (`PERSONAL_ADD_ONS`).
const ADD_ON_ENTRIES = Object.entries(PERSONAL_ADD_ONS);
const ADD_ON_NAMES = ADD_ON_ENTRIES.map(([key]) => key).sort();
const STEP_NAMES = ADD_ON_ENTRIES.filter(([, spec]) => spec.kind === "step")
  .map(([key]) => key)
  .sort();
const PAGE_NAMES = ADD_ON_ENTRIES.filter(([, spec]) => spec.kind === "page")
  .map(([key]) => key)
  .sort();

test("gates-ii-ratchets: payload edits, additions, deletions and version changes invalidate the release pair", () => {
  const files: [string, string][] = [
    ["hooks/example.ts", "one"],
    [".mcp.json", "{}"],
  ];
  const release = { digest: payloadDigestOf(files), version: "1.0.0" };
  expect(releaseMatches("1.0.0", [...files].reverse(), release)).toBe(true);
  for (const changed of [
    files.slice(1),
    [...files, ["skills/example.md", "new"] as [string, string]],
    [
      ["hooks/example.ts", "two"],
      [".mcp.json", "{}"],
    ] as [string, string][],
  ]) {
    expect(releaseMatches("1.0.0", changed, release)).toBe(false);
  }
  expect(releaseMatches("1.0.1", files, release)).toBe(false);
});

test("the Claude plugin payload matches its release version and digest", () => {
  const files = repoFiles(LIFE_CODE_DIR, [PLUGIN], [""]).filter(
    (file) =>
      file.startsWith(`${PLUGIN}hooks/`) ||
      file.startsWith(`${PLUGIN}skills/`) ||
      file === `${PLUGIN}.mcp.json`
  );
  const { version } = JSON.parse(
    readCode(`${PLUGIN}.claude-plugin/plugin.json`)
  ) as {
    version: string;
  };
  expect({
    digest: payloadDigestOf(
      files.map((file) => [
        file.slice(PLUGIN.length),
        readFileSync(join(LIFE_CODE_DIR, file)).toString("hex"),
      ])
    ),
    version,
  }).toEqual(RELEASE);
});

test("every add-on belongs to the single personal/personal-add-ons.ts inventory and no core/host surface duplicates its switches", () => {
  const personal = Settings.shape.personal.unwrap();
  expect(Object.keys(personal.shape).sort()).toEqual(ADD_ON_NAMES);
  const layout = readCode("apps/server/src/memory/pages/page-format.ts");
  expect([...new Set(callsOf(layout, "on"))].sort()).toEqual(PAGE_NAMES);
  // Conditional page sections must still freeze and hide their section while off.
  expect(layout).toContain("on: (addOn: AddOn) => boolean = hasAddOn");
  const pagesPrompt = repoFiles(LIFE_CODE_DIR, ["prompts"], [".md"]).filter(
    (file) => PAGES_PROMPT.test(file)
  );
  for (const key of PAGE_NAMES) {
    expect(
      pagesPrompt.some((file) =>
        readCode(file).includes(`<!-- part:${key} -->`)
      )
    ).toBe(true);
  }
  const parts = readCode("apps/server/src/personal/person-parts.ts");
  expect(parts).toContain("PERSONAL_ADD_ONS");
  expect(callsOf(parts, "hasAddOn")).toEqual(["addOn"]);
  const registeredSteps = new Set<string>(
    PROCESSING_STEPS.map((step) => step.name)
  );
  for (const key of STEP_NAMES) {
    expect(registeredSteps.has(key)).toBe(true);
  }

  // Host entrypoints dispatch through `personal/personal-add-ons.ts` rather than importing individual add-ons or switching on them.
  for (const file of [
    "apps/server/src/host/night/nightly.ts",
    "apps/server/src/host/night/processing-steps.ts",
    "apps/server/src/host/commands/memory-command.ts",
  ]) {
    const code = readCode(file);
    expect([...callsOf(code, "addOnOf"), ...callsOf(code, "hasAddOn")]).toEqual(
      []
    );
    expect(code).not.toContain("../personal/personas");
    expect(code).not.toContain("../personal/histories");
  }

  // `memory/` owns no personal add-on paths, switches, or part lists.
  const situations = readCode("apps/server/src/memory/pages/situations.ts");
  expect([
    ...callsOf(situations, "addOnOf"),
    ...callsOf(situations, "hasAddOn"),
  ]).toEqual([]);
  expect(situations).not.toContain("historyPath");
  const memoryPaths = readCode("apps/server/src/memory/store/memory-paths.ts");
  expect(memoryPaths).not.toMatch(MOVED_ADD_ON_DIRS);
  const readPart = readCode("apps/server/src/memory/refs/read-part.ts");
  expect(readPart).not.toContain("ADD_ON_PARTS");
});

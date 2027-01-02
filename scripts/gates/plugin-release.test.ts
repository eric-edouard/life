import { expect, test as it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { Settings } from "@life/server/src/core/settings";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import {
  ADD_ON_STEPS,
  PERSONAL_ADD_ONS,
} from "@life/server/src/personal/personal-add-ons";

import type { SyntaxNode } from "./gate-source.test";
import { nameOf, nodesOf, readCode } from "./gate-source.test";

const PAGES_PROMPT = /memory-pages\.v\d+\.md$/;
const MOVED_ADD_ON_DIRS = /\b(PERSONAS|HISTORIES)\b/;
const ADD_ON_NAMING =
  /"(aboutMe|relationships|histories|personas)"|\b(hasAddOn|addOnOf)\(/;

const PLUGIN = "apps/claude-plugin/";
// The released payload is bound to its version. A payload change requires a different version and a new digest here.
const RELEASE = {
  digest: "bbce9c3be8e43963edc856401ae221697dc36801714aae81bca93270090c5bf8",
  version: "3.0.3",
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
  .sort((a, b) => a.localeCompare(b));
const PAGE_NAMES = ADD_ON_ENTRIES.filter(([, spec]) => spec.kind === "page")
  .map(([key]) => key)
  .sort();

/** The step add-ons whose step is not in `steps`, the list the night and the CLI run. */
const unlistedStepsOf = (
  inventory: Record<string, { kind: string; step?: string }>,
  steps: readonly { name: string }[]
) =>
  Object.entries(inventory)
    .filter(
      ([, spec]) =>
        spec.kind === "step" && !steps.some((s) => s.name === spec.step)
    )
    .map(([key]) => key);

it("addon-wiring: a step add-on missing from ADD_ON_STEPS fails", () => {
  const listed = { kind: "step", step: "listed" };
  const missing = { kind: "step", step: "fifth" };
  expect(
    unlistedStepsOf({ fifth: missing, listed, page: { kind: "page" } }, [
      { name: "listed" },
    ])
  ).toEqual(["fifth"]);
});

it("gates-ii-ratchets: payload edits, additions, deletions and version changes invalidate the release pair", () => {
  const files: [string, string][] = [
    ["hooks/example.ts", "one"],
    [".mcp.json", "{}"],
  ];
  const release = { digest: payloadDigestOf(files), version: "1.0.0" };
  expect(releaseMatches("1.0.0", [...files].toReversed(), release)).toBe(true);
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

/** A shipped file's bytes as the digest reads them: `plugin.json` with its `version` blanked (the version is the pair's other half). */
const shippedOf = (file: string): string => {
  const bytes = readFileSync(join(LIFE_CODE_DIR, file));
  if (file !== `${PLUGIN}.claude-plugin/plugin.json`) {
    return bytes.toString("hex");
  }
  const manifest = JSON.parse(bytes.toString("utf8")) as Record<
    string,
    unknown
  >;
  return Buffer.from(JSON.stringify({ ...manifest, version: "" })).toString(
    "hex"
  );
};

it("the Claude plugin payload matches its release version and digest", () => {
  // Every file the plugin ships: its skills, manifest, connector config and marketplace; never a test.
  const files = repoFiles(LIFE_CODE_DIR, [PLUGIN], [""]).filter(
    (file) => !file.endsWith(".test.ts")
  );
  const { version } = JSON.parse(
    readCode(`${PLUGIN}.claude-plugin/plugin.json`)
  ) as {
    version: string;
  };
  expect({
    digest: payloadDigestOf(
      files.map((file) => [file.slice(PLUGIN.length), shippedOf(file)])
    ),
    version,
  }).toEqual(RELEASE);
});

it("every add-on belongs to the single personal/personal-add-ons.ts inventory and no core/host surface duplicates its switches", () => {
  const personal = Settings.shape.personal.unwrap();
  expect(Object.keys(personal.shape).sort()).toEqual(ADD_ON_NAMES);
  // Each page add-on switches its own sections, and the layout asks only for sections a page add-on owns.
  const layout = readCode("apps/server/src/memory/pages/page-format.ts");
  expect(layout).toContain(
    "on: (section: SwitchedSection) => boolean = isSectionOn"
  );
  const pageSections: ReadonlySet<string> = new Set(
    ADD_ON_ENTRIES.flatMap(([, spec]) =>
      "sections" in spec ? [...spec.sections] : []
    )
  );
  expect(callsOf(layout, "on").every((s) => pageSections.has(s))).toBe(true);
  const sectionEntries = ADD_ON_ENTRIES.flatMap(([key, spec]) =>
    "sections" in spec ? [[key, spec.sections] as const] : []
  );
  for (const [key, sections] of sectionEntries) {
    expect([
      key,
      sections.some((s) => callsOf(layout, "on").includes(s)),
    ]).toEqual([key, true]);
  }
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
  expect(parts).toContain("addOnInputsNow()");
  expect(callsOf(parts, "hasAddOn")).toEqual([]);
  // Every step add-on's step is the one `ADD_ON_STEPS` entry, and the processing steps take theirs from there alone.
  expect(unlistedStepsOf(PERSONAL_ADD_ONS, ADD_ON_STEPS)).toEqual([]);
  expect(
    ADD_ON_STEPS.map<string>((step) => step.name).sort((a, b) =>
      a.localeCompare(b)
    )
  ).toEqual(STEP_NAMES);
  const registeredSteps = PROCESSING_STEPS.map((step) => step.name);
  for (const name of STEP_NAMES) {
    expect(
      registeredSteps.filter((step) => step === name),
      name
    ).toHaveLength(1);
  }
  expect(readCode("apps/server/src/host/night/processing-steps.ts")).toContain(
    "...ADD_ON_STEPS.map(addOnStepOf)"
  );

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
  // No memory file names an add-on or asks its switch: memory asks for its own sections (`isSectionOn`).
  const naming = repoFiles(LIFE_CODE_DIR, ["apps/server/src/memory"], [".ts"])
    .filter((file) => !file.endsWith(".test.ts"))
    .filter((file) => ADD_ON_NAMING.test(readCode(file)));
  expect(naming).toEqual([]);
  const readPart = readCode("apps/server/src/memory/refs/read-part.ts");
  expect(readPart).not.toContain("ADD_ON_PARTS");
});

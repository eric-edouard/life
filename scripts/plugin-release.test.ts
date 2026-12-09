import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import { Settings } from "@life/server/src/core/settings";
import { nameOf, nodesOf, readCode, type SyntaxNode } from "./gate-source.test";

const PAGES_PROMPT = /memory-pages\.v\d+\.md$/;

const PLUGIN = "apps/claude-plugin/";
// The released payload is bound to its version. A payload change requires a different version and a new digest here.
const RELEASE = {
  digest: "0b2bba1fbb8aadb17cc066086533866543d742ead4ee0556961706e4509cf540",
  version: "1.3.1",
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

// Closed classes until B29 introduces one production step list. A new settings key must join that list, never these exceptions.
const NON_STEP = ["aboutMe", "relationships"];
const PENDING_B29 = ["histories", "personas"];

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

test("every add-on belongs to its verified closed class until B29", () => {
  const personal = Settings.shape.personal.unwrap();
  expect(Object.keys(personal.shape).sort()).toEqual(
    [...NON_STEP, ...PENDING_B29].sort()
  );
  const layout = readCode("apps/server/src/memory/page-format.ts");
  expect([...new Set(callsOf(layout, "on"))].sort()).toEqual(NON_STEP);
  // These are conditional page sections, not steps; each must still freeze and hide its section while off.
  expect(layout).toContain("on: (addOn: AddOn) => boolean = hasAddOn");
  const pagesPrompt = repoFiles(LIFE_CODE_DIR, ["prompts"], [".md"]).filter(
    (file) => PAGES_PROMPT.test(file)
  );
  for (const key of NON_STEP) {
    expect(
      pagesPrompt.some((file) =>
        readCode(file).includes(`<!-- part:${key} -->`)
      )
    ).toBe(true);
  }
  const nightly = readCode("apps/server/src/host/nightly.ts");
  expect(
    [...callsOf(nightly, "addOnOf"), ...callsOf(nightly, "hasAddOn")].sort()
  ).toEqual(PENDING_B29);
  const parts = readCode("apps/server/src/personal/person-parts.ts");
  expect(callsOf(parts, "hasAddOn").sort()).toEqual(PENDING_B29);
  expect([...NON_STEP, ...PENDING_B29, "newAddOn"].sort()).not.toEqual(
    Object.keys(personal.shape).sort()
  );
});

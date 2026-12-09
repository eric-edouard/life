import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_WORD, SourceName } from "@life/server/src/core/names";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Code asks a source's kind or what it can do, never its name (sources/contract.ts): only sources/ may branch on a
// source's name. Elsewhere, a step that calls one source's own reader asks `isSourceOn(name)` (memory/sources.ts).

const NAMES = SourceName.options.join("|");
const NAMED = "(?:[\\w.]*(?:name|source|Name|Source)\\b|args\\[\\d+\\])";
// \s spans a line break: the formatter may wrap a branch after its `===`.
const BRANCH = new RegExp(
  `${NAMED}\\s*[!=]==\\s*"(?:${NAMES})"|"(?:${NAMES})"\\s*[!=]==\\s*${NAMED}`
);

test("the guard sees a name branch either way round", () => {
  expect(BRANCH.test('d.name === "gmail"')).toBe(true);
  expect(BRANCH.test('"whatsapp" !== e.source')).toBe(true);
  expect(BRANCH.test('s.kind === "mail"')).toBe(false);
  expect(BRANCH.test('d.source ===\n    "telegram"')).toBe(true);
  expect(BRANCH.test('args[0] === "whatsapp"')).toBe(true);
});

test("no code outside sources/ branches on a source's name", () => {
  const found = repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts", ".js"])
    .filter(
      (f) =>
        !(f.startsWith("apps/server/src/sources/") || f.endsWith(".test.ts"))
    )
    .flatMap((f) => {
      const text = readFileSync(join(LIFE_CODE_DIR, f), "utf8");
      return [...text.matchAll(new RegExp(BRANCH.source, "g"))].map(
        (m) => `${f}:${text.slice(0, m.index).split("\n").length}`
      );
    });
  // The archive CLI still names its source argument; lower this exact count when its command dispatch is unified.
  expect(
    Object.fromEntries(
      [...new Set(found.map((entry) => entry.split(":")[0]))].map((file) => [
        file,
        found.filter((entry) => entry.startsWith(`${file}:`)).length,
      ])
    )
  ).toEqual({ "apps/server/src/host/archive.ts": 1 });
});

test("Messaging's host files (host/chat-*.ts) name no source at all", () => {
  // `AGENT_WORD` is also the role a reader or a draft is by (`by: "agent"`), not a network the files could branch on.
  const networks = SourceName.options.filter((n) => n !== AGENT_WORD);
  const named = new RegExp(`["'\`](?:${networks.join("|")})["'\`|]`);
  const found = repoFiles(LIFE_CODE_DIR, ["apps/server/src/host"], [".ts"])
    .filter(
      (f) =>
        f.startsWith("apps/server/src/host/chat-") && !f.endsWith(".test.ts")
    )
    .filter((f) => named.test(readFileSync(join(LIFE_CODE_DIR, f), "utf8")));
  expect(found).toEqual([]);
});

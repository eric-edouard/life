import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { AGENT_WORD } from "../../apps/server/src/core/life-names";
import {
  SOURCE_NAMES,
  SourceName,
} from "../../apps/server/src/core/source-name";

// Code asks a source's kind or what it can do, never its name (sources/shared/contract.ts): only sources/ may branch on a
// source's name. Elsewhere, a step for one source's own feature asks its descriptor's capability (`Descriptor`, contract.ts).

const NAMES = SourceName.options.join("|");
const NAMED = "(?:[\\w.]*(?:name|source|Name|Source)\\b|args\\[\\d+\\])";
// \s spans a line break: the formatter may wrap a branch after its `===`.
// A call that asks for one source by name, and a membership test on a receiver that holds source names (a non-source
// table such as `kinds.has("phone")` holds none).
const BRANCH = new RegExp(
  `${NAMED}\\s*[!=]==\\s*"(?:${NAMES})"|"(?:${NAMES})"\\s*[!=]==\\s*${NAMED}|\\b(?:isSourceOn|sourceOf|readSource)\\(\\s*"(?:${SOURCE_NAMES.join("|")})"|(?:^|[^\\w.])(?:[\\w.]*\\.)?(?:sources|on|enabled|ready)\\.(?:includes|has)\\(\\s*"(?:${SOURCE_NAMES.join("|")})"`
);
// Kept on purpose, each with its reason: no capability fits a name that is a stored shape or an owner's order.
const REASONS: Record<string, string> = {
  "apps/server/src/host/bridges/portal-joins.ts DOUBLE_PUPPET_FIRST":
    "An owner-ordered constant: which network double puppeting starts with.",
  "apps/server/src/records/zone.ts":
    "A stored `memory/zones.jsonl` schema names its sample's source.",
  "apps/server/src/sources/shared/contract.ts ZoneSample":
    "`ZoneSample.kind` names the sample's shape, not a source to ask.",
};

test("the guard sees a name branch either way round", () => {
  expect(BRANCH.test('d.name === "gmail"')).toBe(true);
  expect(BRANCH.test('"whatsapp" !== e.source')).toBe(true);
  expect(BRANCH.test('s.kind === "mail"')).toBe(false);
  expect(BRANCH.test('d.source ===\n    "telegram"')).toBe(true);
  expect(BRANCH.test('args[0] === "whatsapp"')).toBe(true);
});

test("the guard sees a source asked for by name, and only on a receiver of source names", () => {
  for (const code of [
    'isSourceOn("screen")',
    'sourceOf("photos")',
    'readSource("screen", a, b)',
    'on.has("gmail")',
    'cur.sources.includes("gmail")',
    'enabled.has("phone")',
  ]) {
    expect(BRANCH.test(code)).toBe(true);
  }
  for (const code of [
    'kinds.has("phone")',
    'shipped[x].includes("phone")',
    'where.includes("phone")',
    "isSourceOn(name)",
  ]) {
    expect(BRANCH.test(code)).toBe(false);
  }
  expect(Object.values(REASONS).every((r) => r.length > 0)).toBe(true);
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
  expect(
    Object.fromEntries(
      [...new Set(found.map((entry) => entry.split(":")[0]))].map((file) => [
        file,
        found.filter((entry) => entry.startsWith(`${file}:`)).length,
      ])
    )
  ).toEqual({});
});

test("Messaging's host files (host/messaging/chat-*.ts) name no source at all", () => {
  // `AGENT_WORD` is also the role a reader or a draft is by (`by: "agent"`), not a network the files could branch on.
  const networks = SourceName.options.filter((n) => n !== AGENT_WORD);
  const named = new RegExp(`["'\`](?:${networks.join("|")})["'\`|]`);
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src/host"],
    [".ts"]
  ).filter(
    (f) =>
      f.startsWith("apps/server/src/host/messaging/chat-") &&
      !f.endsWith(".test.ts")
  );
  // regression case: source-names-scans-messaging. A moved folder once left this list empty, and the test passing.
  expect(files).not.toBeEmpty();
  expect(named.test('if (network === "line")')).toBe(true);
  expect(
    files.filter((f) =>
      named.test(readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
    )
  ).toEqual([]);
});

// A stamp keeps the file open for the process, and Windows can't delete an open file: the network could not be removed.
test("a bridge's database is stamped through bridgeStampOf alone", () => {
  const stamped = repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts"]).filter(
    (f) =>
      /(?:readStoreStamp|readOnlyKept|readOnlyNativeKept)\(\s*bridgeDbFile\(/u.test(
        readFileSync(join(LIFE_CODE_DIR, f), "utf8")
      )
  );
  expect(stamped).toEqual([
    "apps/server/src/sources/matrix/matrix-homeserver.ts",
  ]);
});

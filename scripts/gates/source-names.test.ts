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
import { NETWORKS } from "../../apps/server/src/sources/shared/networks";

// Code asks a source's kind or what it can do, never its name (sources/shared/contract.ts): only sources/ may branch on a
// source's name. Elsewhere, a step for one source's own feature asks its descriptor's capability (`Descriptor`, contract.ts).

const NAMES = SourceName.options.join("|");
const NAMED =
  "(?:[\\w.]*(?:name|source|id|channel|Name|Source|Id|Channel)\\b|args\\[\\d+\\])";
// \s spans a line break: the formatter may wrap a branch after its `===`.
// A call that asks for one source by name, a Set literal holding source names, and a membership test on a receiver that
// holds source names (a non-source table such as `kinds.has("phone")` holds none).
const BRANCH = new RegExp(
  `${NAMED}\\s*[!=]==\\s*"(?:${NAMES})"|"(?:${NAMES})"\\s*[!=]==\\s*${NAMED}|\\b(?:isSourceOn|sourceOf|readSource)\\(\\s*"(?:${SOURCE_NAMES.join("|")})"|new\\s+Set\\(\\s*\\[[^\\]]*"(?:${SOURCE_NAMES.join("|")})"|(?:^|[^\\w.])(?:[\\w.]*\\.)?(?:sources|on|enabled|ready|channels|ids|names)\\.(?:includes|has)\\(\\s*"(?:${SOURCE_NAMES.join("|")})"`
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
// Legitimate non-source collisions or existing boundary exceptions matched by the widened BRANCH guard; counts may only shrink.
const BRANCH_REASONS: Record<string, { reason: string; times: number }> = {
  "apps/server/src/agent-service-reads/assignment-power.ts": {
    reason: "Wake-kind set (`payments`, `places`, `voice`), not source names.",
    times: 1,
  },
  "apps/server/src/agent-service/runtimes/runtime-for.ts": {
    reason:
      "Agent runtime instanceId (`claude`), not the Claude export source.",
    times: 1,
  },
  "apps/server/src/agent-service/wakes/meaning-hits-poll.ts": {
    reason:
      "Meaning-hit channel (`voice`) distinguishes spoken asks from chats.",
    times: 3,
  },
  "apps/server/src/core/shape-report.ts": {
    reason: "Safe filename word allowlist for export shape reports.",
    times: 1,
  },
  "apps/server/src/host/matters/correct-matter.ts": {
    reason:
      "Fact-correction kind set (`voice` among evidence kinds), not sources.",
    times: 1,
  },
  "apps/server/src/host/platform/host-platform-windows.ts": {
    reason: "Windows setup page id set (`voice` page), not source names.",
    times: 1,
  },
  "apps/server/src/host/status/overview-headline.ts": {
    reason: "Overview node ids for headline wording (`voice`, `gmail`).",
    times: 3,
  },
  "apps/server/src/host/status/read-overview.ts": {
    reason: "Overview node ids for mail/voice summary grouping.",
    times: 3,
  },
  "apps/server/src/host/status/source-nodes.ts": {
    reason:
      "Speech-to-text integration id (`voice`), distinct from the `pendant` source.",
    times: 2,
  },
  "apps/server/src/host/windows/overview/overview-draw.js": {
    reason:
      "Browser-side Windows overview script cannot import TS descriptors.",
    times: 1,
  },
  "apps/server/src/host/windows/setup/setup-agents.js": {
    reason:
      "Agent runtime instanceId (`claude`) in browser-side Windows setup JS.",
    times: 1,
  },
  "apps/server/src/host/windows/setup/setup-state.js": {
    reason:
      "AI engine (`claude`) and device (`phone`) ids in browser-side Windows setup JS.",
    times: 2,
  },
  "apps/server/src/host/windows/setup/setup-steps.js": {
    reason: "WhatsApp setup step in browser-side Windows setup JS.",
    times: 1,
  },
  "apps/server/src/memory/corrections/deletions.ts": {
    reason:
      "Stored deletion channel (`voice`) separates voice-server transcripts.",
    times: 1,
  },
  "apps/server/src/memory/intake/arrival-gate.ts": {
    reason: "Descriptor kind set (`chat`, `mail`), not source names.",
    times: 1,
  },
  "apps/server/src/memory/observer/meaning-waits.ts": {
    reason: "Meaning-hit channel (`voice`) for spoken asks.",
    times: 1,
  },
  "apps/server/src/memory/observer/owner-step-look.ts": {
    reason: "Observer step channel (`voice`) for spoken turns.",
    times: 2,
  },
  "apps/server/src/memory/reads/hidden-visibility.ts": {
    reason: "Draft channel check (`gmail`, `mail`) for mail reply visibility.",
    times: 2,
  },
  "apps/server/src/memory/units/matter-confirmed-units.ts": {
    reason: "Confirmed-unit channel (`voice`) for spoken units.",
    times: 1,
  },
};

test("the guard sees a name branch either way round", () => {
  expect(BRANCH.test('d.name === "gmail"')).toBe(true);
  expect(BRANCH.test('"whatsapp" !== e.source')).toBe(true);
  expect(BRANCH.test('s.id === "apple-health"')).toBe(true);
  expect(BRANCH.test('h.channel === "voice"')).toBe(true);
  expect(BRANCH.test('new Set(["chatgpt", "claude"])')).toBe(true);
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
    'ids.has("screen")',
    'channels.includes("voice")',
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
  expect(
    Object.values(BRANCH_REASONS).every(({ reason }) => reason.length > 0)
  ).toBe(true);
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
  ).toEqual(
    Object.fromEntries(
      Object.entries(BRANCH_REASONS).map(([file, { times }]) => [file, times])
    )
  );
});

// A network's name in a comparison, whatever holds it: `network === "line"`, `x?.includes("line")`, `ref.startsWith("line:")`.
const NAMES_OF_NETWORKS = NETWORKS.map((n) => n.name).join("|");
const NETWORK = `["'\`](?:${NAMES_OF_NETWORKS})["'\`]`;
const NETWORK_BRANCH = new RegExp(
  `[!=]==\\s*${NETWORK}|${NETWORK}\\s*[!=]==|\\bcase\\s+${NETWORK}|\\.(?:includes|has)\\(\\s*${NETWORK}|\\.startsWith\\(\\s*["'\`](?:${NAMES_OF_NETWORKS})[:"'\`]`,
  "gu"
);
// Each file that still asks for one network by name, how often, and why its entry can't say it.
const ASKS_FOR_ONE: Record<string, { reason: string; times: number }> = {
  "apps/server/src/host/bridges/bridges.ts": {
    reason:
      "WhatsApp's bridge alone asks for its full history on a first link.",
    times: 1,
  },
  "apps/server/src/host/windows/overview/overview-actions.ts": {
    reason: "WhatsApp is linked again; every other part is restarted.",
    times: 1,
  },
  "apps/server/src/host/windows/setup/setup-state.js": {
    reason: "Windows' setup asks if WhatsApp is on, for its own step and icon.",
    times: 1,
  },
  "apps/server/src/host/windows/setup/setup-steps.js": {
    reason: "Windows' setup asks if WhatsApp is on, for its own step and icon.",
    times: 2,
  },
  "apps/server/src/host/windows/setup/setup.js": {
    reason: "Windows' setup asks if WhatsApp is on, for its own step and icon.",
    times: 1,
  },
  "apps/server/src/memory/lookups/payment-evidence.ts": {
    reason: "A stored WhatsApp file's ref is its message's own ref.",
    times: 1,
  },
};

test("source-names-any-variable: no code outside sources/ compares anything with a network's name, but the listed", () => {
  const isBranch = (code: string) => code.match(NETWORK_BRANCH) !== null;
  for (const code of [
    'x === "line"',
    "'telegram' !== channel",
    'case "linkedin":',
    'on?.includes("whatsapp")',
    'ref.startsWith("whatsapp:")',
    'it ===\n    "messenger"',
  ]) {
    expect(isBranch(code), code).toBe(true);
  }
  for (const code of [
    'kind === "outline"',
    'a.startsWith("lines")',
    "x === y",
  ]) {
    expect(isBranch(code), code).toBe(false);
  }
  const found = repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts", ".js"])
    .filter(
      (f) =>
        !(f.startsWith("apps/server/src/sources/") || f.endsWith(".test.ts"))
    )
    .map((f): [string, number] => [
      f,
      readFileSync(join(LIFE_CODE_DIR, f), "utf8").match(NETWORK_BRANCH)
        ?.length ?? 0,
    ])
    .filter(([, times]) => times > 0);
  // One gone: take it off the list, so it can't come back.
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(
      Object.entries(ASKS_FOR_ONE).map(([file, { times }]) => [file, times])
    )
  );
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

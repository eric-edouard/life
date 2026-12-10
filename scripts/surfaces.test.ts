import { expect, test } from "bun:test";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import {
  importsOf,
  nodesOf,
  ROOT,
  readCode,
  type SyntaxNode,
  swiftCodeOf,
  TEST_FILE,
  targetOf,
  textOf,
} from "./gate-source.test";

const SWIFT_DEPENDENCY =
  /\bimport\s+(?:ServerAPI|MacLink|Capture|Upload)\b|\b(?:LifeStore|SyncStore|CaptureStore)\b/g;

const PUBLIC_SOURCE =
  /^apps\/server\/src\/sources\/(?:contract|archived|networks|voice-server\/.*)$/;
// Each importer/target or runtime literal is counted exactly. Delete an entry as its seam is repaired.
const CAPS: Record<string, number> = {
  "apps/server/src/desk/runtimes/host-sessions.ts -> apps/server/src/sources/mail": 1,
  "apps/server/src/events/event-match.ts -> apps/server/src/sources/mail-accounts": 1,
  "apps/server/src/events/events.ts -> apps/server/src/sources/mail-accounts": 1,
  "apps/server/src/host/app-keys.ts -> apps/server/src/sources/matrix-homeserver": 1,
  "apps/server/src/host/appointments-calendar.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/host/archive.ts -> apps/server/src/sources/whatsapp-copy": 1,
  "apps/server/src/host/archive.ts -> apps/server/src/sources/whatsapp-export": 1,
  "apps/server/src/host/bridge-check.ts -> apps/server/src/sources/matrix-login": 1,
  "apps/server/src/host/bridges.ts -> apps/server/src/sources/matrix-homeserver": 1,
  "apps/server/src/host/bridges.ts -> apps/server/src/sources/matrix-login": 1,
  "apps/server/src/host/bridges.ts -> apps/server/src/sources/pasted-request": 1,
  "apps/server/src/host/bridges.ts -> apps/server/src/sources/remembered-sign-in": 1,
  "apps/server/src/host/chat-acts.ts -> apps/server/src/sources/chat-takes": 1,
  "apps/server/src/host/chat-changes.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/host/chat-page.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/host/chat-sync.ts -> apps/server/src/sources/imessage-source": 1,
  "apps/server/src/host/chat-sync.ts -> apps/server/src/sources/matrix-homeserver": 1,
  "apps/server/src/host/chat-sync.ts -> apps/server/src/sources/messages-app": 1,
  "apps/server/src/host/describe-photos.ts -> apps/server/src/sources/photo-descriptions": 1,
  "apps/server/src/host/describe-photos.ts -> apps/server/src/sources/photos": 1,
  "apps/server/src/host/google-calendar.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/host/http/chat-files-routes.ts -> apps/server/src/sources/chat-voice-notes": 1,
  "apps/server/src/host/http/tools/messaging-tools.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/host/http/tools/messaging-tools.ts -> apps/server/src/sources/chat-voice-notes": 1,
  "apps/server/src/host/mac-access.ts -> apps/server/src/sources/imessage-automation-proof": 1,
  "apps/server/src/host/network-sign-in.ts -> apps/server/src/sources/matrix-homeserver": 1,
  "apps/server/src/host/network-sign-in.ts -> apps/server/src/sources/matrix-login": 1,
  "apps/server/src/host/network-sign-in.ts -> apps/server/src/sources/remembered-sign-in": 1,
  "apps/server/src/host/nightly.ts -> apps/server/src/sources/mail-lookup": 1,
  "apps/server/src/host/nightly.ts -> apps/server/src/sources/screen": 1,
  "apps/server/src/host/owner-state.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/host/quick-suggestions.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/host/sign-in-browser.ts -> apps/server/src/sources/matrix-login": 1,
  "apps/server/src/host/status/snapshot.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/host/style-refresh.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/host/suggestion-sync.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/host/watch-jobs.ts -> apps/server/src/sources/apple-health": 1,
  "apps/server/src/host/watch-jobs.ts -> apps/server/src/sources/remembered-sign-in": 1,
  "apps/server/src/memory/activity-days.ts -> apps/server/src/sources/photos": 1,
  "apps/server/src/memory/activity-days.ts -> apps/server/src/sources/screen": 1,
  "apps/server/src/memory/appointments.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/memory/arrival-appointments.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/memory/at-organization.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/contact-people.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/contact-people.ts -> apps/server/src/sources/google-contacts": 1,
  "apps/server/src/memory/decisions/decisions.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/decisions/fix-decisions.ts -> apps/server/src/sources/matrix-homeserver": 1,
  "apps/server/src/memory/decisions/fix-decisions.ts -> apps/server/src/sources/matrix-login": 1,
  "apps/server/src/memory/decisions/fix-decisions.ts -> apps/server/src/sources/remembered-sign-in": 1,
  "apps/server/src/memory/details.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/draft-ask.ts -> apps/server/src/sources/chat-takes": 1,
  "apps/server/src/memory/draft-ask.ts -> apps/server/src/sources/mail-lookup": 1,
  "apps/server/src/memory/draft.ts -> apps/server/src/sources/matrix-content": 1,
  "apps/server/src/memory/find-refs.ts -> apps/server/src/sources/assistants": 1,
  "apps/server/src/memory/hand-edit.ts -> apps/server/src/sources/matrix-content": 1,
  "apps/server/src/memory/historical-zones.ts -> apps/server/src/sources/mail": 1,
  "apps/server/src/memory/historical-zones.ts -> apps/server/src/sources/photos": 1,
  "apps/server/src/memory/imports.ts -> apps/server/src/sources/assistants": 1,
  "apps/server/src/memory/matters/close-retired-matters.ts -> apps/server/src/sources/mail-lookup": 1,
  "apps/server/src/memory/message-by-id.ts -> apps/server/src/sources/chat-reads": 1,
  "apps/server/src/memory/message-files.ts -> apps/server/src/sources/chat-voice-notes": 1,
  "apps/server/src/memory/message-files.ts -> apps/server/src/sources/gmail-archive": 1,
  "apps/server/src/memory/message-files.ts -> apps/server/src/sources/mail-mime": 1,
  "apps/server/src/memory/name-reading.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/naming-day.ts -> apps/server/src/sources/google-calendar-events": 1,
  "apps/server/src/memory/naming-day.ts -> apps/server/src/sources/screen": 1,
  "apps/server/src/memory/naming-evidence.ts -> apps/server/src/sources/screen": 1,
  "apps/server/src/memory/payment-slip.ts -> apps/server/src/sources/photos": 1,
  "apps/server/src/memory/person-now.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/person-pictures.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/reach.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/screen-blocks.ts -> apps/server/src/sources/screen": 1,
  "apps/server/src/memory/units.ts -> apps/server/src/sources/mail-lookup": 1,
  "apps/server/src/memory/who.ts -> apps/server/src/sources/contacts": 1,
  "apps/server/src/memory/who.ts -> apps/server/src/sources/whatsapp-lids": 1,
  "apps/server/src/memory/words.ts -> apps/server/src/sources/assistants": 1,
  "apps/voice/apps/ios/Life/DesignSystem/CompactTabBar.swift:LifeStore": 1,
  "apps/voice/apps/ios/Life/DesignSystem/DictationField.swift:import ServerAPI": 1,
  "apps/voice/apps/ios/Life/DesignSystem/DictationField.swift:SyncStore": 1,
};
// Existing single-layer helpers stay until moved to their owning layer; each exception states its reason.
const CORE_REASONS: Record<string, { layer: string; reason: string }> = {
  "apps/server/src/core/bplist": {
    layer: "sources",
    reason:
      "Binary plist decoding is a format primitive used by capture readers.",
  },
  "apps/server/src/core/owner-changes": {
    layer: "host",
    reason:
      "Owner-change ledger records platform actions; host currently owns its producers and reader.",
  },
  "apps/server/src/core/protobuf": {
    layer: "sources",
    reason: "Protobuf decoding is a format primitive used by capture readers.",
  },
  "apps/server/src/core/service": {
    layer: "host",
    reason: "launchd supervision is a platform primitive composed by the host.",
  },
  "apps/server/src/core/session-exchanges": {
    layer: "desk",
    reason:
      "Runtime transcript parsing currently serves the desk; ownership move belongs to the host/core seam batch.",
  },
  "apps/server/src/core/setting-editor": {
    layer: "core",
    reason:
      "The setting editor's value rules are read only by core setting definitions, which every layer uses.",
  },
  "apps/server/src/core/web-fetch": {
    layer: "desk",
    reason:
      "Bounded public-page fetching is a network primitive currently used by desk tools.",
  },
};

const layerOf = (file: string) => {
  if (TEST_FILE.test(file) || !file.startsWith("apps/")) {
    return;
  }
  return file.startsWith(ROOT)
    ? file.slice(ROOT.length).split("/")[0]
    : file
        .split("/")
        .slice(0, file.startsWith("apps/voice/") ? 4 : 2)
        .join("/");
};
function surfaceImportsOf(file: string, nodes: SyntaxNode[]) {
  return importsOf(nodes)
    .map((spec) => targetOf(file, spec))
    .filter(
      (target) =>
        !file.startsWith(`${ROOT}sources/`) &&
        file !== `${ROOT}memory/sources.ts` &&
        target.startsWith(`${ROOT}sources/`) &&
        !PUBLIC_SOURCE.test(target)
    );
}
const RUNTIME = /\bpi-terminal\b|^(?:claude|codex|openrouter)$/;
const runtimeNamesOf = (nodes: SyntaxNode[]) =>
  nodes.flatMap((node) => {
    const value =
      node.type === "RegExpLiteral" ? (node.pattern as string) : textOf(node);
    return value && RUNTIME.test(value) ? [value] : [];
  });
const directRuntimeLookupsOf = (nodes: SyntaxNode[]) =>
  nodes.filter(
    (node) =>
      node.type === "MemberExpression" &&
      node.computed === true &&
      (node.object as SyntaxNode | undefined)?.type === "MemberExpression" &&
      ((node.object as SyntaxNode).property as SyntaxNode | undefined)?.name ===
        "runtimes"
  );
const swiftNamesOf = (text: string) =>
  [...swiftCodeOf(text).matchAll(SWIFT_DEPENDENCY)].map((match) => match[0]);

const productionFiles = () =>
  repoFiles(LIFE_CODE_DIR, ["apps"], [".ts", ".tsx"]).filter((file) =>
    layerOf(file)
  );

const sources = productionFiles().map((file) => ({
  file,
  nodes: nodesOf(readCode(file), file),
}));

test("gates-ii-ratchets: public surfaces see type imports, re-exports, aliases and Swift names outside comments", () => {
  expect(
    surfaceImportsOf(
      `${ROOT}memory/example.ts`,
      nodesOf(`import type { Read as Alias } from "../sources/private";
    export { value } from "../sources/contract"; export * from "../sources/another";`)
    )
  ).toEqual([`${ROOT}sources/private`, `${ROOT}sources/another`]);
  expect(
    surfaceImportsOf(
      `${ROOT}memory/sources.ts`,
      nodesOf('export * from "../sources/private"')
    )
  ).toEqual([]);
  expect(
    surfaceImportsOf(
      `${ROOT}host/example.ts`,
      nodesOf('const value = import("../sources/private")')
    )
  ).toEqual([`${ROOT}sources/private`]);
  expect(
    runtimeNamesOf(nodesOf('// "claude"\nconst runtime = "claude";'))
  ).toEqual(["claude"]);
  expect(
    swiftNamesOf(
      "// import Capture\nimport LifeUI\nlet store: LifeStore\n/* SyncStore */"
    )
  ).toEqual(["LifeStore"]);
  expect(runtimeNamesOf(nodesOf("const launcher = /pi-terminal/;"))).toEqual([
    "pi-terminal",
  ]);
  expect(
    directRuntimeLookupsOf(nodesOf("const r = desk.runtimes[a.runtime];"))
      .length
  ).toBe(1);
  expect(
    directRuntimeLookupsOf(nodesOf("const r = runtimeFor(desk, a.runtime);"))
      .length
  ).toBe(0);
  expect(layerOf(`${ROOT}desk/test-support/example.ts`)).toBeUndefined();
  expect(layerOf("scripts/example.ts")).toBeUndefined();
});

test("source internals, runtime details and Swift stores stay behind their public surfaces", () => {
  const found: Record<string, number> = {};
  const add = (key: string) => {
    found[key] = (found[key] ?? 0) + 1;
  };
  for (const { file, nodes } of sources) {
    for (const target of surfaceImportsOf(file, nodes)) {
      add(`${file} -> ${target}`);
    }
    // The helper composes the runtimes; the source registry composes the sources.
    if (
      file.startsWith(`${ROOT}desk/`) &&
      !file.startsWith(`${ROOT}desk/runtimes/`) &&
      file !== `${ROOT}desk/desk-helper.ts`
    ) {
      for (const name of runtimeNamesOf(nodes)) {
        add(`${file}:runtime:${name}`);
      }
    }
  }
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    ["apps/voice/apps/ios/Life/DesignSystem", "apps/voice/apps/ios/LifeUI"],
    [".swift"]
  )) {
    for (const name of swiftNamesOf(readCode(file))) {
      add(`${file}:${name}`);
    }
  }
  expect(found).toEqual(CAPS);
  const directLookups = sources.flatMap(({ file, nodes }) =>
    file.startsWith(`${ROOT}desk/`) &&
    file !== `${ROOT}desk/runtimes/runtime-fallback.ts` &&
    directRuntimeLookupsOf(nodes).length > 0
      ? [file]
      : []
  );
  expect(directLookups).toEqual([]);
});

test("a core helper with importers in only one production layer has a recorded reason", () => {
  const importers = new Map<string, Set<string>>();
  for (const { file, nodes } of sources) {
    for (const spec of importsOf(nodes)) {
      const target = targetOf(file, spec);
      if (!target.startsWith(`${ROOT}core/`) || target.endsWith(".json")) {
        continue;
      }
      const layers = importers.get(target) ?? new Set<string>();
      layers.add(layerOf(file) as string);
      importers.set(target, layers);
    }
  }
  const found = Object.fromEntries(
    [...importers]
      .filter(([, layers]) => layers.size === 1)
      .map(([file, layers]) => [file, [...layers][0]])
  );
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(CORE_REASONS).map(([file, entry]) => [file, entry.layer])
    )
  );
  for (const { reason } of Object.values(CORE_REASONS)) {
    expect(reason.trim().length).toBeGreaterThan(0);
  }
});

const CAPTURE_ENV_DIRS = [
  `${ROOT}sources/`,
  `${ROOT}apify/`,
  `${ROOT}web-search/`,
  `${ROOT}todo-list/`,
  `${ROOT}payments/`,
];
const envReadsOf = (nodes: SyntaxNode[]) =>
  nodes.filter((node) => {
    const obj = node.object as SyntaxNode | undefined;
    const prop = node.property as SyntaxNode | undefined;
    return (
      node.type === "MemberExpression" &&
      (obj?.name === "process" || obj?.name === "Bun") &&
      prop?.name === "env"
    );
  });
const copyFileSyncCallsOf = (nodes: SyntaxNode[]) =>
  nodes.filter((node) => {
    const imported = node.imported as SyntaxNode | undefined;
    return (
      (node.type === "Identifier" && node.name === "copyFileSync") ||
      (node.type === "ImportSpecifier" && imported?.name === "copyFileSync")
    );
  });

test("capture-no-capture-env: capture sources and API backends never read process.env or Bun.env directly", () => {
  expect(envReadsOf(nodesOf("const k = process.env.APIFY_TOKEN;")).length).toBe(
    1
  );
  expect(envReadsOf(nodesOf("const k = Bun.env.VOICE_TOKEN;")).length).toBe(1);
  expect(
    envReadsOf(nodesOf("// process.env.X\nconst k = envSecret('APIFY_TOKEN');"))
      .length
  ).toBe(0);
  const found = sources
    .filter(({ file }) => CAPTURE_ENV_DIRS.some((dir) => file.startsWith(dir)))
    .flatMap(({ file, nodes }) => (envReadsOf(nodes).length > 0 ? [file] : []));
  expect(found).toEqual([]);
});

test("capture-no-source-copyfilesync: sources never call copyFileSync directly (use cloneFileAtomically)", () => {
  expect(
    copyFileSyncCallsOf(
      nodesOf('import { copyFileSync } from "node:fs"; copyFileSync(a, b);')
    ).length
  ).toBeGreaterThan(0);
  expect(
    copyFileSyncCallsOf(
      nodesOf("// copyFileSync(a, b)\ncloneFileAtomically(a, b);")
    ).length
  ).toBe(0);
  const found = sources
    .filter(({ file }) => file.startsWith(`${ROOT}sources/`))
    .flatMap(({ file, nodes }) =>
      copyFileSyncCallsOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

const ARCHIVE_WRITERS = new Set([
  `${ROOT}sources/archived.ts`,
  `${ROOT}sources/archive-store.ts`,
]);
// Derived or external SQLite stores owned outside archive/: voice server, Apple Health derived copy, photo descriptions,
// and chat-reads' in-memory temp table compatibility shim.
const NON_ARCHIVE_SQLITE_SOURCES = new Set([
  `${ROOT}sources/apple-health.ts`,
  `${ROOT}sources/chat-reads.ts`,
  `${ROOT}sources/photo-descriptions.ts`,
]);
const ARCHIVE_DDL_OR_DML =
  /\b(?:create\s+(?:table|view|index)|insert\s+(?:or\s+(?:ignore|replace)\s+)?into|delete\s+from)\b/i;
const ARCHIVE_OPEN_OR_INSERT = /^(?:openArchive|insertAll|insertDetails)$/;
const archiveWriteViolationsOf = (nodes: SyntaxNode[]) =>
  nodes.filter((node) => {
    const imported = node.imported as SyntaxNode | undefined;
    if (
      (node.type === "Identifier" &&
        ARCHIVE_OPEN_OR_INSERT.test(String(node.name ?? ""))) ||
      (node.type === "ImportSpecifier" &&
        ARCHIVE_OPEN_OR_INSERT.test(String(imported?.name ?? "")))
    ) {
      return true;
    }
    const text = textOf(node);
    return Boolean(text && ARCHIVE_DDL_OR_DML.test(text));
  });

test("capture-archive-store-ownership: only archived.ts and archive-store.ts own archive DDL and writes", () => {
  expect(
    archiveWriteViolationsOf(nodesOf('openArchive(dir, "x", sql);')).length
  ).toBeGreaterThan(0);
  expect(
    archiveWriteViolationsOf(
      nodesOf('db.run("insert or ignore into messages values (?)");')
    ).length
  ).toBeGreaterThan(0);
  expect(
    archiveWriteViolationsOf(
      nodesOf("// insert into messages\ndb.query('select * from messages');")
    ).length
  ).toBe(0);
  const found = sources
    .filter(
      ({ file }) =>
        file.startsWith(`${ROOT}sources/`) &&
        !file.startsWith(`${ROOT}sources/voice-server/`) &&
        !ARCHIVE_WRITERS.has(file) &&
        !NON_ARCHIVE_SQLITE_SOURCES.has(file)
    )
    .flatMap(({ file, nodes }) =>
      archiveWriteViolationsOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

// Only Life's own archive/derived SQLite modules may call raw openReadOnly / readOnlyKept under sources/.
// Every external OS or app SQLite store must open through openNativeStore, readOnlyNativeKept, or withReadOnlyDb(..., native).
const OWN_SQLITE_READERS = new Set([
  `${ROOT}sources/apple-health.ts`,
  `${ROOT}sources/archived.ts`,
  `${ROOT}sources/chat-reads.ts`,
  `${ROOT}sources/instagram-export.ts`,
  `${ROOT}sources/photo-descriptions.ts`,
  `${ROOT}sources/whatsapp-export.ts`,
]);
const RAW_SQLITE_OPEN = /^(?:openReadOnly|readOnlyKept)$/;
const rawSqliteOpensOf = (nodes: SyntaxNode[]) =>
  nodes.filter((node) => {
    if (
      node.type === "NewExpression" &&
      (node.callee as SyntaxNode | undefined)?.name === "Database"
    ) {
      return true;
    }
    if (
      node.type === "CallExpression" &&
      RAW_SQLITE_OPEN.test(
        String((node.callee as SyntaxNode | undefined)?.name ?? "")
      )
    ) {
      return true;
    }
    return false;
  });

test("capture-native-store-opener-gate: native external SQLite stores open only through the asserting opener", () => {
  expect(
    rawSqliteOpensOf(nodesOf('const db = openReadOnly("/tmp/chat.db");')).length
  ).toBe(1);
  expect(
    rawSqliteOpensOf(nodesOf('const db = new Database("/tmp/chat.db");')).length
  ).toBe(1);
  expect(
    rawSqliteOpensOf(
      nodesOf('const db = openNativeStore("/tmp/chat.db", "imessage", shape);')
    ).length
  ).toBe(0);
  const found = sources
    .filter(
      ({ file }) =>
        file.startsWith(`${ROOT}sources/`) &&
        !file.startsWith(`${ROOT}sources/voice-server/`) &&
        !OWN_SQLITE_READERS.has(file)
    )
    .flatMap(({ file, nodes }) =>
      rawSqliteOpensOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

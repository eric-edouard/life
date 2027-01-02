import { expect, test } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { SyntaxNode } from "./gate-source.test";
import {
  importsOf,
  nameOf,
  nodesIn,
  nodesOf,
  ROOT,
  readCode,
  swiftCodeOf,
  TEST_FILE,
  targetOf,
  textOf,
} from "./gate-source.test";
import { boundariesOf } from "./path-config";
import publicSurface from "./public-surface.json";

const VIEW_DECLARATION = /\b(?:struct|enum)\s+\w+[^\n{]*:\s*[^\n{]*\bView\b/;
const VIEW_OWNED_READ = /\blife\.api\.|@State[^\n]*ReadState</;

const SWIFT_DEPENDENCY =
  /\bimport\s+(?:ServerAPI|MacLink|Capture|Upload)\b|\b(?:LifeStore|SyncStore|CaptureStore)\b/g;

// Every public surface under sources/ requires a recorded reason here; capture source internals stay behind Descriptor.
const PUBLIC_SERVICE_REASONS: Record<string, string> = {
  "archive/archived":
    "Shared archive database paths, arrival/deletion queries, and checkpoint helpers used across layers.",
  "assistants/assistants-unpack":
    "Unpacks the export file he chose into Life's state before its source is known, so before any Descriptor can read it.",
  "calendar/google-calendar-events":
    "Live Google Calendar appointments/events service; not an archived message Descriptor.",
  "contacts/contacts":
    "Live address-book directory service (Apple Contacts + Google Contacts); not an event-stream Descriptor.",
  "mail/mail-nightly-report-send":
    "The nightly report by email: his own Google account to that same address, on no Descriptor; its callers are held by imports.test.ts.",
  "matrix/matrix-service":
    "Narrow public facade for the local Matrix homeserver and bridge sign-in/lifecycle platform.",
  "photos/photos-satellite":
    "Satellite-pushed Photos SQLite store and dirty-day queue read/written by satellite ingest, nightly, and backfill.",
  "screen/screen-words":
    "The words of his screen: never a unit, so on no Descriptor; its two users are held by screen-words.test.ts.",
  "shared/activity-text":
    "How website stints, photo words and photo addresses read as text, for the day's summary and the voice naming.",
  "shared/chat-contract":
    "The chat half of the source contract: what Messaging reads and how a draft is sent.",
  "shared/chat-takes":
    "What a chat takes and the one window and mention rules, shared by send paths and asks.",
  "shared/contract":
    "The Descriptor contract and the types every source shares.",
  "shared/format-message":
    "Pure messaging AST parser, visible-mention matcher, and capability-gated formatter shared by send paths, asks, previews, and style-sample exclusion.",
  "shared/networks":
    "Static messaging network metadata (labels, links, login flows) shared by host and memory.",
  "shared/normalize":
    "Canonical parsers every adapter composes (Apple time, phone digits, mail ids, MIME, accounts).",
};
const PUBLIC_SOURCE = new RegExp(
  `^apps/server/src/sources/(?:${Object.keys(PUBLIC_SERVICE_REASONS).join("|")})$`
);
/** Each source family's one door: the file that holds its descriptors, which only the source registry imports. */
const SOURCE_DOORS: Record<string, string> = {
  assistants: "assistants",
  bridges: "bridged-sources",
  github: "github",
  health: "apple-health",
  imessage: "imessage-source",
  instagram: "instagram-export-copy",
  mail: "mail-sources",
  notes: "notes",
  phone: "phone",
  photos: "photos",
  screen: "screen",
  voice: "voice-source",
  whatsapp: "whatsapp-source",
};
const SOURCE_REGISTRY = `${ROOT}memory/units/source-registry.ts`;
const DOOR_FILES = Object.entries(SOURCE_DOORS).map(
  ([family, door]) => `${ROOT}sources/${family}/${door}`
);
// Each importer/target or runtime literal is counted exactly. Delete an entry as its seam is repaired.
const CAPS: Record<string, number> = {};
// Existing single-layer helpers stay until moved to their owning layer; each exception states its reason.
const CORE_REASONS: Record<string, { layer: string; reason: string }> = {
  "apps/server/src/core/cpu-priority": {
    layer: "apps/voice-server",
    reason:
      "Paths-free scheduling priority helpers read by core/platform.ts (for host, lock and search) and apps/voice-server without pulling in core/paths.ts.",
  },
  "apps/server/src/core/env-secret": {
    layer: "voice-server",
    reason:
      "The one reader of capture secrets from the environment: capture sources may not read process.env themselves (capture-no-capture-env), so it stays in core with only the voice server's call left.",
  },
  "apps/server/src/core/host-lease-read": {
    layer: "apps/voice-server",
    reason:
      "Paths-free read-only host-lease and host-id helpers shared by core/host-lease.ts and apps/voice-server without pulling in core/paths.ts or core/settings.ts.",
  },
  "apps/server/src/core/html-text": {
    layer: "sources",
    reason: "Pure HTML-to-text helper in core used by mail-mime.",
  },
  "apps/server/src/core/life-processes": {
    layer: "host",
    reason:
      "The table of Life's processes, read by core's own lock and log as well as host, so it sits below both.",
  },
  "apps/server/src/core/session-exchanges": {
    layer: "agent-service",
    reason:
      "Parses pi session files (pi on the embedded T3 writes them) for scripts/evals/replay-log.ts and the send guard's changes; scripts may not import the agent service.",
  },
};

const layerOf = (file: string) => {
  if (TEST_FILE.test(file) || !file.startsWith("apps/")) {
    return undefined;
  }
  return file.startsWith(ROOT)
    ? file.slice(ROOT.length).split("/")[0]
    : file.split("/").slice(0, 2).join("/");
};
function surfaceImportsOf(file: string, nodes: SyntaxNode[]) {
  return importsOf(nodes)
    .map((spec) => targetOf(file, spec))
    .filter(
      (target) =>
        !file.startsWith(`${ROOT}sources/`) &&
        target.startsWith(`${ROOT}sources/`) &&
        !PUBLIC_SOURCE.test(target) &&
        !(file === SOURCE_REGISTRY && DOOR_FILES.includes(target))
    );
}
/** What to do about one import `surfaceImportsOf` found. */
function sourceDoorProblemOf(file: string, target: string) {
  const inside = target.slice(`${ROOT}sources/`.length);
  const family = inside.split("/")[0] ?? inside;
  const door = SOURCE_DOORS[family];
  const fix =
    door !== undefined
      ? `the ${family} family's one door is sources/${family}/${door}.ts, which only ${SOURCE_REGISTRY} opens: put what you need on its descriptor and read it through the registry`
      : `the ${family} family has no door: use one of its public services`;
  return `${file} imports sources/${inside}.ts: ${fix}, or name the file with its reason in PUBLIC_SERVICE_REASONS (scripts/gates/surfaces.test.ts)`;
}
const RUNTIME = /^(?:claude|codex|openrouter)$/;
const runtimeNamesOf = (nodes: SyntaxNode[]) =>
  nodes.flatMap((node) => {
    const value =
      node.type === "RegExpLiteral" ? (node.pattern as string) : textOf(node);
    return value !== undefined && value !== "" && RUNTIME.test(value)
      ? [value]
      : [];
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
  repoFiles(LIFE_CODE_DIR, ["apps"], [".ts", ".tsx"]).filter((file) => {
    const layer = layerOf(file);
    return layer !== undefined && layer !== "";
  });

const sources = productionFiles().map((file) => ({
  file,
  nodes: nodesOf(readCode(file), file),
}));

test("gates-ii-ratchets: public surfaces see type imports, re-exports, aliases and Swift names outside comments", () => {
  expect(
    surfaceImportsOf(
      `${ROOT}memory/example.ts`,
      nodesOf(`import type { Read as Alias } from "../sources/private";
    export { value } from "../sources/shared/contract"; export * from "../sources/another";`)
    )
  ).toEqual([`${ROOT}sources/private`, `${ROOT}sources/another`]);
  // The registry opens each family's one door; a second file of the same family fails, and so does the door elsewhere.
  const doorAndMore = nodesOf(
    'import { a } from "../../sources/github/github"; import { b } from "../../sources/github/github-reads";'
  );
  expect(surfaceImportsOf(SOURCE_REGISTRY, doorAndMore)).toEqual([
    `${ROOT}sources/github/github-reads`,
  ]);
  expect(
    surfaceImportsOf(`${ROOT}memory/units/example.ts`, doorAndMore)
  ).toEqual([
    `${ROOT}sources/github/github`,
    `${ROOT}sources/github/github-reads`,
  ]);
  expect(
    surfaceImportsOf(
      `${ROOT}host/example.ts`,
      nodesOf('const value = import("../sources/private")')
    )
  ).toEqual([`${ROOT}sources/private`]);
  // Every other way to name a module counts too.
  for (const form of [
    'type A = import("../sources/private").A;',
    'type A = typeof import("../sources/private");',
    'import a = require("../sources/private");',
    "const a = import(`../sources/private`);",
  ]) {
    expect(
      surfaceImportsOf(`${ROOT}host/example.ts`, nodesOf(form)),
      form
    ).toEqual([`${ROOT}sources/private`]);
  }
  // A failure names the family, its door and the fix.
  expect(
    sourceDoorProblemOf(
      `${ROOT}host/example.ts`,
      `${ROOT}sources/github/github-reads`
    )
  ).toBe(
    "apps/server/src/host/example.ts imports sources/github/github-reads.ts: the github family's one door is sources/github/github.ts, which only apps/server/src/memory/units/source-registry.ts opens: put what you need on its descriptor and read it through the registry, or name the file with its reason in PUBLIC_SERVICE_REASONS (scripts/gates/surfaces.test.ts)"
  );
  expect(
    runtimeNamesOf(nodesOf('// "claude"\nconst runtime = "claude";'))
  ).toEqual(["claude"]);
  expect(
    swiftNamesOf(
      "// import Capture\nimport LifeUI\nlet store: LifeStore\n/* SyncStore */"
    )
  ).toEqual(["LifeStore"]);
  expect(
    directRuntimeLookupsOf(
      nodesOf("const r = agentService.runtimes[a.runtime];")
    ).length
  ).toBe(1);
  expect(
    directRuntimeLookupsOf(
      nodesOf("const r = runtimeFor(agentService, a.runtime);")
    ).length
  ).toBe(0);
  expect(
    layerOf(`${ROOT}agent-service/test-support/example.ts`)
  ).toBeUndefined();
  expect(layerOf("scripts/example.ts")).toBeUndefined();
});

test("source internals, runtime details and Swift stores stay behind their public surfaces", () => {
  const service = sources.filter(({ file }) =>
    file.startsWith(`${ROOT}agent-service/`)
  );
  expect(service.map(({ file }) => file)).toContain(
    `${ROOT}agent-service/agent-service-cycle.ts`
  );
  const found: Record<string, number> = {};
  const add = (key: string) => {
    found[key] = (found[key] ?? 0) + 1;
  };
  for (const { file, nodes } of sources) {
    for (const target of surfaceImportsOf(file, nodes)) {
      add(sourceDoorProblemOf(file, target));
    }
  }
  for (const { file, nodes } of service) {
    // The helper composes the runtimes; the source registry composes the sources.
    if (
      !file.startsWith(`${ROOT}agent-service/runtimes/`) &&
      file !== `${ROOT}agent-service/contracts/contract.ts` &&
      file !== `${ROOT}agent-service/agent-service.ts`
    ) {
      for (const name of runtimeNamesOf(nodes)) {
        add(`${file}:runtime:${name}`);
      }
    }
  }
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    ["apps/ios/Life/DesignSystem", "apps/ios/LifeUI"],
    [".swift"]
  )) {
    for (const name of swiftNamesOf(readCode(file))) {
      add(`${file}:${name}`);
    }
  }
  expect(found).toEqual(CAPS);
  // regression case: desk-runtime-for-start (the start's instance check, runtime-for.ts, is the one direct runtime lookup)
  const directLookups = service.flatMap(({ file, nodes }) =>
    file !== `${ROOT}agent-service/runtimes/runtime-for.ts` &&
    directRuntimeLookupsOf(nodes).length > 0
      ? [file]
      : []
  );
  expect(directLookups).toEqual([]);
});

/** Every import between production files, as (importer, imported). */
const importEdges = sources.flatMap(({ file, nodes }) =>
  importsOf(nodes).map((spec): [string, string] => [file, targetOf(file, spec)])
);

test("source doors: every named door and public service is still one", () => {
  const isOpened = (door: string) =>
    importEdges.some(
      ([file, target]) => target === door && !file.startsWith(`${ROOT}sources/`)
    );
  expect(
    [
      ...DOOR_FILES,
      ...Object.keys(PUBLIC_SERVICE_REASONS).map((s) => `${ROOT}sources/${s}`),
    ]
      .filter((door) => !isOpened(door))
      .map(
        (door) =>
          `no other layer opens ${door}.ts now: name the family's door in SOURCE_DOORS, or remove it from there or PUBLIC_SERVICE_REASONS (scripts/gates/surfaces.test.ts)`
      )
  ).toEqual([]);
});

/** The layers whose files other layers may import only when `public-surface.json` lists them. */
const SURFACE_LAYERS = ["host", "memory", "voice-server"];
const SURFACE_LIST = "scripts/gates/public-surface.json";
/** Maximum number of files `memory/` may expose in `public-surface.json`: can only shrink (`baselines.ts`). */
const PUBLIC_SURFACE_CAPS = {
  memory: 106,
};

/**
 * What is wrong between `listed` (the files each layer opens) and the imports `edges`: another layer's production code
 * reaching a file its layer does not list, or a listed file no other layer imports. How often one is used never counts.
 */
export function surfaceProblemsOf(
  edges: [string, string][],
  listed: Record<string, string[]>
) {
  return SURFACE_LAYERS.flatMap((layer) => {
    const reached = new Map(
      edges
        .filter(
          ([file, target]) =>
            layerOf(file) !== layer && target.startsWith(`${ROOT}${layer}/`)
        )
        .map(([file, target]) => [
          `${target.slice(`${ROOT}${layer}/`.length)}.ts`,
          file,
        ])
    );
    const open = listed[layer] ?? [];
    return [
      ...[...reached]
        .filter(([target]) => !open.includes(target))
        .map(
          ([target, file]) =>
            `${file} imports ${layer}/${target}, which ${layer}/ keeps to itself: use a file it already opens, or add "${target}" under "${layer}" in ${SURFACE_LIST}`
        ),
      ...open
        .filter((target) => !reached.has(target))
        .map(
          (target) =>
            `no other layer imports ${layer}/${target} now: remove it from ${SURFACE_LIST}`
        ),
    ];
  });
}

test("public surface: another layer imports only the files memory/, host/ and voice-server/ list, and every listed file is used", () => {
  const listed = { host: ["a/open.ts"], memory: [], "voice-server": [] };
  const uses = (file: string, target: string): [string, string] => [
    `${ROOT}${file}`,
    `${ROOT}${target}`,
  ];
  const open = uses("agent-service/x.ts", "host/a/open");
  // A second use of an open file, and any import inside the layer, pass.
  expect(
    surfaceProblemsOf(
      [
        open,
        uses("agent-service/y.ts", "host/a/open"),
        uses("host/b/z.ts", "host/a/own"),
      ],
      listed
    )
  ).toEqual([]);
  expect(
    surfaceProblemsOf(
      [open, uses("agent-service/x.ts", "host/a/own")],
      listed
    ).map((problem) => problem.split(",")[0])
  ).toEqual([`${ROOT}agent-service/x.ts imports host/a/own.ts`]);
  expect(surfaceProblemsOf([], listed)).toEqual([
    `no other layer imports host/a/open.ts now: remove it from ${SURFACE_LIST}`,
  ]);
  expect(surfaceProblemsOf(importEdges, publicSurface)).toEqual([]);
  expect(publicSurface.memory.length).toBeLessThanOrEqual(
    PUBLIC_SURFACE_CAPS.memory
  );
});

/**
 * Each core module whose importers sit in one production layer, with that layer. An importer inside `core/` does not
 * count: a core file read only by core and one layer is that layer's. Pure over `edges` (importer, imported).
 */
export function singleLayerCoreOf(edges: [string, string][]) {
  const importers = new Map<string, Set<string>>();
  for (const [file, target] of edges) {
    const layer = layerOf(file);
    if (
      !target.startsWith(`${ROOT}core/`) ||
      target.endsWith(".json") ||
      layer === "core"
    ) {
      continue;
    }
    importers.set(
      target,
      (importers.get(target) ?? new Set<string>()).add(layer as string)
    );
  }
  return Object.fromEntries(
    [...importers]
      .filter(([, layers]) => layers.size === 1)
      .map(([file, layers]) => [file, [...layers][0]])
  );
}

test("single-layer core: an importer inside core does not make a helper shared", () => {
  expect(
    singleLayerCoreOf([
      [`${ROOT}core/y.ts`, `${ROOT}core/x`],
      [`${ROOT}host/z.ts`, `${ROOT}core/x`],
      [`${ROOT}host/z.ts`, `${ROOT}core/w`],
      [`${ROOT}memory/v.ts`, `${ROOT}core/w`],
    ])
  ).toEqual({ [`${ROOT}core/x`]: "host" });
});

test("a core helper with importers in only one production layer has a recorded reason", () => {
  const found = singleLayerCoreOf(
    sources.flatMap(({ file, nodes }) =>
      importsOf(nodes).map((spec): [string, string] => [
        file,
        targetOf(file, spec),
      ])
    )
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

/** The readers of what is outside Life: the sources, and the voice server's client with the pushes it carries. */
const CAPTURE_DIRS = [
  `${ROOT}sources/`,
  `${ROOT}voice-server/`,
  `${ROOT}phone-push/`,
];
const isCapture = (file: string) =>
  CAPTURE_DIRS.some((dir) => file.startsWith(dir));
const CAPTURE_ENV_DIRS = [
  ...CAPTURE_DIRS,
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

// The canonical parsers live in sources/shared/normalize.ts alone: phone digits, Message-ID brackets, mail:/gmail: id prefixes.
const NORMALIZE = `${ROOT}sources/shared/normalize.ts`;
const inlineNormalizersOf = (nodes: SyntaxNode[]) => {
  const isCallTo = (node: SyntaxNode, name: string) =>
    node.type === "CallExpression" &&
    (
      (node.callee as SyntaxNode | undefined)?.property as
        | SyntaxNode
        | undefined
    )?.name === name;
  const regexes = nodes.filter(
    (node) =>
      node.type === "RegExpLiteral" &&
      ((node.pattern === "\\D" && String(node.flags).includes("g")) ||
        node.pattern === "^<|>$")
  );
  const prefixes = nodes.filter(
    (node) =>
      isCallTo(node, "startsWith") &&
      ["mail:", "gmail:"].includes(
        String(((node.arguments as SyntaxNode[])[0] as SyntaxNode).value)
      )
  );
  return [
    ...regexes,
    ...(nodes.some((node) => isCallTo(node, "slice")) ? prefixes : []),
  ];
};

test("capture-normalizers-one-home: only sources/shared/normalize.ts strips phone digits, Message-ID brackets or a mail:/gmail: prefix", () => {
  expect(
    inlineNormalizersOf(nodesOf('const d = handle.replace(/\\D/g, "");')).length
  ).toBe(1);
  expect(
    inlineNormalizersOf(nodesOf('const id = header.replace(/^<|>$/g, "");'))
      .length
  ).toBe(1);
  expect(
    inlineNormalizersOf(
      nodesOf('const h = id.startsWith("mail:") ? id.slice(5) : undefined;')
    ).length
  ).toBe(1);
  expect(
    inlineNormalizersOf(
      nodesOf("// handle.replace(/\\D/g, '')\nconst d = digitsOf(handle);")
    ).length
  ).toBe(0);
  const found = sources
    .filter(
      ({ file }) =>
        isCapture(file) && file !== NORMALIZE && !TEST_FILE.test(file)
    )
    .flatMap(({ file, nodes }) =>
      inlineNormalizersOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

test("capture-no-capture-env: capture sources and API backends never read process.env or Bun.env directly", () => {
  expect(envReadsOf(nodesOf("const k = process.env.VOICE_TOKEN;")).length).toBe(
    1
  );
  expect(envReadsOf(nodesOf("const k = Bun.env.VOICE_TOKEN;")).length).toBe(1);
  expect(
    envReadsOf(nodesOf("// process.env.X\nconst k = envSecret('VOICE_TOKEN');"))
      .length
  ).toBe(0);
  const found = sources
    .filter(({ file }) => CAPTURE_ENV_DIRS.some((dir) => file.startsWith(dir)))
    .flatMap(({ file, nodes }) => (envReadsOf(nodes).length > 0 ? [file] : []));
  expect(found).toEqual([]);
});

test("capture-no-source-copyfilesync: sources and the voice client never call copyFileSync directly (use cloneFileAtomically)", () => {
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
    .filter(({ file }) => isCapture(file))
    .flatMap(({ file, nodes }) =>
      copyFileSyncCallsOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

const ARCHIVE_WRITERS = new Set([
  `${ROOT}sources/archive/archive-store.ts`,
  `${ROOT}sources/archive/archive-store-bridged.ts`,
  `${ROOT}sources/archive/archive-store-gmail.ts`,
  `${ROOT}sources/archive/archive-store-schema.ts`,
  `${ROOT}sources/archive/archive-store-whatsapp.ts`,
]);
// Derived or external SQLite stores owned outside archive/: voice server, Apple Health derived copy, photo descriptions,
// and chat-reads' in-memory temp table compatibility shim.
const NON_ARCHIVE_SQLITE_SOURCES = new Set([
  `${ROOT}sources/health/apple-health-sync.ts`,
  `${ROOT}sources/shared/chat-reads.ts`,
  `${ROOT}sources/photos/photos-descriptions.ts`,
  `${ROOT}sources/photos/photos-satellite.ts`,
]);
// An explicit SQLite temp schema cannot target the archive. Check every statement in a batch.
const ARCHIVE_DDL_OR_DML =
  /\b(?:create\s+(?:table|view|(?:unique\s+)?index)|insert\s+(?:or\s+(?:ignore|replace)\s+)?into|delete\s+from)\b(?!\s+temp\.)/iu;
const ARCHIVE_OPEN_OR_INSERT =
  /^(?:open(?:Archive|Bridged|Gmail|Notes|Phone|Screen|Whatsapp)|insertDetails|insertRecords)$/;
const archiveWriteViolationsOf = (nodes: SyntaxNode[]) =>
  nodes.filter((node) => {
    const imported = node.imported as SyntaxNode | undefined;
    const nodeName = typeof node.name === "string" ? node.name : "";
    const importedName =
      typeof imported?.name === "string" ? imported.name : "";
    if (
      (node.type === "Identifier" && ARCHIVE_OPEN_OR_INSERT.test(nodeName)) ||
      (node.type === "ImportSpecifier" &&
        ARCHIVE_OPEN_OR_INSERT.test(importedName))
    ) {
      return true;
    }
    const text = textOf(node);
    return text !== undefined && text !== "" && ARCHIVE_DDL_OR_DML.test(text);
  });

test("capture-archive-store-ownership: only archive-store.ts owns archive DDL and writes", () => {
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
  expect(
    archiveWriteViolationsOf(
      nodesOf('import { openWhatsapp } from "./archive-store";')
    ).length
  ).toBeGreaterThan(0);
  expect(
    archiveWriteViolationsOf(
      nodesOf('db.run("insert into temp.staged values (?)");')
    )
  ).toStrictEqual([]);
  expect(
    archiveWriteViolationsOf(
      nodesOf(
        'db.exec("insert into temp.staged values (?); insert into main.messages values (?)");'
      )
    ).length
  ).toBeGreaterThan(0);
  const found = sources
    .filter(
      ({ file }) =>
        file.startsWith(`${ROOT}sources/`) &&
        !ARCHIVE_WRITERS.has(file) &&
        !NON_ARCHIVE_SQLITE_SOURCES.has(file)
    )
    .flatMap(({ file, nodes }) =>
      archiveWriteViolationsOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

// Copiers hold typed handles (`with<Store>Archive`), never a database: archive writer exports name no `Database` or
// `SQLQueryBindings`, and their SQL never rewrites an archived row; only the one-row cursors move.
const RAW_SQLITE_TYPE = /^(?:Database|SQLQueryBindings)$/;
const exportedRawTypesOf = (nodes: SyntaxNode[]) =>
  nodes
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => nodesIn(node))
    .filter(
      (node) =>
        node.type === "TSTypeReference" &&
        RAW_SQLITE_TYPE.test(nameOf(node.typeName) ?? "")
    );
const CURSOR_WRITES = [
  "delete from copied",
  "on conflict (account) do update set page = excluded.page, done = excluded.done",
];
const ROW_REWRITE = /\b(?:update|insert\s+or\s+replace|delete\s+from)\b/i;
const rowRewritesOf = (nodes: SyntaxNode[]) =>
  nodes.flatMap((node) => {
    const text = CURSOR_WRITES.reduce(
      (left, cursor) => left.replaceAll(cursor, ""),
      (textOf(node) ?? "").replaceAll(/\s+/g, " ")
    );
    return ROW_REWRITE.test(text) ? [text] : [];
  });

test("capture-archive-handles: archive writers export no raw database and never rewrite an archived row", () => {
  expect(
    exportedRawTypesOf(
      nodesOf("export const openX = (dir: string): Database => open(dir);")
    ).length
  ).toBe(1);
  expect(
    rowRewritesOf(nodesOf('db.run("delete from messages where id = ?");'))
  ).toHaveLength(1);
  expect(rowRewritesOf(nodesOf('db.run("delete from copied");'))).toEqual([]);
  for (const file of ARCHIVE_WRITERS) {
    const store = nodesOf(readCode(file), file);
    expect(
      exportedRawTypesOf(store).map((node) => nameOf(node.typeName)),
      file
    ).toEqual([]);
    expect(rowRewritesOf(store), file).toEqual([]);
  }
});

// Only Life's own archive/derived SQLite modules may call raw openReadOnly / readOnlyKept under sources/.
// Every external OS or app SQLite store must open through openNativeStore, readOnlyNativeKept, or withReadOnlyDb(..., native).
const OWN_SQLITE_READERS = new Set([
  `${ROOT}sources/health/apple-health.ts`,
  `${ROOT}sources/archive/archived.ts`,
  `${ROOT}sources/shared/chat-reads.ts`,
  `${ROOT}sources/instagram/instagram-export-copy.ts`,
  `${ROOT}sources/photos/photos-descriptions.ts`,
  `${ROOT}sources/photos/photos-satellite.ts`,
  `${ROOT}sources/whatsapp/whatsapp-export.ts`,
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
    const calleeName = (node.callee as SyntaxNode | undefined)?.name;
    if (
      node.type === "CallExpression" &&
      typeof calleeName === "string" &&
      RAW_SQLITE_OPEN.test(calleeName)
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
        file.startsWith(`${ROOT}sources/`) && !OWN_SQLITE_READERS.has(file)
    )
    .flatMap(({ file, nodes }) =>
      rawSqliteOpensOf(nodes).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
});

const SQL_VERB =
  /^\s*(?:select|insert|update|delete|with|create|drop|alter)\b/iu;
const CREATED_TABLE = /\bcreate table (?:if not exists )?(\w+)/giu;
const VOICE_STORE = `${ROOT}voice-server/voice-store.ts`;
/** The strings of `nodes` that name one of `tables` in SQL. */
const sqlOnTablesOf = (nodes: SyntaxNode[], tables: string[]) => {
  const any = `(?:${tables.join("|")})\\b`;
  const named = new RegExp(
    `\\b(?:from|join|into|table|exists)\\s+${any}|\\bupdate\\s+${any}\\s+set\\b`,
    "iu"
  );
  return nodes.filter((node) => {
    const text = textOf(node) ?? "";
    return SQL_VERB.test(text) && named.test(text);
  });
};

// The voice store (`watch/voice.sqlite`) is read and written in `voice-server/` alone: a `Store` runs no SQL outside it
// (Fallow's `voice-server-db` zone), and nothing opens the file itself to query it. Backup and restore copy the file
// whole and name no table.
test("voice-store-sql: SQL on the voice store's tables stays in voice-server/", () => {
  const tables = [
    ...new Set(
      [...readCode(VOICE_STORE).matchAll(CREATED_TABLE)].map(
        ([, name = ""]) => name
      )
    ),
  ];
  expect(tables).toContain("turns");
  expect(tables).toContain("feed_state");
  const flagged = (code: string) => sqlOnTablesOf(nodesOf(code), tables).length;
  expect(flagged('db.query("select * from turns where job_id = ?");')).toBe(1);
  expect(
    flagged("db.query(`select t.refs as row from turns t join marks m`);")
  ).toBe(1);
  expect(flagged('db.run("insert or replace into marks values (?)");')).toBe(1);
  expect(flagged('db.run("update marks set refs = ?");')).toBe(1);
  expect(flagged("// select * from turns\nconst a = 1;")).toBe(0);
  expect(flagged('const say = "Update turns of this talk";')).toBe(0);
  expect(flagged('db.query("select * from thread_turns");')).toBe(0);
  const found = sources
    .filter(({ file }) => !file.startsWith(`${ROOT}voice-server/`))
    .filter(({ file }) => file.startsWith(ROOT))
    .flatMap(({ file, nodes }) =>
      sqlOnTablesOf(nodes, tables).length > 0 ? [file] : []
    );
  expect(found).toEqual([]);
  // The database itself is named by the folder's own zones alone.
  expect(
    boundariesOf(readCode)
      .rules.filter(({ allow }) => allow.includes("voice-server-db"))
      .map(({ from }) => from)
  ).toEqual(["voice-server-tests", "voice-server"]);
});

const optionalDescriptorMembersOf = (code: string) => {
  const start = code.indexOf("export type Descriptor =");
  if (start === -1) {
    return [];
  }
  // Scan until the closing `);\n` of `export type Descriptor = { ... } & (...)`.
  const end = code.indexOf("export const isActivity", start);
  const block = code.slice(start, end > start ? end : undefined);
  return [...block.matchAll(/^\s{2,6}([a-zA-Z]\w*)\?:/gm)].map(
    (m) => m[1] as string
  );
};

test("capture-descriptor-members-read: every optional Descriptor member and public service is live and documented", () => {
  for (const reason of Object.values(PUBLIC_SERVICE_REASONS)) {
    expect(reason.trim().length).toBeGreaterThan(0);
  }
  const contractCode = readCode(`${ROOT}sources/shared/contract.ts`);
  const members = optionalDescriptorMembersOf(contractCode);
  expect(members.length).toBeGreaterThan(20);
  const consumerCode = sources
    .filter(({ file }) => !file.startsWith(`${ROOT}sources/`))
    .map(({ file }) => readCode(file))
    .join("\n");
  const unread = members.filter(
    (name) => !new RegExp(`(?:\\.|\\b)${name}\\b`).test(consumerCode)
  );
  expect(unread).toEqual([]);
  // Rejecting check: a synthetic unused optional Descriptor member is flagged.
  expect(
    optionalDescriptorMembersOf(
      "export type Descriptor = {\n  unusedDemoCap?: () => void;\n};\nexport const isActivity"
    ).filter((name) => !new RegExp(`(?:\\.|\\b)${name}\\b`).test(consumerCode))
  ).toEqual(["unusedDemoCap"]);
});

const SQL_LIMIT = /\blimit\s+\?/i;
const BOUNDED_EVENT_READ =
  /deletedReadOf\(s\.name,\s*s\.read\)\(\s*new Date\(since\),\s*before\s*\)/;

const hasSqlLimit = (code: string, fnName: string) => {
  const start = code.indexOf(`export function ${fnName}(`);
  if (start === -1) {
    return false;
  }
  const end = code.indexOf("\nexport ", start + 1);
  const body = code.slice(start, end > start ? end : undefined);
  return SQL_LIMIT.test(body);
};

test("capture-bounded-ingest-and-incremental-copies: arrival queries carry SQL LIMIT, events.ts bounds read, and local copiers stamp-gate unchanged polls", () => {
  // Rejecting checks for SQL LIMIT detector.
  expect(
    hasSqlLimit(
      'export function incomingDemo() { return db.query("select rowid from m order by rowid").all(); }',
      "incomingDemo"
    )
  ).toBe(false);
  expect(
    hasSqlLimit(
      'export function incomingDemo() { return db.query("select rowid from m order by rowid limit ?").all(); }',
      "incomingDemo"
    )
  ).toBe(true);
  // Every incoming arrival query carries SQL LIMIT.
  expect(
    hasSqlLimit(
      readCode(`${ROOT}sources/archive/archived.ts`),
      "incomingArchived"
    )
  ).toBe(true);
  expect(
    hasSqlLimit(
      readCode(`${ROOT}sources/imessage/imessage.ts`),
      "incomingImessage"
    )
  ).toBe(true);
  expect(
    hasSqlLimit(readCode(`${ROOT}sources/mail/mail.ts`), "incomingMail")
  ).toBe(true);
  // events.ts passes an explicit upper time bound to deletedReadOf(s.name, s.read)(new Date(since), before).
  expect(readCode(`${ROOT}events/events.ts`)).toMatch(BOUNDED_EVENT_READ);
  // Local archive copiers gate unchanged polls on readStoreStamp or persisted header counts.
  for (const [file, token] of [
    [`${ROOT}sources/notes/notes-copy.ts`, "readStoreStamp"],
    [`${ROOT}sources/phone/phone-copy.ts`, "readStoreStamp"],
    [`${ROOT}sources/whatsapp/whatsapp-copy.ts`, "readStoreStamp"],
    [`${ROOT}sources/screen/screen-copy.ts`, "readHeadCount"],
  ] as const) {
    expect(readCode(file), file).toContain(token);
  }
});

const viewFetchErrors = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, text]) =>
    VIEW_DECLARATION.test(text) && VIEW_OWNED_READ.test(text) ? [file] : []
  );
test("phone views project read stores instead of owning network lifecycles", () => {
  const files = repoFiles(LIFE_CODE_DIR, ["apps/ios/Life"], [".swift"]);
  expect(
    viewFetchErrors(
      Object.fromEntries(files.map((file) => [file, readCode(file)]))
    )
  ).toEqual([]);
  expect(
    viewFetchErrors({
      "Also.swift":
        "struct Also: View { var body: some View { life.api.readPeople() } }",
      "Bad.swift": "struct Bad: View { @State var read = ReadState<Page>() }",
    })
  ).toEqual(["Also.swift", "Bad.swift"]);
});

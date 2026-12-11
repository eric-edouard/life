// One home per module (codebase-health, 10 Dec): memory's stage folders and their fallow zones, host's job folders,
// records/ for stored schemas only (each named in docs/SCHEMA.md with its store), wire/ for what crosses a boundary
// unstored. core/'s single-layer gate is in surfaces.test.ts; wire/'s and records/' import rules are fallow zones.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import type { Exemption } from "./exemptions";
import { readExemptions } from "./exemptions";
import type { SyntaxNode } from "./gate-source.test";
import {
  importsOf,
  nameOf,
  nodesIn,
  nodesOf,
  targetOf,
} from "./gate-source.test";

const SERVER = "apps/server/src/";
const NOT_PRODUCTION =
  /\.test\.tsx?$|\/test-support\/|\/test-data\/|\/fixtures\//u;

const listed = (...paths: string[]): string[] =>
  repoFiles(".", paths, [".ts", ".tsx"]).filter((f) => !NOT_PRODUCTION.test(f));

const filesWithText = (paths: string[]): [string, string][] =>
  listed(...paths).map((f) => [f, readFileSync(f, "utf8")]);

test("every records/ file is named in docs/SCHEMA.md", (): void => {
  const schema = readFileSync("docs/SCHEMA.md", "utf8");
  const unnamed = (files: string[], doc: string) =>
    files.filter((f) => !doc.includes(`\`records/${basename(f)}\``));
  expect(unnamed(listed(`${SERVER}records`), schema)).toStrictEqual([]);
  expect(unnamed(["apps/server/src/records/made-up.ts"], schema)).toStrictEqual(
    ["apps/server/src/records/made-up.ts"]
  );
});

// Runtime and development imports have separate inventories; scripts never expand voice's shipped core surface.
const CORE_USED_BY_VOICE = [
  "cached",
  "clock",
  "distance",
  "embedder",
  "fusion",
  "hash",
  "log-line",
  "prices",
  "quiet",
  "restic",
  "sqlite",
  "thrown-error",
  "time-zone",
];
const CORE_USED_BY_VOICE_SCRIPTS = [
  "cli-env",
  "clock",
  "git",
  "hash",
  "helper-environment",
  "paths",
  "platform",
  "proc",
];
const VOICE = [
  "apps/voice-server/",
  "packages/voice-db/",
  "scripts/bench/stt-bench/",
  "scripts/voice/",
];
const SHARED = "apps/server/src/core/";
const voiceSharedOf = (files: Map<string, string>, dev: boolean) => {
  const dependencies = (file: string, text: string) => {
    const nodes = nodesOf(text, file);
    return [
      ...importsOf(nodes),
      ...nodes.flatMap((n) =>
        n.type === "NewExpression" && nameOf(n.callee) === "URL"
          ? [nameOf((n.arguments as SyntaxNode[])[0]) ?? ""]
          : []
      ),
    ]
      .map((spec) => targetOf(file, spec))
      .filter((target) => target.startsWith("apps/server/"))
      .map((target) => `${target}.ts`);
  };
  const used = new Set(
    [...files].flatMap(([file, text]) =>
      VOICE.some((root) => file.startsWith(root)) &&
      (file.startsWith("scripts/") || file.includes("/scripts/")) === dev
        ? dependencies(file, text)
        : []
    )
  );
  for (const file of used) {
    for (const dependency of dependencies(file, files.get(file) ?? "")) {
      used.add(dependency);
    }
  }
  return [...used].sort();
};

test("voice runtime and dev scripts each use only their declared shared core closure", (): void => {
  const files = new Map(
    filesWithText([
      "apps",
      "packages",
      "scripts/voice",
      "scripts/bench/stt-bench",
    ])
  );
  expect(voiceSharedOf(files, false)).toStrictEqual(
    CORE_USED_BY_VOICE.map((f) => `${SHARED}${f}.ts`)
  );
  expect(voiceSharedOf(files, true)).toStrictEqual(
    CORE_USED_BY_VOICE_SCRIPTS.map((f) => `${SHARED}${f}.ts`)
  );
  const made = new Map([
    [
      "apps/voice-server/src/made-up.ts",
      'export {x} from "@life/server/src/core/made-up"',
    ],
    [
      `${SHARED}made-up.ts`,
      'const worker = new URL("../models/made-up.ts", import.meta.url)',
    ],
    ["scripts/voice/made-up.ts", 'import "@life/server/src/core/platform"'],
  ]);
  expect(voiceSharedOf(made, false)).toStrictEqual([
    `${SHARED}made-up.ts`,
    "apps/server/src/models/made-up.ts",
  ]);
  expect(voiceSharedOf(made, true)).toStrictEqual([`${SHARED}platform.ts`]);
});

// memory/'s stage folders, in their fallow zones' one-way order: each imports only the folders above it
// (docs/architecture.md, the `memory/` row). The root holds only the entry points that cross stages.
const MEMORY = `${SERVER}memory/`;
export const MEMORY_FOLDERS = [
  "store",
  "corrections",
  "time",
  "identity",
  "asks",
  "refs",
  "runs",
  "units",
  "index",
  "people",
  "episodes",
  "observations",
  "ledger",
  "pages",
  "intake",
  "communication-styles",
  "appointments",
  "search",
  "matters",
  "decisions",
  "reads",
];
const MEMORY_ROOT = [
  "delete-from-memory.ts",
  "deletion-targets.ts",
  "derived-stores.ts",
  "historical-collection.ts",
];

const misplacedOf = (
  files: string[],
  under: string,
  folders: string[],
  root: string[]
) =>
  files.filter((f) => {
    const [first = "", ...rest] = f.slice(under.length).split("/");
    return rest.length > 0 ? !folders.includes(first) : !root.includes(first);
  });

test("memory/: every file sits in a stage folder; the root holds only the cross-stage entry points", (): void => {
  const misplaced = (files: string[]) =>
    misplacedOf(files, MEMORY, MEMORY_FOLDERS, MEMORY_ROOT);
  expect(misplaced(listed(MEMORY))).toStrictEqual([]);
  const made = [`${MEMORY}made-up.ts`, `${MEMORY}odd/made-up.ts`];
  expect(misplaced([...made, `${MEMORY}units/units.ts`])).toStrictEqual(made);
});

test("docs/architecture.md's memory/ row names every stage folder, in zone order", (): void => {
  const namedInOrder = (line: string, folders: string[]) =>
    folders
      .map((f) => line.indexOf(`\`${f}/\``))
      .every((at, i, all) => at > (all[i - 1] ?? -1));
  const row =
    readFileSync("docs/architecture.md", "utf8")
      .split("\n")
      .find((line) => line.startsWith("| `memory/` |")) ?? "";
  expect(namedInOrder(row, MEMORY_FOLDERS)).toBe(true);
  expect(namedInOrder(row, [...MEMORY_FOLDERS, "made-up"])).toBe(false);
});

interface FallowBoundaries {
  rules: { allow: string[]; from: string }[];
  zones: { name: string; patterns: string[] }[];
}
const ZONES = "fallow-memory-zones";
const ZONE_PREFIX = /^memory-(?:allow-)?/u;
const CARD_FOLDERS = /\/(?:decisions|matters)\//u;
const CONSTANT = /^[A-Z][A-Z_]*$/u;
const EXPORTED = /^export (?:const|function|async function) (\w+)/gmu;
const folderOfZone = (zone: string) => zone.replace(ZONE_PREFIX, "");
/** The folders whose `memory-allow-*` zone B-MEMORY retired (#3005): one coming back is a wrong-way import again. */
const RETIRED_ALLOWANCES = [
  "refs",
  "runs",
  "units",
  "index",
  "people",
  "episodes",
  "observations",
  "pages",
  "communication-styles",
];

/**
 * What is wrong with memory's zones: one `memory-<folder>` zone per stage folder in `MEMORY_FOLDERS`' order, each
 * allowed only the memory zones above it (and its own allowance zone); each `memory-allow-<folder>` zone (today's wrong-way imports) holding exactly
 * the paths of its folder's dated `fallow-memory-zones` rows in `scripts/gates/exemptions.json`. Pure.
 */
export function memoryZoneProblemsOf(
  { rules, zones }: FallowBoundaries,
  rows: Exemption[]
) {
  const problems: string[] = [];
  const folderZones = zones
    .map((z) => z.name)
    .filter(
      (name) =>
        name.startsWith("memory-") &&
        MEMORY_FOLDERS.includes(folderOfZone(name)) &&
        !name.startsWith("memory-allow-")
    );
  if (folderZones.join() !== MEMORY_FOLDERS.map((f) => `memory-${f}`).join()) {
    problems.push(`folder zones out of order: ${folderZones.join(", ")}`);
  }
  for (const { allow, from } of rules) {
    const at = MEMORY_FOLDERS.indexOf(folderOfZone(from));
    if (
      !from.startsWith("memory-") ||
      from.startsWith("memory-allow-") ||
      at < 0
    ) {
      continue;
    }
    for (const to of allow.filter((z) => z.startsWith("memory-"))) {
      // A folder's own allowance zone holds files of that folder.
      const reach = to.startsWith("memory-allow-") ? at + 1 : at;
      if (!(MEMORY_FOLDERS.indexOf(folderOfZone(to)) < reach)) {
        problems.push(`${from} allows ${to}, not above it`);
      }
    }
  }
  const dated = rows.filter((r) => r.gate === ZONES);
  const allowZones = zones.filter((z) => z.name.startsWith("memory-allow-"));
  for (const zone of allowZones) {
    if (RETIRED_ALLOWANCES.includes(folderOfZone(zone.name))) {
      problems.push(`${zone.name} is retired`);
    }
    const want = dated
      .filter((r) => r.path.startsWith(`${MEMORY}${folderOfZone(zone.name)}/`))
      .map((r) => r.path)
      .sort();
    if (zone.patterns.toSorted().join() !== want.join()) {
      problems.push(`${zone.name} is not its ${ZONES} rows`);
    }
  }
  for (const row of dated) {
    if (!allowZones.some((z) => z.patterns.includes(row.path))) {
      problems.push(`${row.path} has no memory-allow zone`);
    }
  }
  return problems;
}

test("memory/'s fallow zones run one way, stage by stage; each wrong-way allowance is a dated exemption row", (): void => {
  const { boundaries } = JSON.parse(readFileSync(".fallowrc.json", "utf8")) as {
    boundaries: FallowBoundaries;
  };
  const rows = readExemptions();
  expect(memoryZoneProblemsOf(boundaries, rows)).toStrictEqual([]);
  const zone = (
    name: string,
    patterns = [`${MEMORY}${folderOfZone(name)}/**`]
  ) => ({ name, patterns });
  const folders = MEMORY_FOLDERS.map((f) => zone(`memory-${f}`));
  const ok = { rules: [], zones: folders };
  expect(memoryZoneProblemsOf(ok, [])).toStrictEqual([]);
  const swapped = [folders[1], folders[0], ...folders.slice(2)].filter(
    (z) => z !== undefined
  );
  expect(memoryZoneProblemsOf({ rules: [], zones: swapped }, [])).toHaveLength(
    1
  );
  const below = {
    rules: [{ allow: ["memory-reads"], from: "memory-store" }],
    zones: folders,
  };
  expect(memoryZoneProblemsOf(below, [])).toStrictEqual([
    "memory-store allows memory-reads, not above it",
  ]);
  const ledger = `${MEMORY}ledger/instructions.ts`;
  const row = {
    due: "2026-12-31",
    gate: ZONES,
    issue: 1,
    path: ledger,
    reason: "r",
  };
  const withZone = {
    rules: [],
    zones: [zone("memory-allow-ledger", [ledger]), ...folders],
  };
  expect(memoryZoneProblemsOf(withZone, [row])).toStrictEqual([]);
  expect(memoryZoneProblemsOf(withZone, [])).toStrictEqual([
    "memory-allow-ledger is not its fallow-memory-zones rows",
  ]);
  expect(memoryZoneProblemsOf(ok, [row])).toStrictEqual([
    `${ledger} has no memory-allow zone`,
  ]);
  const refs = `${MEMORY}refs/refs.ts`;
  const retired = {
    rules: [],
    zones: [zone("memory-allow-refs", [refs]), ...folders],
  };
  expect(memoryZoneProblemsOf(retired, [{ ...row, path: refs }])).toStrictEqual(
    ["memory-allow-refs is retired"]
  );
});

/** A module's exported names: declarations, each `export { … }` specifier, a default. Pure. */
export const exportCountOf = (text: string) =>
  nodesOf(text).reduce((sum, node) => {
    if (node.type === "ExportDefaultDeclaration") {
      return sum + 1;
    }
    if (node.type !== "ExportNamedDeclaration") {
      return sum;
    }
    const declaration = node.declaration as SyntaxNode | null;
    const declared =
      (declaration?.declarations as unknown[] | undefined)?.length ??
      (declaration ? 1 : 0);
    return sum + declared + (node.specifiers as unknown[]).length;
  }, 0);

// Each memory/ file has one job its name states (decisions/ and matters/ are their batches'; memory-paths.ts is the
// list of paths, pinned below). Only ever lowered.
const MAX_EXPORTS = 38;
const MEMORY_PATHS = `${MEMORY}store/memory-paths.ts`;
test("memory/: no stage file exports more than MAX_EXPORTS names, and none is a barrel", (): void => {
  const files = listed(MEMORY).filter(
    (f) => f !== MEMORY_PATHS && !CARD_FOLDERS.test(f)
  );
  const over = files.filter(
    (f) => exportCountOf(readFileSync(f, "utf8")) > MAX_EXPORTS
  );
  expect(over).toStrictEqual([]);
  const many = Array.from(
    { length: MAX_EXPORTS + 1 },
    (_, i) => `export const a${i} = ${i};`
  ).join("\n");
  expect(exportCountOf(many)).toBe(MAX_EXPORTS + 1);
  expect(exportCountOf("export { a, b } from './x';\nexport type C = 1;")).toBe(
    3
  );
  const barrels = (texts: [string, string][]) =>
    texts.filter(([, text]) => text.includes("noBarrelFile")).map(([f]) => f);
  expect(barrels(files.map((f) => [f, readFileSync(f, "utf8")]))).toStrictEqual(
    []
  );
  expect(
    barrels([["m.ts", "// biome-ignore lint/performance/noBarrelFile: x"]])
  ).toStrictEqual(["m.ts"]);
});

/** What in a paths file is not a path: an export neither an upper-case constant nor an `xPath` function, or a disk read. Pure. */
export const notPathsOf = (text: string) => [
  ...(text.includes('"node:fs"') ? ["node:fs"] : []),
  ...[...text.matchAll(EXPORTED)]
    .map(([, name = ""]) => name)
    .filter((name) => !(CONSTANT.test(name) || name.endsWith("Path"))),
];

test("memory/store/memory-paths.ts holds paths only: constants and xPath functions, no read or write", (): void => {
  expect(notPathsOf(readFileSync(MEMORY_PATHS, "utf8"))).toStrictEqual([]);
  expect(
    notPathsOf(
      'import { readFileSync } from "node:fs";\nexport const readUnits = () => 1;\nexport const A_PATH = 1;'
    )
  ).toStrictEqual(["node:fs", "readUnits"]);
});

// records/ holds stored records only: each file and the store its records are written to (docs/SCHEMA.md names it).
// A schema nothing stores lives in wire/ (crosses a boundary) or with its one user.
const STORED_IN: Record<string, string> = {
  "appointment-event.ts": "memory/appointment-events.jsonl",
  "appointment.ts": "memory/appointments.json",
  "areas.ts": "truth/areas.yaml",
  "chat-mark.ts": "state/chat-marks.json",
  "chat-read-through.ts": "state/chat-read-through.json",
  "chats.ts": "truth/chats.yaml",
  "closeness-line.ts": "memory/closeness.jsonl",
  "communication-style.ts": "memory/communication-styles/",
  "contact-person.ts": "memory/people-contacts.jsonl",
  "correction.ts": "memory/corrections.jsonl",
  "episode.ts": "memory/episodes/",
  "eval-score.ts": "memory/scores.jsonl",
  "extracted.ts": "memory/extracted.jsonl",
  "fact-check-answer.ts": "memory/fact-check-answers.jsonl",
  "fact-check.ts": "memory/fact-checks.jsonl",
  "fields.ts": "the fields every stored record above shares",
  "file-entry.ts": "memory/files.jsonl",
  "history.ts": "memory/histories/",
  "icon-pick.ts": "memory/icon-picks.jsonl",
  "imported.ts": "memory/imported.jsonl",
  "inferred-person.ts": "memory/people-inferred.jsonl",
  "ledger-entry.ts": "memory/ledger.jsonl",
  "matter-event.ts": "memory/matter-log.jsonl",
  "matter.ts": "memory/matter-log.jsonl (a matter as its events fold it)",
  "memory-label.ts": "memory/labels.jsonl",
  "observation.ts": "memory/observations/",
  "organizations.ts": "truth/organizations.yaml",
  "owner-change.ts": "state/owner-changes.jsonl",
  "owner-text.ts": "truth/me.md (text sections, no second owner record)",
  "people-file.ts": "truth/people.yaml",
  "persona.ts": "memory/personas/",
  "project.ts": "truth/projects/",
  "publication.ts": "memory/publications.jsonl",
  "read-reply.ts": "memory/read-replies/",
  "registered-agent.ts": "desk.sqlite (agents, waits, quiet lines)",
  "situation.ts": "memory/situations/",
  "source.ts": "the archive and imports' source events",
  "supersession.ts": "memory/supersessions.jsonl",
  "unit.ts": "memory/units/",
  "unresolved.ts": "memory/unresolved.jsonl",
  "verdict.ts": "memory/verdicts.jsonl",
  "zone.ts": "memory/zones.jsonl",
};

/** Each records/ file with no store, or not on a stored row of docs/SCHEMA.md. Pure. */
export const unstoredOf = (files: string[], schema: string) => {
  const rows = schema.split("\n");
  return files
    .map((f) => basename(f))
    .filter(
      (name) =>
        !(
          name in STORED_IN &&
          rows.some(
            (row) =>
              row.includes(`\`records/${name}\``) &&
              !row.includes("never stored")
          )
        )
    );
};

test("records/ holds stored records only: each file has its store and a stored row in docs/SCHEMA.md", (): void => {
  const files = listed(`${SERVER}records`);
  expect(
    unstoredOf(files, readFileSync("docs/SCHEMA.md", "utf8"))
  ).toStrictEqual([]);
  expect(Object.keys(STORED_IN).toSorted()).toStrictEqual(
    files.map((f) => basename(f)).toSorted()
  );
  expect(
    unstoredOf(
      ["records/made-up.ts", "records/unit.ts"],
      "| `records/unit.ts` | units |"
    )
  ).toStrictEqual(["made-up.ts"]);
  expect(
    unstoredOf(["records/unit.ts"], "| `records/unit.ts` | never stored |")
  ).toStrictEqual(["unit.ts"]);
});

const STORED_LINE_CALLS = new Set(["appendJsonl", "readAppended", "rowsOf"]);

/** Each stored-line read or write (`rowsOf`, `readAppended`, `appendJsonl`) whose schema is imported from wire/. Pure. */
export function wireStoredOf(file: string, text: string) {
  const nodes = nodesOf(text, file);
  const fromWire = new Set(
    nodes
      .filter(
        (n) =>
          n.type === "ImportDeclaration" &&
          importsOf([n]).some((spec) => targetOf(file, spec).includes("/wire/"))
      )
      .flatMap((n) =>
        (n.specifiers as { local: unknown }[]).map((sp) => nameOf(sp.local))
      )
  );
  return nodes
    .filter(
      (n) =>
        n.type === "CallExpression" &&
        STORED_LINE_CALLS.has(nameOf(n.callee) ?? "")
    )
    .map((n) => nameOf((n.arguments as SyntaxNode[])[1]))
    .filter((schema) => schema !== undefined && fromWire.has(schema))
    .map((schema) => `${file}: ${schema}`);
}

test("a stored line is never read or written with a wire/ schema", (): void => {
  expect(
    filesWithText([SERVER]).flatMap(([f, text]) => wireStoredOf(f, text))
  ).toStrictEqual([]);
  const fixture =
    'import { ChatMessage } from "../../apps/server/src/wire/chat-message";\nrowsOf(P, ChatMessage);';
  expect(wireStoredOf(`${SERVER}memory/x.ts`, fixture)).toStrictEqual([
    `${SERVER}memory/x.ts: ChatMessage`,
  ]);
});

// host/'s job folders (docs/architecture.md, the `host/` row); its root holds only the two entry points.
const HOST = `${SERVER}host/`;
const HOST_FOLDERS = [
  "acts",
  "agents",
  "backups",
  "cards",
  "commands",
  "connector",
  "design",
  "http",
  "integrations",
  "matters",
  "messaging",
  "night",
  "outputs",
  "platform",
  "processes",
  "release-steps",
  "search",
  "settings",
  "setup",
  "status",
  "watcher",
  "windows",
];

test("host/: every file sits in a job folder; the root holds only cli.ts and gateway.ts", (): void => {
  const misplaced = (files: string[]) =>
    misplacedOf(files, HOST, HOST_FOLDERS, ["cli.ts", "gateway.ts"]);
  expect(misplaced(listed(HOST))).toStrictEqual([]);
  const made = [`${HOST}made-up.ts`, `${HOST}odd/made-up.ts`];
  expect(misplaced([...made, `${HOST}cli.ts`])).toStrictEqual(made);
  const row =
    readFileSync("docs/architecture.md", "utf8")
      .split("\n")
      .find((line) => line.startsWith("| `host/` |")) ?? "";
  expect(HOST_FOLDERS.filter((f) => !row.includes(`\`${f}/\``))).toStrictEqual(
    []
  );
});

// G12 (memory.modularity.pure-domain): rules compose independently of storage. A pure module takes every context it
// needs (a zone history, the people, the rows) from its caller: no disk, store or settings import, and no default
// parameter that calls a function (`tz = zoneAt(iso)` reads the store behind its caller's back).
const PURE_MODULES = [
  "corrections/status-folds.ts",
  "identity/slugs.ts",
  "people/who.ts",
  "refs/ref-kinds.ts",
  "time/zone-time.ts",
  "units/unit-now.ts",
];
const IMPURE_IMPORT =
  /^(?:node:fs|bun:sqlite)$|\/core\/(?:settings|files)$|\/memory\/time\/zone-store$|\/memory\/store\/(?!memory-paths$|page-cursor$)/u;

/** What makes `file` impure: each value import that reads storage, and each default parameter that calls. Pure. */
export function impurityOf(file: string, text: string) {
  const nodes = nodesOf(text, file);
  const imports = nodes
    .filter((n) => n.type === "ImportDeclaration" && n.importKind !== "type")
    .flatMap((n) => importsOf([n]))
    .filter((spec) => IMPURE_IMPORT.test(targetOf(file, spec)))
    .map((spec) => `${file} imports ${spec}`);
  const defaults = nodes
    .filter(
      (n) =>
        n.type === "AssignmentPattern" &&
        nodesIn(n.right).some((r) => r.type === "CallExpression")
    )
    .map((n) => `${file}: default ${nameOf(n.left) ?? "parameter"} calls`);
  return [...imports, ...defaults];
}

test("memory/'s pure modules take their context from their callers", (): void => {
  expect(
    PURE_MODULES.flatMap((f) =>
      impurityOf(`${MEMORY}${f}`, readFileSync(`${MEMORY}${f}`, "utf8"))
    )
  ).toStrictEqual([]);
  const at = `${MEMORY}time/zone-time.ts`;
  expect(
    impurityOf(
      at,
      'import { zoneAt } from "../../apps/server/src/memory/time/zone-store";'
    )
  ).toStrictEqual([`${at} imports ./zone-store`]);
  expect(
    impurityOf(at, "export const wall = (iso: string, tz = zoneAt(iso)) => tz;")
  ).toStrictEqual([`${at}: default tz calls`]);
  expect(
    impurityOf(
      at,
      'import type { ZoneLine } from "../../apps/server/src/memory/time/zone-store";\nconst f = (n = 1) => n;'
    )
  ).toStrictEqual([]);
});

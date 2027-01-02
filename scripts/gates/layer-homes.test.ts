// One home per module (codebase-health, 10 Dec): memory's stage folders and their fallow zones, host's job folders,
// records/ for stored schemas only (each named in docs/SCHEMA.md with its store), wire/ for what crosses a boundary
// unstored. core/'s single-layer gate is in surfaces.test.ts; wire/'s and records/' import rules are fallow zones.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { z } from "zod";

import type { Zone } from "../gen/folder-order";
import {
  HOST_DIR,
  HOST_FOLDERS,
  HOST_ROOT,
  hostZones,
  MEMORY_DIR,
  MEMORY_FOLDERS,
  MEMORY_ROOT,
  memoryZones,
} from "../gen/folder-order";
import {
  arrayAt,
  importsOf,
  isInstructionsFile,
  nameOf,
  nodeAt,
  nodesAt,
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
  "agent-providers",
  "cached",
  "clock",
  "cpu-priority",
  "developer-reporting-events",
  "developer-reporting",
  "digest",
  "distance",
  "embedder",
  "file-access",
  "files",
  "fusion",
  "hash",
  "helper-environment",
  "host-lease-read",
  "life-processes",
  "local-http",
  "local-speech-languages",
  "log-line",
  "model-selection",
  "phone-digits",
  "prices",
  "quiet",
  "redact",
  "reporting-consent",
  "restic-locks",
  "restic",
  "sqlite",
  "tend-heap",
  "thrown-error",
  "time-zone",
  "wake-words",
];
const CORE_USED_BY_VOICE_SCRIPTS = [
  "cli-env",
  "clock",
  "cpu-priority",
  "digest",
  "hash",
  "helper-environment",
  "path-inside",
  "paths",
  "platform",
  "proc",
  "thrown-error",
];
const VOICE = ["apps/voice-server/", "packages/voice-db/", "scripts/voice/"];
const SHARED = "apps/server/src/core/";
/** The voice server's one door into Life's models/: what it reaches past it is that call's own (fallow's zone). */
const VOICE_MODEL_CALL = "apps/server/src/models/voice-model-call.ts";
const voiceSharedOf = (files: Map<string, string>, dev: boolean) => {
  const dependencies = (file: string, text: string) => {
    const nodes = nodesOf(text, file);
    return [
      ...importsOf(nodes),
      ...nodes.flatMap((n) =>
        n.type === "NewExpression" && nameOf(n.callee) === "URL"
          ? [nameOf(nodesAt(n, "arguments")[0]) ?? ""]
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
    if (file === VOICE_MODEL_CALL) {
      continue;
    }
    for (const dependency of dependencies(file, files.get(file) ?? "")) {
      used.add(dependency);
    }
  }
  return [...used].sort();
};

test("voice runtime and dev scripts each use only their declared shared core closure", (): void => {
  const files = new Map(filesWithText(["apps", "packages", "scripts/voice"]));
  expect(voiceSharedOf(files, false)).toStrictEqual([
    ...CORE_USED_BY_VOICE.map((f) => `${SHARED}${f}.ts`),
    VOICE_MODEL_CALL,
  ]);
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

/** The two layers split into folders, each with its one order (`scripts/gen/folder-order.ts`). */
const ORDERED = [
  {
    dir: MEMORY_DIR,
    folders: MEMORY_FOLDERS,
    layer: "memory",
    root: MEMORY_ROOT,
  },
  { dir: HOST_DIR, folders: HOST_FOLDERS, layer: "host", root: HOST_ROOT },
];

test("memory/ and host/: every file sits in a folder of the order; the root holds only the entry points", (): void => {
  for (const { dir, folders, root } of ORDERED) {
    const misplaced = (files: string[]) =>
      misplacedOf(files, dir, folders, root);
    expect(misplaced(listed(dir))).toStrictEqual([]);
    const made = [`${dir}made-up.ts`, `${dir}odd/made-up.ts`];
    expect(
      misplaced([...made, `${dir}${root[0]}`, `${dir}${folders[0]}/made-up.ts`])
    ).toStrictEqual(made);
  }
});

interface FallowBoundaries {
  rules: { allow: string[]; from: string }[];
  zones: { name: string; patterns: string[] }[];
}
const CARD_FOLDERS = /\/(?:owner-requests|matters)\//u;
const CONSTANT = /^[A-Z][A-Z_]*$/u;
const EXPORTED = /^export (?:const|function|async function) (\w+)/gmu;
const SPLIT_LAYER = /^(?:memory|host)-/u;

/**
 * What is wrong with the zones of `memory/` and `host/`: they are the ones the order generates
 * (`scripts/gen/folder-order.ts`), byte for byte. Any other `memory-*` or `host-*` zone is an exception to the order,
 * and there are none. Pure.
 */
export function folderZoneProblemsOf({ rules, zones }: FallowBoundaries) {
  const generated = [...memoryZones(), ...hostZones()];
  const known = new Set(generated.map(([name]) => name));
  const problems = zones
    .map((z) => z.name)
    .filter((n) => SPLIT_LAYER.test(n) && !known.has(n))
    .map((name) => `${name} is not a zone the order generates`);
  const order = zones.map((z) => z.name).filter((name) => known.has(name));
  if (order.join(",") !== [...known].join(",")) {
    problems.push(`zones out of order: ${order.join(", ")}`);
  }
  for (const [name, patterns, allow] of generated) {
    const zone = zones.find((z) => z.name === name);
    if (zone && zone.patterns.join(",") !== patterns.join(",")) {
      problems.push(`${name} does not hold exactly ${patterns.join(", ")}`);
    }
    const allowed = rules
      .filter((r) => r.from === name)
      .flatMap((r) => r.allow);
    problems.push(
      ...allowed
        .filter((to) => !allow.includes(to))
        .map((to) => `${name} allows ${to}, not before it`)
    );
  }
  return problems;
}

/** What is wrong with the order itself: a folder zone allowed a zone of its layer that does not come before it. Pure. */
const orderProblemsOf = (zones: Zone[]) =>
  ORDERED.flatMap(({ folders, layer }) =>
    folders.flatMap((folder, at) => {
      const below = new Set(folders.slice(0, at).map((f) => `${layer}-${f}`));
      const allow = zones.find(([n]) => n === `${layer}-${folder}`)?.[2] ?? [];
      return allow
        .filter((to) => to.startsWith(`${layer}-`) && !below.has(to))
        .map((to) => `${layer}-${folder} allows ${to}`);
    })
  );

const FallowBoundariesSchema = z.object({
  rules: z.array(z.object({ allow: z.array(z.string()), from: z.string() })),
  zones: z.array(z.object({ name: z.string(), patterns: z.array(z.string()) })),
});

test("memory/ and host/: the zones are exactly the order's, one way, with no exception", (): void => {
  const { boundaries } = z
    .object({ boundaries: FallowBoundariesSchema })
    .parse(JSON.parse(readFileSync(".fallowrc.json", "utf8")));
  expect(folderZoneProblemsOf(boundaries)).toStrictEqual([]);
  expect(orderProblemsOf([...memoryZones(), ...hostZones()])).toStrictEqual([]);
  const changed = (change: (b: FallowBoundaries) => void) => {
    const copy = structuredClone(boundaries);
    change(copy);
    return folderZoneProblemsOf(copy);
  };
  // An allowance: a zone of its own ahead of the folder's, for memory/ and for host/.
  const refs = [`${MEMORY_DIR}refs/refs.ts`];
  for (const name of ["memory-allow-refs", "memory-odd", "host-allow-acts"]) {
    expect(
      changed((b) => {
        b.zones.unshift({ name, patterns: refs });
      })
    ).toStrictEqual([`${name} is not a zone the order generates`]);
  }
  // An allowance hidden in a real zone: a folder reaching one after it, or a folder's file named by the root's zone.
  expect(
    changed((b) => {
      b.rules
        .find((r) => r.from === "memory-store")
        ?.allow.push("memory-reads");
    })
  ).toStrictEqual(["memory-store allows memory-reads, not before it"]);
  expect(
    changed((b) => {
      b.zones.find((z) => z.name === "memory-entry")?.patterns.push(...refs);
    })
  ).toHaveLength(1);
  // host/ the same: a new folder given reach over one after it, and the Windows host given the terminal's commands.
  for (const [from, to] of [
    ["host-bridges", "host-messaging"],
    ["host-platform", "host-http"],
    ["host-windows", "host-commands"],
  ] as const) {
    expect(
      changed((b) => {
        b.rules.find((r) => r.from === from)?.allow.push(to);
      })
    ).toStrictEqual([`${from} allows ${to}, not before it`]);
  }
  // A second rule for the same zone counts too, and so does a zone listed out of turn or gone.
  expect(
    changed((b) => {
      b.rules.push({ allow: ["memory-observer"], from: "memory-reads" });
    })
  ).toStrictEqual(["memory-reads allows memory-observer, not before it"]);
  expect(
    changed((b) => {
      b.zones = b.zones.toReversed();
    })
  ).toHaveLength(1);
  expect(
    changed((b) => {
      b.zones = b.zones.filter((z) => z.name !== "memory-refs");
    })
  ).toHaveLength(1);
  expect(
    orderProblemsOf([["memory-store", [], ["core-io", "memory-reads"]]])
  ).toStrictEqual(["memory-store allows memory-reads"]);
  expect(
    orderProblemsOf([["host-health", [], ["core-io", "host-status"]]])
  ).toStrictEqual(["host-health allows host-status"]);
  // The Windows host comes last and still runs no command of the terminal's.
  expect(
    hostZones().find(([name]) => name === "host-windows")?.[2]
  ).not.toContain("host-commands");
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
    const declaration = nodeAt(node, "declaration");
    const declared =
      declaration !== undefined && Array.isArray(declaration.declarations)
        ? declaration.declarations.length
        : declaration
          ? 1
          : 0;
    return sum + declared + arrayAt(node, "specifiers").length;
  }, 0);

// Each memory/ file has one job its name states (owner-requests/ and matters/ are their batches'; memory-paths.ts is the
// list of paths, pinned below). Only ever lowered.
const MAX_EXPORTS = 38;
const MEMORY_PATHS = `${MEMORY_DIR}store/memory-paths.ts`;
test("memory/: no stage file exports more than MAX_EXPORTS names (oxc/no-barrel-file blocks barrels)", (): void => {
  const files = listed(MEMORY_DIR).filter(
    (f) =>
      f !== MEMORY_PATHS && (!CARD_FOLDERS.test(f) || isInstructionsFile(f))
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
  "chat-filter-reading.ts": "state/chat-filter-readings.json",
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
  "learned-skill.ts": "memory/learned-skills.jsonl",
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
  "model-analysis-result.ts": "memory/read-replies/",
  "registered-agent.ts": "agent-service.sqlite (agents, waits, quiet lines)",
  "situation.ts": "memory/situations/",
  "source.ts": "the archive and imports' source events",
  "supersession.ts": "memory/supersessions.jsonl",
  "unit.ts": "memory/units/",
  "unresolved.ts": "memory/unresolved.jsonl",
  "verdict.ts": "memory/verdicts.jsonl",
  "plugin-source.ts": "memory/plugin-sources.jsonl",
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
      .flatMap((n) => nodesAt(n, "specifiers").map((sp) => nameOf(sp.local)))
  );
  return nodes
    .filter(
      (n) =>
        n.type === "CallExpression" &&
        STORED_LINE_CALLS.has(nameOf(n.callee) ?? "")
    )
    .map((n) => nameOf(nodesAt(n, "arguments")[1]))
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
  /^(?:node:fs|bun:sqlite)$|\/core\/(?:settings|files)$|\/memory\/time\/zone-store$|\/memory\/(?:derived-stores$|store\/(?!memory-paths$|page-cursor$))/u;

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
      impurityOf(`${MEMORY_DIR}${f}`, readFileSync(`${MEMORY_DIR}${f}`, "utf8"))
    )
  ).toStrictEqual([]);
  const at = `${MEMORY_DIR}time/zone-time.ts`;
  expect(
    impurityOf(at, 'import { zoneAt } from "./zone-store";')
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

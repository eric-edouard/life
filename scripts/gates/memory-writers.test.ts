// G1 + G2 (`memory.gating.append-deletion`, `memory.modularity.read-write-sends`, `record-ownership`): each memory/ file
// is written only by its named writers (`memory-writers.json`), under the lock or by single synchronous appends; a
// `deleted` correction only by the deletion door; memory.md's writer table is generated here. G2: see readWriteProblemsOf.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";

import type { SyntaxNode } from "./gate-source.test";
import {
  nameOf,
  nodesIn,
  parseCode,
  ROOT,
  TEST_FILE,
  targetOf,
} from "./gate-source.test";

type Lock = "always" | "single-line";
/** One stored file under memory/: its named writers (`<file under apps/server/src/>:<top-level name>`) and its lock. */
interface WriterRow {
  locked: Lock;
  stored: string;
  writers: string[];
}

/** One row per stored file under memory/ (`memory-writers.json`): the source of `.claude/rules/memory.md`'s writer table. */
const WRITERS: WriterRow[] = JSON.parse(
  readFileSync("scripts/gates/memory-writers.json", "utf8")
);

/** Callers that may reach an `always` writer outside the lock: each with its reason. */
const UNLOCKED_CALLERS: Record<string, string> = {
  // Setup writes the first zone into the staging folder before the memory repo exists: no other process can see it.
  "host/setup/init.ts:init": "staging folder before the repo exists",
};
/**
 * Step tables whose every entry runs under the lock where it is run (`runLockedStep`, `nightLocked`, backfill's
 * `locked(() => steps.…)`): a table hands its steps on by reference, so the walk takes them as lock roots.
 */
const LOCKED_TABLES: Record<string, string> = {
  "host/night/backfill.ts:STEPS": "backfill's locked(() => steps.…)",
  "host/night/processing-steps.ts:PROCESSING_STEPS":
    "runLockedStep and the night's nightLocked",
  "host/watcher/style-refresh.ts:depsNow": "deps.locked(() => deps.make(w))",
};
/** Writers that may do more than append on a `single-line` file: each with its reason. */
const NOT_APPENDS: Record<string, string> = {
  // His yes of 17 Dec 2026: v1 → v2 once, whole, under the lock, with a backup; deleted once run on his data.
  "memory/ledger/convert-instructions-v2.ts:convertInstructionsToV2":
    "one-time v2 conversion under the lock",
};
/** The modules that may hold the deletion door (`deleteFromMemory`): the CLI, the connector's door and the main session. */
const DELETION_DOOR_IMPORTERS = ["host/acts/deletion-door.ts"];

const DELETION_DOOR = "memory/corrections/delete-from-memory.ts";
const MEMORY_DOC = ".claude/rules/memory.md";
const DOC_START =
  "<!-- WRITERS: generated from scripts/gates/memory-writers.test.ts; edit the table there -->";
const DOC_END = "<!-- /WRITERS -->";

interface Source {
  file: string;
  text: string;
}
interface Decl {
  exported: boolean;
  isFunction: boolean;
}
interface Module {
  decls: Map<string, Decl>;
  file: string;
  imports: Map<string, string>;
  key: string;
  top: { name: string; node: SyntaxNode }[];
}

const EXTENSION = /\.tsx?$/;
const EXTENSION_KEY = /\.tsx?:/;
const WRITE_CALLS = new Set(
  "appendJsonl writeWhole writeJson writeFileSync appendFileSync renameSync rmSync truncateSync unlinkSync writeFile appendFile rename rm unlink".split(
    " "
  )
);
const APPENDS = new Set(["appendJsonl", "appendFileSync"]);
const STORE = `${ROOT}memory/store/`;
const MEMORY_ROOT = `${STORE}memory-paths:MEMORY`;
/** The style wants: state, not memory, but written only by `record-style-wants.ts` (G2). */
const STYLE_WANTS = `${ROOT}memory/communication-styles/style-wants:STYLE_WANTS`;
const STATE = "state:";
/** The lock, and the one wrapper that runs its argument under it (`runLockedStep`). */
const LOCKS = new Set([
  `${STORE}memory-lock:locked`,
  `${STORE}memory-lock:nightLocked`,
  `${ROOT}host/commands/memory-command:runLockedStep`,
]);
const FUNCTION_INIT = new Set(
  "ArrowFunctionExpression FunctionExpression ClassExpression".split(" ")
);
const FUNCTION_DECL = new Set(["FunctionDeclaration", "ClassDeclaration"]);
const G2_SCOPE =
  /^apps\/server\/src\/(?:memory\/(?!owner-requests\/|matters\/)|personal\/)/;

const kid = (n: SyntaxNode, key: string) => n[key] as SyntaxNode | undefined;
const list = (n: SyntaxNode | undefined, key: string) =>
  (n?.[key] ?? []) as SyntaxNode[];
const short = (key: string) => key.replace(ROOT, "");
const lineOf = (n: SyntaxNode) =>
  (n.loc as { start: { line: number } }).start.line;

/** Records a top-level declaration of `mod`; its name, the first one a `const` list names. */
function declare(mod: Module, node: SyntaxNode, exported: boolean) {
  const add = (name: string | undefined, isFunction: boolean) =>
    name && mod.decls.set(name, { exported, isFunction });
  if (node.type !== "VariableDeclaration") {
    add(nameOf(node.id), FUNCTION_DECL.has(node.type));
    return nameOf(node.id);
  }
  for (const d of list(node, "declarations")) {
    add(nameOf(d.id), FUNCTION_INIT.has(kid(d, "init")?.type ?? ""));
  }
  return nameOf(list(node, "declarations")[0]?.id);
}

/** Records what an import or an `export { … }` statement binds: an import or re-export points at its module's name. */
function bind(mod: Module, s: SyntaxNode, target: string | undefined) {
  for (const sp of list(s, "specifiers")) {
    const local = nameOf(sp.local) ?? "";
    if (sp.type === "ImportSpecifier" && sp.importKind !== "type") {
      mod.imports.set(local, `${target}:${nameOf(sp.imported)}`);
    } else if (sp.type === "ExportSpecifier" && target) {
      mod.imports.set(nameOf(sp.exported) ?? local, `${target}:${local}`);
    } else if (sp.type === "ExportSpecifier") {
      const decl = mod.decls.get(local);
      if (decl) {
        decl.exported = true;
      }
    }
  }
}

function moduleOf({ file, text }: Source): Module {
  const mod: Module = {
    decls: new Map(),
    file,
    imports: new Map(),
    key: file.replace(EXTENSION, ""),
    top: [],
  };
  const program = parseCode(text, file).program as unknown as SyntaxNode;
  for (const s of list(program, "body")) {
    const source = nameOf(s.source);
    const declaration = kid(s, "declaration");
    let name: string | undefined;
    if (s.type === "ImportDeclaration" || s.type === "ExportNamedDeclaration") {
      name = declaration && declare(mod, declaration, true);
      if (s.importKind !== "type") {
        bind(mod, s, source && targetOf(file, source));
      }
    } else {
      name = declare(mod, s, false);
    }
    mod.top.push({ name: name ?? "<top>", node: s });
  }
  return mod;
}

/** The parsed production code, with the one name every binding resolves to (`<module>:<top-level name>`). */
function parseSources(sources: Source[]) {
  const mods = sources.map(moduleOf);
  const byKey = new Map(mods.map((m) => [m.key, m]));
  const canonical = (key: string | undefined, seen = 0): string | undefined => {
    if (!key || seen > 8) {
      return key;
    }
    const at = key.lastIndexOf(":");
    const mod = byKey.get(key.slice(0, at));
    const name = key.slice(at + 1);
    const next =
      mod && !mod.decls.has(name) ? mod.imports.get(name) : undefined;
    return next ? canonical(next, seen + 1) : key;
  };
  const resolve = (mod: Module, name: string | undefined) => {
    if (name === undefined) {
      return;
    }
    return canonical(
      mod.decls.has(name) ? `${mod.key}:${name}` : mod.imports.get(name)
    );
  };
  return { byKey, canonical, mods, resolve };
}
type Code = ReturnType<typeof parseSources>;
type IndexedCode = Code & {
  callers: Map<string, Ref[]>;
  writes: MemoryWrite[];
};

// Both checks examine the same immutable syntax tree. Index it once per tree.
const codeOf = (sources: Source[]): IndexedCode => {
  const code = parseSources(sources);
  return { ...code, callers: callersOf(code), writes: memoryWritesOf(code) };
};

/** Where memory paths are named: a value (`CORRECTIONS`, `join(EPISODES, …)`) or a function (`pagePath`), each to its stored file. */
interface MemoryPaths {
  fns: Map<string, string>;
  values: Map<string, string>;
}

/** The stored file a path expression names (`CORRECTIONS`, `join(EPISODES, day)`, `pagePath(ref)`), given what is named. */
function storedOf(
  { fns, values }: MemoryPaths,
  resolve: Code["resolve"],
  mod: Module,
  n: SyntaxNode | undefined
): string | undefined {
  const of = (x: SyntaxNode | undefined) =>
    storedOf({ fns, values }, resolve, mod, x);
  if (n?.type === "Identifier") {
    return (
      values.get(`${mod.key}:${n.name}`) ??
      values.get(resolve(mod, n.name as string) ?? "")
    );
  }
  if (n?.type === "ConditionalExpression") {
    const [a, b] = [of(kid(n, "consequent")), of(kid(n, "alternate"))];
    return b === undefined ? undefined : a;
  }
  if (n?.type === "TemplateLiteral") {
    const base = of(list(n, "expressions")[0]);
    return base === undefined ? undefined : `${base}/*`;
  }
  if (n?.type !== "CallExpression") {
    return;
  }
  const [first, ...rest] = list(n, "arguments");
  if (nameOf(n.callee) !== "join") {
    return fns.get(resolve(mod, nameOf(n.callee)) ?? "");
  }
  const base = of(first);
  const parts = rest.map((a) =>
    a.type === "StringLiteral" ? (a.value as string) : "*"
  );
  return base === undefined
    ? undefined
    : [base, ...parts].filter(Boolean).join("/");
}

/** Where memory paths are named: a value (`CORRECTIONS`) or a one-expression function (`pagePath`), each to its stored file. */
function memoryPathsOf({ mods, resolve }: Code) {
  const paths: MemoryPaths = {
    fns: new Map(),
    values: new Map([
      [MEMORY_ROOT, ""],
      [STYLE_WANTS, `${STATE}style-wants.jsonl`],
    ]),
  };
  const named = mods.flatMap((mod) =>
    nodesIn(mod.top.map((t) => t.node))
      .filter(
        (n) => n.type === "VariableDeclarator" || n.type === "AssignmentPattern"
      )
      .map((n) => {
        const init = kid(n, n.type === "VariableDeclarator" ? "init" : "right");
        const body =
          init?.type === "ArrowFunctionExpression"
            ? kid(init, "body")
            : undefined;
        const isFn = !!body && body.type !== "BlockStatement";
        return {
          expr: isFn ? body : init,
          key: `${mod.key}:${nameOf(n.type === "VariableDeclarator" ? n.id : n.left)}`,
          map: isFn ? paths.fns : paths.values,
          mod,
        };
      })
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const { expr, key, map, mod } of named.filter(
      (x) => !x.map.has(x.key)
    )) {
      const stored = storedOf(paths, resolve, mod, expr);
      if (stored !== undefined) {
        map.set(key, stored);
        changed = true;
      }
    }
  }
  return (mod: Module, n: SyntaxNode | undefined) =>
    storedOf(paths, resolve, mod, n);
}

const calleeOf = (call: SyntaxNode) => {
  const c = kid(call, "callee");
  return c?.type === "MemberExpression"
    ? `${nameOf(c.object) ?? ""}.${nameOf(c.property)}`
    : (nameOf(c) ?? "");
};
const writeCallOf = (call: SyntaxNode) => {
  const callee = calleeOf(call);
  const last = callee.split(".").at(-1) ?? "";
  return callee.endsWith(".write") || WRITE_CALLS.has(last) ? last : undefined;
};
const callsIn = (node: SyntaxNode) =>
  nodesIn(node).filter((n) => n.type === "CallExpression");

interface MemoryWrite {
  call: string;
  line: number;
  stored: string;
  writer: string;
}

/** Every write call whose path is a memory path, with the top-level function holding it. */
function memoryWritesOf(code: Code): MemoryWrite[] {
  const pathOf = memoryPathsOf(code);
  return code.mods.flatMap((mod) =>
    mod.top.flatMap(({ name, node }) =>
      callsIn(node).flatMap((call) => {
        const write = writeCallOf(call);
        const args = list(call, "arguments");
        const stored = write
          ? [args[0], args[1]]
              .map((a) => pathOf(mod, a))
              .find((s) => s !== undefined)
          : undefined;
        return write && stored !== undefined
          ? [
              {
                call: write,
                line: lineOf(call),
                stored,
                writer: `${short(mod.file)}:${name}`,
              },
            ]
          : [];
      })
    )
  );
}

const TYPE_KEYS = new Set(
  "typeAnnotation returnType typeParameters typeArguments superTypeParameters".split(
    " "
  )
);
const VALUE_TS = new Set(
  "TSAsExpression TSNonNullExpression TSSatisfiesExpression".split(" ")
);
/** The nodes of `node` that run: its types left out (a type naming a function is no call of it). */
function valueNodesIn(node: SyntaxNode) {
  const nodes: SyntaxNode[] = [];
  const visit = (n: unknown) => {
    if (Array.isArray(n)) {
      for (const item of n) {
        visit(item);
      }
    } else if (
      typeof n === "object" &&
      n !== null &&
      typeof (n as SyntaxNode).type === "string"
    ) {
      const v = n as SyntaxNode;
      if (v.type.startsWith("TS") && !VALUE_TS.has(v.type)) {
        return;
      }
      nodes.push(v);
      for (const [key, child] of Object.entries(v)) {
        if (
          !(TYPE_KEYS.has(key) || key === "loc" || key.endsWith("Comments"))
        ) {
          visit(child);
        }
      }
    }
  };
  visit(node);
  return nodes;
}

interface Ref {
  from: string;
  isLocked: boolean;
}

/** The identifiers in `nodes` that name a property, not a binding (`a.b`'s `b`, `{ b: 1 }`'s `b`). */
const propertyNamesIn = (nodes: SyntaxNode[]) =>
  new Set(
    nodes
      .filter(
        (n) =>
          !n.computed &&
          (n.type === "MemberExpression" ||
            n.type.endsWith("Property") ||
            n.type.endsWith("Method"))
      )
      .map((n) => kid(n, n.type === "MemberExpression" ? "property" : "key"))
  );

/** Who refers to each top-level name (a call, or a function handed on), and whether from inside a lock's callback. */
function callersOf({ mods, resolve }: Code) {
  const callers = new Map<string, Ref[]>();
  const refer = (to: string | undefined, ref: Ref) => {
    if (to && to !== ref.from) {
      const refs = callers.get(to) ?? [];
      refs.push(ref);
      callers.set(to, refs);
    }
  };
  for (const mod of mods) {
    const code = mod.top.filter(
      (t) => !(t.node.type === "ImportDeclaration" || t.node.source)
    );
    for (const { name, node } of code) {
      const nodes = valueNodesIn(node);
      const properties = propertyNamesIn(nodes);
      const underLock = new Set(
        nodes
          .filter(
            (n) =>
              n.type === "CallExpression" &&
              LOCKS.has(resolve(mod, nameOf(n.callee)) ?? "")
          )
          .flatMap((n) => valueNodesIn(n.arguments as SyntaxNode))
      );
      for (const n of nodes.filter(
        (x) => x.type === "Identifier" && !properties.has(x)
      )) {
        refer(resolve(mod, n.name as string), {
          from: `${mod.key}:${name}`,
          isLocked: underLock.has(n),
        });
      }
    }
  }
  return callers;
}

const keysOf = (named: Record<string, string>) =>
  new Set(Object.keys(named).map((k) => k.replace(EXTENSION_KEY, ":")));
const UNLOCKED = keysOf(UNLOCKED_CALLERS);
const LOCK_ROOTS = keysOf(LOCKED_TABLES);

/** Whether every way into `key` passes through a lock's callback (a cycle adds no way in). */
function isReachedLocked(
  callers: Map<string, Ref[]>,
  key: string,
  path = new Set<string>()
): boolean {
  const refs = callers.get(key) ?? [];
  return (
    refs.length > 0 &&
    refs.every(
      (r) =>
        r.isLocked ||
        UNLOCKED.has(short(r.from)) ||
        LOCK_ROOTS.has(short(r.from)) ||
        path.has(r.from) ||
        isReachedLocked(callers, r.from, new Set([...path, key]))
    )
  );
}

const keyOfWriter = (writer: string) => {
  const at = writer.lastIndexOf(":");
  return `${ROOT}${writer.slice(0, at).replace(EXTENSION, "")}:${writer.slice(at + 1)}`;
};

/** G1's problems: a write from an unnamed writer, an `always` writer reachable outside the lock, a `single-line` writer doing more than append. */
function writerProblemsOf(code: IndexedCode, rows: WriterRow[]) {
  const writes = code.writes.filter((w) => !w.stored.startsWith(STATE));
  const { callers } = code;
  const byStored = new Map(rows.map((r) => [r.stored, r]));
  const problems = writes.flatMap((w) => {
    const row = byStored.get(w.stored);
    if (!row?.writers.includes(w.writer)) {
      return [
        `${w.writer}:${w.line} writes ${w.stored} and is not its named writer`,
      ];
    }
    if (row.locked === "single-line") {
      return APPENDS.has(w.call) || w.writer in NOT_APPENDS
        ? []
        : [
            `${w.writer}:${w.line} ${w.call}s ${w.stored}, a single-line file: one synchronous append a call`,
          ];
    }
    return [];
  });
  const lockProblems = [
    ...new Set(
      writes
        .filter(
          (w) =>
            byStored.get(w.stored)?.locked === "always" &&
            byStored.get(w.stored)?.writers.includes(w.writer)
        )
        .map((w) => `${w.writer} writes ${w.stored}`)
    ),
  ]
    .filter(
      (line) => !isReachedLocked(callers, keyOfWriter(line.split(" ")[0] ?? ""))
    )
    .map((line) => `${line} and is reachable outside the lock`);
  return [...problems, ...lockProblems];
}

/** The one deletion door: a `deleted` correction is built only in it, and only the listed modules import it. */
function deletionDoorProblemsOf(code: Code, importers: string[]) {
  const door = `${ROOT}${DELETION_DOOR.replace(EXTENSION, "")}:deleteFromMemory`;
  const built = code.mods
    .filter((m) => short(m.file) !== DELETION_DOOR)
    .flatMap((m) =>
      nodesIn(m.top.map((t) => t.node))
        .filter(
          (n) =>
            n.type === "ObjectExpression" &&
            list(n, "properties").some(
              (p) =>
                nameOf(p.key) === "kind" &&
                kid(p, "value")?.type === "StringLiteral" &&
                nameOf(p.value) === "deleted"
            )
        )
        .map(
          (n) =>
            `${short(m.file)}:${lineOf(n)} builds a deleted correction outside the deletion door`
        )
    );
  const using = code.mods
    .filter((m) =>
      [...m.imports.values()].some((k) => code.canonical(k) === door)
    )
    .map((m) => short(m.file))
    .toSorted();
  return [
    ...built,
    ...(using.join(",") === importers.toSorted().join(",")
      ? []
      : [`deleteFromMemory's importers are ${using.join(", ")}`]),
  ];
}

/**
 * G2's problems. A writer export appends to a memory ledger or writes the style wants (state) in its own file, through
 * its own helpers (a stage's rewrite of its own output folder is the stage's: G1 names it); a writer module exports one, and then only writers, types and constants. A read module has no export that
 * reaches a writer, and imports none.
 */
function readWriteProblemsOf(code: IndexedCode) {
  const writes = code.writes.filter(
    (w) => APPENDS.has(w.call) || w.stored.startsWith(STATE)
  );
  const { callers } = code;
  const direct = new Set(writes.map((w) => keyOfWriter(w.writer)));
  const sameFile = (key: string) => key.slice(0, key.lastIndexOf(":"));
  const writers = new Set<string>();
  const reaching = new Set<string>();
  const spread = (seen: Set<string>, key: string, isSameFileOnly: boolean) => {
    if (!seen.has(key)) {
      seen.add(key);
      for (const r of callers.get(key) ?? []) {
        if (!isSameFileOnly || sameFile(r.from) === sameFile(key)) {
          spread(seen, r.from, isSameFileOnly);
        }
      }
    }
  };
  for (const key of direct) {
    spread(writers, key, true);
    spread(reaching, key, false);
  }
  return code.mods
    .filter((m) => G2_SCOPE.test(m.file))
    .flatMap((m) => {
      const functions = [...m.decls]
        .filter(([, d]) => d.exported && d.isFunction)
        .map(([n]) => n);
      const written = functions.filter((n) => writers.has(`${m.key}:${n}`));
      if (written.length > 0) {
        const reads = functions.filter((n) => !writers.has(`${m.key}:${n}`));
        return reads.length > 0
          ? [
              `${short(m.file)} exports writers (${written.join(", ")}) beside reads (${reads.join(", ")})`,
            ]
          : [];
      }
      if (functions.some((n) => reaching.has(`${m.key}:${n}`))) {
        return [];
      }
      const imported = [...m.imports]
        .filter(([, k]) => writers.has(code.canonical(k) ?? ""))
        .map(([n]) => n);
      return imported.length > 0
        ? [
            `${short(m.file)} is a read module importing writers (${imported.join(", ")})`,
          ]
        : [];
    });
}

const writersDocOf = (rows: WriterRow[]) =>
  [
    DOC_START,
    "| File | Its named writers | Lock |",
    "|---|---|---|",
    ...rows.map(
      (r) =>
        `| \`${r.stored}\` | ${r.writers.map((w) => `\`${w}\``).join(", ")} | ${r.locked === "always" ? "always" : "single synchronous append calls"} |`
    ),
    DOC_END,
  ].join("\n");

const productionSources = () =>
  repoFiles(".", [ROOT], [".ts", ".tsx"])
    .filter((f) => !TEST_FILE.test(f))
    .map((file) => ({ file, text: readFileSync(file, "utf8") }));

let parsed: IndexedCode | undefined;
const productionCode = (): IndexedCode => {
  parsed ??= codeOf(productionSources());
  return parsed;
};

const problemsOf = (sources: Source[]) => {
  const c = codeOf(sources);
  return [
    ...writerProblemsOf(c, WRITERS),
    ...deletionDoorProblemsOf(c, DELETION_DOOR_IMPORTERS),
  ];
};

test("every memory write comes from its named writer, under the lock or as single appends; deleted corrections only from the door", () => {
  const c = productionCode();
  expect(c.writes.length).toBeGreaterThan(40);
  expect(writerProblemsOf(c, WRITERS)).toEqual([]);
  expect(deletionDoorProblemsOf(c, DELETION_DOOR_IMPORTERS)).toEqual([]);
  // Every listed exception still names a top-level declaration: a stale one fails.
  const named = [...UNLOCKED, ...LOCK_ROOTS, ...keysOf(NOT_APPENDS)];
  expect(
    named.filter(
      (k) =>
        !c.byKey
          .get(`${ROOT}${k.slice(0, k.lastIndexOf(":"))}`)
          ?.decls.has(k.slice(k.lastIndexOf(":") + 1))
    )
  ).toEqual([]);
});

test("a memory/ or personal/ module that exports a writer exports no read, and a read module imports no writer", () => {
  expect(readWriteProblemsOf(productionCode())).toEqual([]);
});

test(".claude/rules/memory.md's writer table is WRITERS", () => {
  const doc = readFileSync(MEMORY_DOC, "utf8");
  const start = doc.indexOf(DOC_START);
  const end = doc.indexOf(DOC_END);
  expect(start !== -1 && end > start).toBe(true);
  expect(doc.slice(start, end + DOC_END.length)).toBe(writersDocOf(WRITERS));
});

// Fixtures: one made-up tree per clause, each rejected.
const PATHS = {
  file: `${ROOT}memory/store/memory-paths.ts`,
  text: [
    'import { join } from "node:path";',
    'export const MEMORY = join("/data", "memory");',
    ...["corrections", "people-inferred", "zones", "files"].map(
      (f) =>
        `export const ${f === "people-inferred" ? "INFERRED" : f.toUpperCase()} = join(MEMORY, "${f}.jsonl");`
    ),
  ].join("\n"),
};
const LOCK = {
  file: `${ROOT}memory/store/memory-lock.ts`,
  text: "export async function locked(run) { return await run(); }",
};
const fixture = (file: string, text: string) => ({
  file: `${ROOT}${file}`,
  text,
});
const CORRECT = fixture(
  "memory/corrections/record-corrections.ts",
  'import { appendJsonl } from "../../core/files";\nimport { CORRECTIONS } from "../store/memory-paths";\nexport const recordCorrections = (list) => appendJsonl(CORRECTIONS, C, list);'
);
const INFER = fixture(
  "memory/episodes/record-inferred.ts",
  'import { INFERRED } from "../store/memory-paths";\nexport const recordInferred = (rows) => appendJsonl(INFERRED, P, rows);'
);
const NOTE_ZONES = fixture(
  "memory/time/note-zones.ts",
  'import { ZONES } from "../store/memory-paths";\nexport function noteZones(runs, path = ZONES) { appendJsonl(path, Z, runs); }'
);
const NIGHT = fixture(
  "host/night/night.ts",
  'import { locked } from "../../memory/store/memory-lock";\nimport { noteZones } from "../../memory/time/note-zones";\nimport { recordInferred } from "../../memory/episodes/record-inferred";\nexport const night = () => locked(async () => { noteZones([]); recordInferred([]); });'
);
const DOOR = fixture(
  "host/acts/deletion-door.ts",
  'import { deleteFromMemory } from "../../memory/corrections/delete-from-memory";\nexport const door = () => deleteFromMemory();'
);
const GOOD = [PATHS, LOCK, CORRECT, INFER, NOTE_ZONES, NIGHT, DOOR];

/** A made-up tree's G1 problems: the good one, plus `file` holding `text`. */
const g1 = (file?: string, text = "") =>
  problemsOf(file ? [...GOOD, fixture(file, text)] : GOOD);
const IN =
  'import { CORRECTIONS, FILES, MEMORY } from "../store/memory-paths";\n';

test("G1 rejects a bypass, a second writer, an unlocked always-writer, a rewrite of a single-line file, a deleted correction outside the door and a stale doc", () => {
  expect(g1()).toEqual([]);
  // A direct append to corrections.jsonl from a page step (the old `pages.ts` bypass).
  expect(
    g1(
      "memory/pages/pages.ts",
      `${IN}export const pages = () => appendJsonl(CORRECTIONS, C, []);`
    )
  ).toEqual([
    "memory/pages/pages.ts:pages:2 writes corrections.jsonl and is not its named writer",
  ]);
  // A second writer of people-inferred.jsonl.
  expect(
    g1(
      "memory/episodes/episodes.ts",
      `${IN}export const episodes = () => appendJsonl(join(MEMORY, "people-inferred.jsonl"), P, []);`
    )
  ).toEqual([
    "memory/episodes/episodes.ts:episodes:2 writes people-inferred.jsonl and is not its named writer",
  ]);
  // zones.jsonl written from a caller outside the lock.
  expect(
    g1(
      "host/watcher/tick.ts",
      'import { noteZones } from "../../memory/time/note-zones";\nexport const tick = () => noteZones([]);'
    )
  ).toEqual([
    "memory/time/note-zones.ts:noteZones writes zones.jsonl and is reachable outside the lock",
  ]);
  // files.jsonl rewritten whole by its single-line writer, outside the lock.
  expect(
    g1(
      "memory/units/record-files.ts",
      `${IN}export const recordFiles = (rows) => writeWhole(FILES, rows.join(""));`
    )
  ).toEqual([
    "memory/units/record-files.ts:recordFiles:2 writeWholes files.jsonl, a single-line file: one synchronous append a call",
  ]);
  // A deleted correction built outside the door, and a second importer of the door.
  expect(
    g1(
      "host/acts/forget.ts",
      'import { deleteFromMemory } from "../../memory/corrections/delete-from-memory";\nexport const forget = (r) => r([{ kind: "deleted", refs: [] }]);'
    )
  ).toEqual([
    "host/acts/forget.ts:2 builds a deleted correction outside the deletion door",
    "deleteFromMemory's importers are host/acts/deletion-door.ts, host/acts/forget.ts",
  ]);
  // A WRITERS row the doc does not show.
  expect(writersDocOf(WRITERS)).not.toBe(writersDocOf(WRITERS.slice(1)));
});

test("G2 rejects a module exporting a read and a writer, a read module importing a writer, and a read that leaves a want beside a pure read", () => {
  const g2 = (...more: Source[]) =>
    readWriteProblemsOf(codeOf([...GOOD, ...more]));
  expect(g2()).toEqual([]);
  expect(
    g2(
      fixture(
        "memory/people/contacts.ts",
        `${IN}export const readContacts = () => [];\nexport const recordContact = (c) => appendJsonl(CORRECTIONS, C, [c]);`
      )
    )
  ).toEqual([
    "memory/people/contacts.ts exports writers (recordContact) beside reads (readContacts)",
  ]);
  expect(
    g2(
      fixture(
        "memory/reads/read-thing.ts",
        'import { recordCorrections } from "../corrections/record-corrections";\nexport const readThing = () => [];\nconst fix = () => recordCorrections([]);'
      )
    )
  ).toEqual([
    "memory/reads/read-thing.ts is a read module importing writers (recordCorrections)",
  ]);
  expect(
    g2(
      fixture(
        "memory/communication-styles/style-wants.ts",
        'export const STYLE_WANTS = "/state/style-wants.jsonl";'
      ),
      fixture(
        "memory/communication-styles/communication-style-read.ts",
        'import { STYLE_WANTS } from "./style-wants";\nconst styleOrWant = (ref) => appendJsonl(STYLE_WANTS, W, [ref]);\nexport const readChatStyle = (ref) => styleOrWant(ref);\nexport const canonicalChatRefOf = (ref) => ref;'
      )
    )
  ).toEqual([
    "memory/communication-styles/communication-style-read.ts exports writers (readChatStyle) beside reads (canonicalChatRefOf)",
  ]);
});

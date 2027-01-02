import { describe, expect, test as it } from "bun:test";
import { readFile } from "node:fs/promises";

import { repoFiles } from "@life/server/src/core/git";
import { z } from "zod";

import type { SyntaxNode } from "./gate-source.test";
import {
  isNode,
  nameOf,
  nodesIn,
  parseCode,
  ROOT,
  TEST_FILE,
  targetOf,
  textOf,
} from "./gate-source.test";

interface Source {
  file: string;
  text: string;
}
interface Writer {
  writers: string[];
}
const WriterSchema = z.object({ writers: z.array(z.string()) });
const registry: Writer[] = WriterSchema.array().parse(
  JSON.parse(await readFile("scripts/gates/memory-writers.json", "utf8"))
);
const TS_FILE = /\.ts$/u;
const moduleOf = (file: string): string => file.replace(TS_FILE, "");
const REGISTERED = new Set<string>(
  registry.flatMap((r: Writer): string[] =>
    r.writers.map((w: string): string =>
      moduleOf(`${ROOT}${w.split(":")[0] ?? ""}`)
    )
  )
);
const MUTATIONS = new Set(
  "appendJsonl writeWhole writeJson writeFileSync appendFileSync renameSync rmSync truncateSync unlinkSync writeFile appendFile rename rm unlink mkdirSync copyFileSync mkdtempSync openWritable openProjection openPeriodCursors refreshDirectory".split(
    " "
  )
);
const READER_FILE =
  /\/(?:(?:reads|lookups)\/[^/]+|read-[^/]+|[^/]+-reads?|[^/]+-readers|passages|changed-periods)\.ts$/u;
const MUTATING_SQL =
  /^\s*(?:insert|replace|update|delete|create|drop|alter)\s/iu;
const NAMED_READERS = new Set(["readChangedPeriods", "readChatDirectory"]);
const FUNCTION_VALUE = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
]);
const WRITE_VERB =
  /^(?:commit|write|append|record|save|publish|advance|flush|refresh|delete|remove)/u;
const memberNameOf = (value: unknown): string | undefined =>
  isNode(value) ? (nameOf(value) ?? nameOf(value.property)) : undefined;
const declarationNameOf = (node: SyntaxNode): string | undefined => {
  if (node.type === "ExportNamedDeclaration" && isNode(node.declaration)) {
    return declarationNameOf(node.declaration);
  }
  return (
    nameOf(node.id) ??
    nodesIn(node)
      .filter((n: SyntaxNode): boolean => n.type === "VariableDeclarator")
      .map((n: SyntaxNode): string | undefined => nameOf(n.id))[0]
  );
};
const isMutation = (n: SyntaxNode): boolean =>
  (n.type === "CallExpression" &&
    MUTATIONS.has(memberNameOf(n.callee) ?? "")) ||
  ((n.type === "StringLiteral" || n.type === "TemplateLiteral") &&
    MUTATING_SQL.test(textOf(n) ?? ""));

const hasWrites = (node: SyntaxNode, writers: Set<string>): boolean =>
  nodesIn(node).some(
    (n: SyntaxNode): boolean =>
      isMutation(n) || (n.type === "Identifier" && writers.has(nameOf(n) ?? ""))
  );
/** A function that writes, or is or calls one named for a write (`commit`, `write…`, `append…`). */
const isWriteFunction = (
  key: string,
  fn: SyntaxNode,
  writers: Set<string>
): boolean =>
  WRITE_VERB.test(key) ||
  hasWrites(fn, writers) ||
  nodesIn(fn).some(
    (n: SyntaxNode): boolean =>
      n.type === "CallExpression" &&
      WRITE_VERB.test(memberNameOf(n.callee) ?? "")
  );
/** An object a reader builds holding a write: a commit or a flush handed back with the data. */
const hasHandedBackWrite = (node: SyntaxNode, writers: Set<string>): boolean =>
  nodesIn(node).some(
    (n: SyntaxNode): boolean =>
      (n.type === "ObjectMethod" &&
        isWriteFunction(memberNameOf(n.key) ?? "", n, writers)) ||
      (n.type === "ObjectProperty" &&
        isNode(n.value) &&
        FUNCTION_VALUE.has(n.value.type) &&
        isWriteFunction(memberNameOf(n.key) ?? "", n.value, writers))
  );
const writerNamesOf = (nodes: SyntaxNode[]): Set<string> => {
  const declarations = new Map<string, SyntaxNode>(
    nodes
      .filter(
        (n: SyntaxNode): boolean =>
          n.type === "FunctionDeclaration" || n.type === "VariableDeclarator"
      )
      .map((n: SyntaxNode): [string, SyntaxNode] => [nameOf(n.id) ?? "", n])
  );
  const writers = new Set<string>();
  let hasChanged = true;
  while (hasChanged) {
    hasChanged = false;
    for (const [name, node] of declarations) {
      if (!writers.has(name) && hasWrites(node, writers)) {
        writers.add(name);
        hasChanged = true;
      }
    }
  }
  return writers;
};
/** The modules a file takes values from: its value imports and its re-exports. */
const valueSourcesOf = (file: string, nodes: SyntaxNode[]): string[] =>
  nodes
    .filter(
      (n: SyntaxNode): boolean =>
        (n.type === "ImportDeclaration" && n.importKind !== "type") ||
        ((n.type === "ExportNamedDeclaration" ||
          n.type === "ExportAllDeclaration") &&
          isNode(n.source) &&
          n.exportKind !== "type")
    )
    .map((n: SyntaxNode): string => targetOf(file, nameOf(n.source) ?? ""));

interface Parsed {
  file: string;
  nodes: SyntaxNode[];
}
/** The memory modules that write: a registered writer's (memory-writers.json), or one transitively taking a value from it. */
const writerModulesOf = (parsed: Parsed[]): Set<string> => {
  const writers = new Set<string>(REGISTERED);
  const edges = parsed.map(({ file, nodes }: Parsed): [string, string[]] => [
    moduleOf(file),
    valueSourcesOf(file, nodes),
  ]);
  let hasChanged = true;
  while (hasChanged) {
    hasChanged = false;
    for (const [mod, deps] of edges) {
      if (
        !writers.has(mod) &&
        deps.some((m: string): boolean => writers.has(m))
      ) {
        writers.add(mod);
        hasChanged = true;
      }
    }
  }
  return writers;
};

/**
 * Readers cannot write directly, through a local helper, or by taking a value from a writer module, nor hand back a
 * write with what they read (a commit: a write capability).
 */
const moduleProblemsOf = (
  { file, nodes }: Parsed,
  writerModules: Set<string>
): string[] => {
  const isReadModule: boolean = READER_FILE.test(file);
  const writers: Set<string> = writerNamesOf(nodes);
  const problems: string[] = nodes
    .filter((n: SyntaxNode): boolean => n.type === "ExportNamedDeclaration")
    .flatMap((n: SyntaxNode): string[] => {
      const name: string = declarationNameOf(n) ?? "";
      const isNamedReader: boolean = NAMED_READERS.has(name);
      return [
        !isReadModule &&
          isNamedReader &&
          hasWrites(n, writers) &&
          `${file}:${name} reaches a disk writer`,
        (isReadModule || isNamedReader) &&
          hasHandedBackWrite(n, writers) &&
          `${file}:${name} hands back a write`,
      ].filter((p: string | false): p is string => p !== false);
    });
  if (isReadModule && nodes.some(isMutation)) {
    problems.push(`${file} contains a disk writer`);
  }
  if (
    isReadModule &&
    valueSourcesOf(file, nodes).some((m: string): boolean =>
      writerModules.has(m)
    )
  ) {
    problems.push(`${file} imports a writer module`);
  }
  return problems;
};
const problemsOf = (sources: Source[]): string[] => {
  const parsed: Parsed[] = sources.map(({ file, text }: Source): Parsed => ({
    file,
    nodes: nodesIn(parseCode(text, file)),
  }));
  const writerModules: Set<string> = writerModulesOf(parsed);
  return parsed.flatMap((p: Parsed): string[] =>
    moduleProblemsOf(p, writerModules)
  );
};

/** Shapes the gate refuses, each in a module beside a writer module (`message-files.ts`): one problem apiece. */
const OLD_SHAPES: [string, string][] = [
  ["units/passages.ts", 'export const publish = () => openWritable("store");'],
  [
    "units/changed-periods.ts",
    "const refresh = () => openPeriodCursors(); export const readChangedPeriods = () => refresh();",
  ],
  [
    "units/changed-periods.ts",
    "const refresh = () => openPeriodCursors(); export const readChatDirectory = () => refresh();",
  ],
  [
    "reads/read-store.ts",
    'export const readStore = (db) => db.run("insert into store values (1)");',
  ],
  [
    "reads/day-records.ts",
    'import { describeFiles } from "../units/message-files"; export const writeDay = () => describeFiles;',
  ],
  [
    "units/passages.ts",
    'import { preparePassages } from "./passage-writer"; export const readPassages = () => [];',
  ],
  [
    "units/read-files.ts",
    'import { describeFiles } from "./message-files"; export const readFiles = () => describeFiles;',
  ],
  ["units/read-files.ts", 'export { describeFiles } from "./message-files";'],
  [
    "units/changed-periods.ts",
    "export const readChangedPeriods = (p) => ({ months: [], commit: (s) => p.commit(s) });",
  ],
  [
    "index/memory-reads.ts",
    'export const readIndex = () => writeFileSync("x", "y");',
  ],
  [
    "lookups/find-refs.ts",
    'import { describeFiles } from "../units/message-files"; export const findRefs = () => describeFiles;',
  ],
];
const WRITER_MODULE: Source = {
  file: `${ROOT}memory/units/message-files.ts`,
  text: 'import { recordFiles } from "./record-files"; export const describeFiles = () => recordFiles([]);',
};

describe("memory-reads-never-refresh-writes", (): void => {
  it("read modules contain no disk writes, take nothing from a writer module, and hand back no write; named directory readers never refresh", async (): Promise<void> => {
    const sources: Source[] = await Promise.all(
      repoFiles(".", [`${ROOT}memory`], [".ts"])
        .filter((file: string): boolean => !TEST_FILE.test(file))
        .map(async (file: string): Promise<Source> => ({
          file,
          text: await readFile(file, "utf8"),
        }))
    );
    expect(problemsOf(sources)).toStrictEqual([]);
    expect(
      registry
        .flatMap((r: Writer): string[] => r.writers)
        .filter(
          (w: string): boolean =>
            (w.startsWith("memory/") &&
              READER_FILE.test(w.split(":")[0] ?? "")) ||
            NAMED_READERS.has(w.split(":")[1] ?? "")
        )
    ).toStrictEqual([]);
  });
  it("rejects the old passage and directory writes, raw SQL, writer imports and re-exports, and a handed-back commit", (): void => {
    for (const [file, text] of OLD_SHAPES) {
      expect(
        problemsOf([WRITER_MODULE, { file: `${ROOT}memory/${file}`, text }])
      ).toHaveLength(1);
    }
  });
  it("rejects a transitive 2-hop reader -> helper -> writer value import, while ignoring type-only imports", (): void => {
    const helper: Source = {
      file: `${ROOT}memory/search/helper.ts`,
      text: 'import { describeFiles } from "../units/message-files"; export const helperFn = () => describeFiles;',
    };
    const reader: Source = {
      file: `${ROOT}memory/reads/read-something.ts`,
      text: 'import { helperFn } from "../search/helper"; export const readSomething = () => helperFn();',
    };
    expect(problemsOf([WRITER_MODULE, helper, reader])).toStrictEqual([
      `${ROOT}memory/reads/read-something.ts imports a writer module`,
    ]);
    const typeOnlyReader: Source = {
      file: `${ROOT}memory/reads/read-types.ts`,
      text: 'import type { helperFn } from "../search/helper"; export type T = typeof helperFn;',
    };
    expect(problemsOf([WRITER_MODULE, helper, typeOnlyReader])).toStrictEqual(
      []
    );
  });
});

const READ_OR_LOOKUP_FILE = /\/memory\/(?:reads|lookups)\/[^/]+\.ts$/u;
const RAW_FILE_READERS = new Set([
  "readFileSync",
  "readFile",
  "rowsOf",
  "readFolder",
  "readFolderSince",
  "readLogSince",
  "readAppended",
  "readAppendedList",
  "readAppendedLatest",
  "readAppendedMatching",
]);
const RAW_LINE_READERS = new Set([
  "linesOf",
  "readLines",
  "readLinesReverse",
  "readLinePage",
  "readLinesAt",
]);
const MEMORY_STORES = new Set(["UNITS", "EPISODES", "OBSERVATIONS"]);
const MEMORY_STORE_PATH =
  /(?:^|\/)(?:units|episodes|observations)(?:\/|\.jsonl\b)/u;
const DELETION_FILTERS = new Set([
  "deletionsNow",
  "isGone",
  "isDeleted",
  "withoutDeleted",
  "deletedReadOf",
  "deletedWordsOf",
  "observationStatusOf",
]);

const targetsMemoryStore = (args: unknown): boolean =>
  nodesIn(args).some(
    (n: SyntaxNode): boolean =>
      (n.type === "Identifier" && MEMORY_STORES.has(nameOf(n) ?? "")) ||
      ((n.type === "StringLiteral" || n.type === "TemplateLiteral") &&
        MEMORY_STORE_PATH.test(textOf(n) ?? ""))
  );

const usesDeletionFilter = (nodes: SyntaxNode[]): boolean =>
  nodes.some(
    (n: SyntaxNode): boolean =>
      n.type === "Identifier" && DELETION_FILTERS.has(nameOf(n) ?? "")
  );

/**
 * Direct raw JSONL reads of units/, episodes/, or observations/ under memory/reads/ and memory/lookups/ must go
 * through deletion-aware readers (never raw readFileSync/rowsOf/readFolder bypassing deletions, and any line read must
 * apply deletion filtering).
 */
const deletionBypassProblemsOf = (sources: Source[]): string[] =>
  sources
    .filter(({ file }: Source): boolean => READ_OR_LOOKUP_FILE.test(file))
    .flatMap(({ file, text }: Source): string[] => {
      const nodes: SyntaxNode[] = nodesIn(parseCode(text, file));
      const hasFilter: boolean = usesDeletionFilter(nodes);
      const problems: string[] = [];
      for (const n of nodes) {
        if (n.type !== "CallExpression") {
          continue;
        }
        const callee: string = memberNameOf(n.callee) ?? "";
        if (!targetsMemoryStore(n.arguments)) {
          continue;
        }
        if (RAW_FILE_READERS.has(callee)) {
          problems.push(
            `${file} reads raw memory JSONL via ${callee} instead of a deletion-aware reader`
          );
        } else if (RAW_LINE_READERS.has(callee) && !hasFilter) {
          problems.push(
            `${file} reads raw memory lines via ${callee} without applying deletion filtering`
          );
        }
      }
      return problems;
    });

describe("memory-reads-deletion-filtering", (): void => {
  it("memory/reads/ and memory/lookups/ never bypass deletion-aware readers with raw JSONL reads of units, episodes, or observations", async (): Promise<void> => {
    const sources: Source[] = await Promise.all(
      repoFiles(".", [`${ROOT}memory/reads`, `${ROOT}memory/lookups`], [".ts"])
        .filter((file: string): boolean => !TEST_FILE.test(file))
        .map(async (file: string): Promise<Source> => ({
          file,
          text: await readFile(file, "utf8"),
        }))
    );
    expect(sources.length).toBeGreaterThan(10);
    expect(deletionBypassProblemsOf(sources)).toStrictEqual([]);
  });

  it("rejects raw readFileSync, rowsOf, readFolder, and unfiltered line reads of units, episodes, or observations", (): void => {
    const bad: [string, string][] = [
      [
        "reads/raw-units.ts",
        'export const load = (day: string) => readFileSync(join(UNITS, day), "utf8");',
      ],
      [
        "lookups/raw-episodes.ts",
        "export const load = (day: string) => readFolder(EPISODES, Episode, day);",
      ],
      [
        "lookups/raw-rows.ts",
        "export const load = (m: string) => rowsOf(join(OBSERVATIONS, m), Observation);",
      ],
      [
        "reads/raw-obs.ts",
        'export const load = (dir: string) => readFileSync(dir + "/observations/2026-01.jsonl", "utf8");',
      ],
      [
        "reads/unfiltered-obs.ts",
        "export const load = (m: string) => readLinesReverse(join(OBSERVATIONS, m));",
      ],
    ];
    for (const [file, text] of bad) {
      expect(
        deletionBypassProblemsOf([{ file: `${ROOT}memory/${file}`, text }])
      ).toHaveLength(1);
    }
    const good: [string, string][] = [
      [
        "reads/filtered-obs.ts",
        "export const load = (m: string) => { const d = deletionsNow(); return linesOf(join(OBSERVATIONS, m)).filter((id) => !isGone(id, d)); };",
      ],
      [
        "lookups/indexed-episodes.ts",
        "// readFileSync(join(UNITS, day))\nexport const load = () => readEpisodesOverlapping();",
      ],
    ];
    for (const [file, text] of good) {
      expect(
        deletionBypassProblemsOf([{ file: `${ROOT}memory/${file}`, text }])
      ).toStrictEqual([]);
    }
  });
});

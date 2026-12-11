import { describe, expect, test as it } from "bun:test";
import { readFile } from "node:fs/promises";
import { repoFiles } from "@life/server/src/core/git";
import type { SyntaxNode } from "./gate-source.test";
import {
  isNode,
  nameOf,
  nodesIn,
  parseCode,
  ROOT,
  TEST_FILE,
  textOf,
} from "./gate-source.test";

interface Source {
  file: string;
  text: string;
}
interface Writer {
  writers: string[];
}
const registry: Writer[] = JSON.parse(
  await readFile("scripts/gates/memory-writers.json", "utf8")
);
const MUTATIONS = new Set(
  "appendJsonl writeWhole writeJson writeFileSync appendFileSync renameSync rmSync truncateSync unlinkSync writeFile appendFile rename rm unlink mkdirSync copyFileSync mkdtempSync openWritable openProjection openPeriodCursors refreshDirectory".split(
    " "
  )
);
const READER_FILE = /\/(?:read-[^/]+|passages)\.ts$/u;
const MUTATING_SQL =
  /^\s*(?:insert|replace|update|delete|create|drop|alter)\s/iu;
const NAMED_READERS = new Set(["readChangedPeriods", "readChatDirectory"]);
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
const writerNamesOf = (nodes: SyntaxNode[]): Set<string> => {
  const declarations: Map<string, SyntaxNode> = new Map(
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

/** Readers cannot write directly, through a local helper, or by importing a registered writer module. */
const moduleProblemsOf = ({ file, text }: Source): string[] => {
  const nodes: SyntaxNode[] = nodesIn(parseCode(text, file));
  const isReadModule: boolean = READER_FILE.test(file);
  const writers: Set<string> = writerNamesOf(nodes);
  const problems: string[] = nodes
    .filter((n: SyntaxNode): boolean => n.type === "ExportNamedDeclaration")
    .flatMap((n: SyntaxNode): string[] => {
      const name: string = declarationNameOf(n) ?? "";
      return !isReadModule && NAMED_READERS.has(name) && hasWrites(n, writers)
        ? [`${file}:${name} reaches a disk writer`]
        : [];
    });
  if (isReadModule && nodes.some(isMutation)) {
    problems.push(`${file} contains a disk writer`);
  }
  const imports: SyntaxNode[] = nodes.filter(
    (n: SyntaxNode): boolean =>
      n.type === "ImportDeclaration" && n.importKind !== "type"
  );
  if (
    isReadModule &&
    imports.some((n: SyntaxNode): boolean => {
      const target: string = memberNameOf(n.source)?.split("/").at(-1) ?? "";
      return registry.some((row: Writer): boolean =>
        row.writers.some((w: string): boolean => w.includes(`/${target}.ts:`))
      );
    })
  ) {
    problems.push(`${file} imports a writer module`);
  }
  return problems;
};
const problemsOf = (sources: Source[]): string[] =>
  sources.flatMap(moduleProblemsOf);

describe("memory-reads-never-refresh-writes", (): void => {
  it("passage and read modules contain no disk writes or writer imports; named directory readers never refresh", async (): Promise<void> => {
    const sources: Source[] = await Promise.all(
      repoFiles(".", [`${ROOT}memory`], [".ts"])
        .filter((file: string): boolean => !TEST_FILE.test(file))
        .map(
          async (file: string): Promise<Source> => ({
            file,
            text: await readFile(file, "utf8"),
          })
        )
    );
    expect(problemsOf(sources)).toStrictEqual([]);
    expect(
      registry
        .flatMap((r: Writer): string[] => r.writers)
        .filter(
          (w: string): boolean =>
            READER_FILE.test(w.split(":")[0] ?? "") ||
            NAMED_READERS.has(w.split(":")[1] ?? "")
        )
    ).toStrictEqual([]);
  });
  it("rejects the old passage and directory writes, raw SQL, and writer imports", (): void => {
    for (const [file, text] of [
      [
        "units/passages.ts",
        'export const publish = () => openWritable("store");',
      ],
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
        "units/passages.ts",
        'import { preparePassages } from "./passage-writer"; export const readPassages = () => [];',
      ],
    ]) {
      expect(
        problemsOf([{ file: `${ROOT}memory/${file}`, text: text ?? "" }])
      ).toHaveLength(1);
    }
  });
});

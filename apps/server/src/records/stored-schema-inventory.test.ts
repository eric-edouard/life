import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { SyntaxNode } from "../../../../scripts/gates/gate-source.test";
import {
  importsOf,
  isNode,
  nameOf,
  nodesOf,
  targetOf,
} from "../../../../scripts/gates/gate-source.test";
import { repoFiles } from "../core/git";
import { ROWS } from "../test-data/stored-record-schemas";

const SCHEMA_ARGUMENT: Record<string, number> = {
  appendJsonl: 1,
  readAppended: 1,
  readAppendedList: 1,
  readLogSince: 2,
  rowsOf: 1,
};
const SCHEMA_INITIALIZER =
  /^(?:z\b|[A-Z]\w*\.(?:extend|omit|pick|strict|optional|array|describe))/;
const RECORD_PROJECTION = /^([A-Z]\w*)\.(?:pick|omit)\(/;
const PERSISTED_CALL = /appendJsonl|readAppended|readLogSince|rowsOf/;
const TEST_FILE = /\.test\.ts$|\/test-data\//;
const ROOT = "apps/server/src/";
const OWNER_REQUESTS = `${ROOT}memory/owner-requests/submitted-request-events.ts`;

/** Exact symbols outside records/: request members are exercised through every Line discriminant; ToldLife through its real reader. */
const COVERED = [
  `${ROOT}core/replay-intent.ts#Intent`,
  `${ROOT}core/replay-wake.ts#WakePointer`,
  `${ROOT}host/design/design-basics.ts#DesignRevision`,
  `${ROOT}memory/communication-styles/style-wants.ts#StyleWant`,
  ...[
    "Withdrawn",
    "Kept",
    "SubmittedRequestEvent",
    "DoneSeen",
    "Handed",
    "PurchaseResult",
    "Answered",
    "Rated",
    "AnswerWithdrawn",
    "PartsDeleted",
    "Ran",
    "Delivered",
    "SendStarted",
    "SendFailed",
    "SendScheduled",
    "SendUnscheduled",
  ].map((name) => `${OWNER_REQUESTS}#${name}`),
  `${ROOT}memory/matters/instructions.ts#OwnerInstruction`,
  `${ROOT}memory/observer/meaning-waits.ts#MeaningHit`,
  `${ROOT}memory/units/told-life.ts#ToldLife`,
];

/** Resolve actual schema bindings from canonical JSONL readers/writers, including aliases and private schemas. */
function storedRootsOf(files: Map<string, string>) {
  const parsed = new Map<string, { nodes: SyntaxNode[]; text: string }>();
  const codeOf = (file: string) => {
    const text = files.get(file);
    if (text === undefined) {
      return undefined;
    }
    let code = parsed.get(file);
    if (!code) {
      code = { nodes: nodesOf(text, file), text };
      parsed.set(file, code);
    }
    return code;
  };
  const imported = (
    nodes: SyntaxNode[],
    local: string
  ): { source: string; symbol: string } | undefined => {
    for (const node of nodes.filter((n) => n.type === "ImportDeclaration")) {
      const specifiers = Array.isArray(node.specifiers) ? node.specifiers : [];
      for (const specifier of specifiers) {
        if (isNode(specifier) && nameOf(specifier.local) === local) {
          return {
            source: nameOf(node.source) ?? "",
            symbol: nameOf(specifier.imported) ?? "",
          };
        }
      }
    }
    return undefined;
  };
  const schemaOf = (
    file: string,
    symbol: string,
    seen = new Set<string>()
  ): string | undefined => {
    const key = `${file}#${symbol}`;
    if (seen.has(key)) {
      return undefined;
    }
    seen.add(key);
    const code = codeOf(file);
    if (!code) {
      return undefined;
    }
    const binding = imported(code.nodes, symbol);
    if (binding) {
      return schemaOf(
        `${targetOf(file, binding.source)}.ts`,
        binding.symbol,
        seen
      );
    }
    const declaration = code.nodes.find(
      (n) => n.type === "VariableDeclarator" && nameOf(n.id) === symbol
    );
    const initial = declaration?.init;
    if (isNode(initial)) {
      if (initial.type === "Identifier") {
        return schemaOf(file, nameOf(initial) ?? "", seen);
      }
      const text = code.text.slice(Number(initial.start), Number(initial.end));
      const projection = RECORD_PROJECTION.exec(text);
      if (
        projection?.[1] !== undefined &&
        projection[1] !== "" &&
        !text.includes(".extend(")
      ) {
        return schemaOf(file, projection[1], seen);
      }
    }
    if (
      isNode(initial) &&
      SCHEMA_INITIALIZER.test(
        code.text.slice(Number(initial.start), Number(initial.end))
      )
    ) {
      return key;
    }
    return undefined;
  };
  const found = new Set<string>();
  for (const [file, text] of files) {
    if (!PERSISTED_CALL.test(text)) {
      continue;
    }
    const code = codeOf(file);
    if (!code) {
      continue;
    }
    for (const call of code.nodes.filter((n) => n.type === "CallExpression")) {
      const called = nameOf(call.callee) ?? "";
      const binding = imported(code.nodes, called);
      const at = SCHEMA_ARGUMENT[binding?.symbol ?? called];
      if (at === undefined) {
        continue;
      }
      const args = Array.isArray(call.arguments) ? call.arguments : [];
      const schema = nameOf(args[at]);
      if (schema === undefined || schema === "") {
        continue;
      }
      const root = schemaOf(file, schema);
      if (root !== undefined && root !== "") {
        found.add(root);
      }
    }
  }
  return [...found].sort();
}

const outsideStoredOf = (files: Map<string, string>) =>
  storedRootsOf(files).filter((root) => !root.startsWith(`${ROOT}records/`));

const packedRecordsOf = (roots: string[]) => {
  const byFile = new Map<string, string[]>();
  for (const root of roots.filter((r) => r.startsWith(`${ROOT}records/`))) {
    const file = root.split("#")[0] ?? "";
    byFile.set(file, [...(byFile.get(file) ?? []), root]);
  }
  return [...byFile]
    .filter(([, names]) => names.length > 1)
    .map(([file]) => file);
};

const missingRecordRowsOf = (roots: string[]) =>
  roots.filter(
    (root) =>
      root.startsWith(`${ROOT}records/`) &&
      ROWS.every((row) => row.name !== root.split("#")[1])
  );

test("stored-root-coverage-3000: persisted roots need separate homes and rows, even for nested schemas", () => {
  const files = repoFiles(".", [ROOT, "scripts"], [".ts"]).filter(
    (f) => !TEST_FILE.test(f)
  );
  const roots = storedRootsOf(
    new Map(files.map((file) => [file, readFileSync(file, "utf8")]))
  );
  expect(packedRecordsOf(roots)).toEqual([]);
  // A nested schema can also be persisted independently. It then needs its own fixtures.
  expect(missingRecordRowsOf(roots)).toStrictEqual([]);
  const packed = `${ROOT}records/packed.ts`;
  const fields = `${ROOT}records/fields.ts`;
  const fixture = new Map([
    [fields, readFileSync(fields, "utf8")],
    [
      `${ROOT}memory/new-log.ts`,
      'import { FoundQuote as Quote } from "../records/fields"; appendJsonl(path, Quote, []);',
    ],
    [
      packed,
      "const One = z.object({one:z.string()}); const Two = z.object({two:z.string()}); appendJsonl(a,One,[]); appendJsonl(b,Two,[]);",
    ],
  ]);
  const added = storedRootsOf(fixture);
  expect(packedRecordsOf(added)).toEqual([packed]);
  expect(missingRecordRowsOf(added)).toStrictEqual([
    `${fields}#FoundQuote`,
    `${packed}#One`,
    `${packed}#Two`,
  ]);
});

test("every schema persisted outside records/ is covered, including imported aliases and private told-life lines", () => {
  const files = repoFiles(".", [ROOT, "scripts"], [".ts"]).filter(
    (f) => !TEST_FILE.test(f)
  );
  const sources = new Map(
    files.map((file) => [file, readFileSync(file, "utf8")])
  );
  const found = outsideStoredOf(sources);
  expect(found).toEqual([...COVERED].sort());
  for (const key of found) {
    const [, symbol] = key.split("#");
    // The private ToldLife constructor is exercised through newestToldLife in stored-variants.test.ts.
    if (symbol === "ToldLife") {
      continue;
    }
    const name = key.startsWith(OWNER_REQUESTS) ? "OwnerRequestLine" : symbol;
    expect(ROWS.some((row) => row.name === name)).toBe(true);
  }
});

test("the stored-schema inventory rejects an added uncovered private or aliased outside root", () => {
  const file = `${ROOT}memory/made-up.ts`;
  const found = outsideStoredOf(
    new Map([
      [
        file,
        'import { appendJsonl as save } from "../core/files"; const Private = z.object({ id: z.string() }); save(path, Private, []);',
      ],
      [
        `${ROOT}host/made-up.ts`,
        'import { Private as Renamed } from "../memory/made-up"; readAppended(path, Renamed, () => [], () => {});',
      ],
    ])
  );
  expect(found).toEqual([`${file}#Private`]);
  expect(found.filter((key) => !COVERED.includes(key))).toEqual([
    `${file}#Private`,
  ]);
  expect(importsOf(nodesOf('export { x } from "./made-up"'))).toEqual([
    "./made-up",
  ]);
});

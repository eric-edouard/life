import { describe, expect, it, test } from "bun:test";
import { join } from "node:path";

import { SCHEMA } from "@life/server/src/agent-service-reads/agent-service-schema";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  codeNameOf,
  importedFileOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import { z } from "zod";

function importsOf(source: string, file: string) {
  return parseCode(source, file).flatMap((node) => {
    if (
      IMPORT_NODE.test(node.type) &&
      node.source !== null &&
      node.source !== undefined
    ) {
      return [codeNameOf(node.source)];
    }
    if (node.type === "ImportExpression") {
      return [codeNameOf(node.source)];
    }
    if (node.type === "TSImportType") {
      return [codeNameOf(node.argument)];
    }
    if (
      node.type === "CallExpression" &&
      (nodeOf(node.callee)?.type === "Import" ||
        codeNameOf(node.callee) === "require") &&
      Array.isArray(node.arguments)
    ) {
      return [codeNameOf(node.arguments[0])];
    }
    return [];
  });
}

/** Strongly connected components include every edge in a cycle, not just a DFS back edge. */
function cyclesOf(edges: Map<string, string[]>) {
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const cycles: string[][] = [];
  let index = 0;
  const visit = (file: string) => {
    indices.set(file, index);
    low.set(file, index);
    index += 1;
    stack.push(file);
    active.add(file);
    for (const to of edges.get(file) ?? []) {
      const currentLow = low.get(file) ?? index;
      if (!indices.has(to)) {
        visit(to);
        low.set(file, Math.min(currentLow, low.get(to) ?? index));
      } else if (active.has(to)) {
        low.set(file, Math.min(currentLow, indices.get(to) ?? index));
      }
    }
    if (low.get(file) !== indices.get(file)) {
      return;
    }
    const component: string[] = [];
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      component.push(member);
      if (member === file) {
        break;
      }
    }
    if (component.length > 1 || edges.get(file)?.includes(file) === true) {
      const inComponent = new Set(component);
      cycles.push(
        component
          .flatMap((from) =>
            (edges.get(from) ?? [])
              .filter((to) => inComponent.has(to))
              .map((to) => `${from} -> ${to}`)
          )
          .toSorted()
      );
    }
  };
  for (const file of edges.keys()) {
    if (!indices.has(file)) {
      visit(file);
    }
  }
  return cycles.toSorted((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}

const HTTP_IMPORTERS: string[] = [];
const VOICE_CYCLES: string[][] = [];

test("case host-http-layer-order: Life uses the voice REST boundary; host/http has named importers", (): void => {
  const code = readGateCode([
    "apps/server/src",
    "apps/voice-server/src",
    "packages/voice-db/src",
  ]);
  const known = new Set(code.map(({ file }) => file));
  const http: string[] = [];
  const voiceImports: string[] = [];
  for (const { file, source } of code.filter((entry) =>
    entry.file.startsWith("apps/server/src/")
  )) {
    for (const spec of importsOf(source, file)) {
      const resolved = importedFileOf(file, spec, known);
      if (
        spec.startsWith("@voice/") ||
        resolved?.startsWith("apps/voice-server/") === true ||
        resolved?.startsWith("packages/voice-db/") === true ||
        resolved?.startsWith("apps/voice-identity/") === true
      ) {
        voiceImports.push(`${file}: ${spec}`);
      }
      const to = importedFileOf(file, spec, known);
      if (
        file.startsWith("apps/server/src/host/") &&
        to?.startsWith("apps/server/src/host/http/") === true &&
        !file.startsWith("apps/server/src/host/http/") &&
        !HTTP_ENTRY.test(file)
      ) {
        http.push(`${file} -> ${to}`);
      }
    }
  }
  expect(voiceImports).toStrictEqual([]);
  expect(http.toSorted()).toStrictEqual(HTTP_IMPORTERS);
});

function cyclesIn(dirs: string[]) {
  const code = readGateCode(dirs);
  const known = new Set(code.map(({ file }) => file));
  return cyclesOf(
    new Map(
      code.map(({ file, source }) => [
        file,
        importsOf(source, file).flatMap(
          (spec) => importedFileOf(file, spec, known) ?? []
        ),
      ])
    )
  );
}

test("architecture-zone-cycle-ratchet: no import cycles in the server's code, including type-only edges", (): void => {
  expect(cyclesIn(["apps/server/src"])).toStrictEqual([]);
});

test("architecture-zone-cycle-ratchet: voice cycles including type-only edges can only shrink", (): void => {
  expect(
    cyclesIn(["apps/voice-server/src", "packages/voice-db/src"])
  ).toStrictEqual(VOICE_CYCLES);
});

test("architecture-zone-cycle-ratchet: the voice server bundle never reaches host/, and core/paths (Life.app guard) only through its one model call", (): void => {
  const all = readGateCode([
    "apps/voice-server/src",
    "packages/voice-db/src",
    "apps/server/src",
  ]);
  const byFile = new Map(all.map((entry) => [entry.file, entry.source]));
  const known = new Set(byFile.keys());
  /** Every file the server reaches, `door` itself included but nothing past it. */
  const reachedOf = (door?: string): string[] => {
    const seen = new Set<string>();
    const queue = all
      .filter((entry) => entry.file.startsWith("apps/voice-server/src/"))
      .map((entry) => entry.file);
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) {
        continue;
      }
      seen.add(file);
      const source = byFile.get(file);
      if (source === undefined || source === "" || file === door) {
        continue;
      }
      for (const spec of importsOf(source, file)) {
        const target = importedFileOf(file, spec, known);
        if (target !== undefined && target !== "" && !seen.has(target)) {
          queue.push(target);
        }
      }
    }
    return [...seen].toSorted();
  };
  // The model call reads Life's settings and Codex installation; the voice job sets the folders they need
  // (`LIFE_CODE_DIR`, `LIFE_STATE_DIR`, `host/processes/voice.ts`).
  expect(
    reachedOf("apps/server/src/models/voice-model-call.ts").filter(
      (f) => f === "apps/server/src/core/paths.ts"
    )
  ).toStrictEqual([]);
  expect(
    reachedOf().filter((f) => f.startsWith("apps/server/src/host/"))
  ).toStrictEqual([]);
});

test("architecture-zone-cycle-ratchet: a new cycle, type import or workspace edge cannot hide", (): void => {
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
        ["c", []],
      ])
    )
  ).toStrictEqual([["a -> b", "b -> a"]]);
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", []],
      ])
    )
  ).toStrictEqual([]);
  expect(
    importsOf(
      `import type {T} from "./a"; export type { U } from './b';`,
      "a.ts"
    )
  ).toStrictEqual(["./a", "./b"]);
  expect(
    importsOf(
      `const v = import("@voice/db"); type V = import("@voice/db").Db;`,
      "a.ts"
    )
  ).toStrictEqual(["@voice/db", "@voice/db"]);
  expect(
    importedFileOf(
      "a.ts",
      "@voice/db",
      new Set(["packages/voice-db/src/index.ts"])
    )
  ).toBe("packages/voice-db/src/index.ts");
});

const IMPORT_NODE =
  /^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/u;

const HTTP_ENTRY = /\/host\/(cli|gateway)\.ts$/u;

test("voice-reader-route-contract: relative Life imports cannot bypass the voice REST boundary", (): void => {
  const known = new Set([
    "apps/voice-server/src/app.ts",
    "packages/voice-db/src/index.ts",
    "apps/voice-identity/src/index.ts",
  ]);
  for (const spec of [
    "../../../voice-server/src/app",
    "../../../../packages/voice-db/src/index",
    "../../../voice-identity/src/index",
  ]) {
    expect(
      known.has(
        importedFileOf("apps/server/src/host/voice.ts", spec, known) ?? ""
      )
    ).toBe(true);
  }
});

test("voice-zones-routes-thin: declared production voice zones form an acyclic order", async (): Promise<void> => {
  const config = z
    .object({
      boundaries: z.object({
        rules: z.array(
          z.object({ allow: z.array(z.string()), from: z.string() })
        ),
      }),
    })
    .parse(await Bun.file(".fallowrc.json").json());
  const { rules } = config.boundaries;
  const edges = new Map(
    rules
      .filter(({ from }) => from.startsWith("voice-") && from !== "voice-tests")
      .map(({ from, allow }) => [
        from,
        allow.filter((to) => to.startsWith("voice-")),
      ])
  );
  expect(cyclesOf(edges)).toStrictEqual([]);
  const reverse = new Map(
    [...edges].map(([from, allow]) => [from, [...allow]])
  );
  reverse.get("voice-naming")?.push("voice-workers");
  expect(cyclesOf(reverse).flat().join("\n")).toContain(
    "voice-workers -> voice-naming"
  );
});

// 8 Dec 2026 audit: every read of the agent service's store lives in its zone, `agent-service-reads/`, beside the schema it depends on; host,
// events and scripts call its readers. Every write is the store's (`agent-service/store/`, through `writing`); the one other is the
// restore's staged copy (`rehomeRestoredAgentServiceNotes`), never the live store. Only a store step or the schema changes a table.
const AGENT_SERVICE_TABLES = [
  ...SCHEMA.matchAll(/create table if not exists (?<table>\w+) \(/giu),
].map((m: RegExpMatchArray): string => m.groups?.table ?? "");
const AGENT_SERVICE_TABLE = `(?:${AGENT_SERVICE_TABLES.join("|")})\\b`;
const AGENT_SERVICE_SQL = new RegExp(
  `\\b(?:from|join|into|update)\\s+${AGENT_SERVICE_TABLE}`,
  "iu"
);
const STRING_LITERAL =
  /`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/gu;
const AGENT_SERVICE_WRITE_SQL = new RegExp(
  `\\b(?:insert\\s+(?:or\\s+\\w+\\s+)?into|replace\\s+into|update|delete\\s+from)\\s+${AGENT_SERVICE_TABLE}`,
  "iu"
);
const AGENT_SERVICE_DDL = new RegExp(
  `\\b(?:create\\s+table(?:\\s+if\\s+not\\s+exists)?|alter\\s+table|drop\\s+table(?:\\s+if\\s+exists)?)\\s+${AGENT_SERVICE_TABLE}|\\bcreate\\s+(?:unique\\s+)?index\\s+(?:if\\s+not\\s+exists\\s+)?\\w+\\s+on\\s+${AGENT_SERVICE_TABLE}`,
  "iu"
);
const AGENT_SERVICE_DB_WRITE = /\bdb\.(?:run|exec)\(/u;
const QUERY_ONLY = "query_only";
const QUERY_ONLY_FILE =
  "apps/server/src/agent-service/store/agent-service-writes.ts";
const AGENT_SERVICE_STORE_OR_SUPPORT =
  /^apps\/server\/src\/agent-service\/(?:store|test-support)\//u;
const AGENT_SERVICE_READ_ZONE =
  /^apps\/server\/src\/(?:agent-service|agent-service-reads)\//u;
const AGENT_SERVICE_DDL_FILES = new Set([
  "apps/server/src/agent-service-reads/agent-service-schema.ts",
  "apps/server/src/agent-service/store/store-step.ts",
]);
const RESTORE_COPY = "apps/server/src/host/backups/store-copies.ts";
const RESTORE_WRITER =
  /export function rehomeRestoredAgentServiceNotes\([\s\S]*?\n\}\n/u;
/** What the turn replay harness may do with agent service SQL, each on a copy or read-only (the owner's yes of 2 Jan 2027). */
const TURN_REPLAY_SQL = new Set([
  "scripts/evals/replay-turns.ts: read",
  "scripts/evals/replay-turns.ts: write",
  "scripts/evals/simulate-staffing.ts: read",
  "scripts/evals/turn-replay-mcp.ts: read",
  "scripts/evals/turn-replay-mcp.ts: write",
  "scripts/evals/turn-replay-session.ts: read",
]);

const literalsOf = (text: string): string[] => text.match(STRING_LITERAL) ?? [];
const hasLiteral = (text: string, sql: RegExp): boolean =>
  literalsOf(text).some((s: string): boolean => sql.test(s));

/** Whether file `f` writes the agent service store where it may not: outside `agent-service/store/`, the restore's one writer aside. */
const isStrayWrite = (f: string, text: string): boolean =>
  !AGENT_SERVICE_STORE_OR_SUPPORT.test(f) &&
  (hasLiteral(
    f === RESTORE_COPY ? text.replace(RESTORE_WRITER, "") : text,
    AGENT_SERVICE_WRITE_SQL
  ) ||
    (f.startsWith("apps/server/src/agent-service/") &&
      AGENT_SERVICE_DB_WRITE.test(text)));

/** What file `f` holds that breaks the agent service store's ownership: a write, DDL, `query_only` or a read where it may not. */
const agentServiceSqlBreaksOf = (f: string, text: string): string[] => {
  const checked = f === RESTORE_COPY ? text.replace(RESTORE_WRITER, "") : text;
  return [
    isStrayWrite(f, text) && "write",
    !AGENT_SERVICE_DDL_FILES.has(f) &&
      hasLiteral(text, AGENT_SERVICE_DDL) &&
      "ddl",
    f !== QUERY_ONLY_FILE && text.includes(QUERY_ONLY) && "query_only",
    !AGENT_SERVICE_READ_ZONE.test(f) &&
      hasLiteral(checked, AGENT_SERVICE_SQL) &&
      "read",
  ].flatMap((b: string | false): string[] =>
    b === false || TURN_REPLAY_SQL.has(`${f}: ${b}`) ? [] : [`${f}: ${b}`]
  );
};

/** Every production file of the server and the scripts, with its text. */
const codeNow = async (): Promise<[string, string][]> =>
  await Promise.all(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src", "scripts"], [".ts"])
      .filter((f: string): boolean => !f.endsWith(".test.ts"))
      .map(async (f: string): Promise<[string, string]> => [
        f,
        await Bun.file(join(LIFE_CODE_DIR, f)).text(),
      ])
  );

const FIXTURES: [string, string][] = [
  ["apps/server/src/host/x.ts", 'db.run("update agent set status = ?")'],
  [
    "apps/server/src/agent-service/x.ts",
    'db.prepare("insert into turn (id) values (?)").run(1)',
  ],
  ["scripts/x.ts", 'db.query("delete from event where 1 returning id").all()'],
  [
    "apps/server/src/agent-service/wakes/x.ts",
    'db.run("alter table agent add column x text")',
  ],
  [
    "apps/server/src/agent-service/store/turn-writes.ts",
    'db.run("create index if not exists turn_by_agent on turn (agent_id, id)")',
  ],
  ["apps/server/src/host/x.ts", 'db.run("pragma query_only = 0")'],
  ["apps/server/src/host/x.ts", 'db.query("select id from agent").all()'],
  [
    RESTORE_COPY,
    'export function other() { db.run("update assignment set said = 1"); }',
  ],
  [
    "apps/server/src/agent-service-reads/x.ts",
    'db.query("select id from agent").all()',
  ],
  [
    "apps/server/src/agent-service/store/x.ts",
    'db.run("update agent set status = ?")',
  ],
];

// The store's writers are transitions named by what happens (`claimTurn`, `closeOpenAssignment`), never a row operation.
const AGENT_SERVICE_STORE_DIR = "apps/server/src/agent-service/store/";
const ROW_EXPORT = /export (?:async )?(?:const|function) (?<name>\w+Rows?)\b/gu;
const rowWritersOf = (files: [string, string][]): string[] =>
  files.flatMap(([f, text]: [string, string]): string[] =>
    f.startsWith(AGENT_SERVICE_STORE_DIR)
      ? [...text.matchAll(ROW_EXPORT)].map((m) => `${f}: ${m.groups?.name}`)
      : []
  );

describe("the agent service store's SQL", () => {
  it("case agent-service-store-sql-ownership: agent service SQL outside its zones is refused: a write outside agent-service/store/, DDL outside a step, query_only outside agent-service-writes.ts, a read outside agent-service/ and agent-service-reads/", async () => {
    expect([
      AGENT_SERVICE_TABLES.includes("thread_entry"),
      AGENT_SERVICE_TABLES.includes("t"),
    ]).toStrictEqual([true, false]);
    expect(
      FIXTURES.flatMap(([f, text]: [string, string]): string[] =>
        agentServiceSqlBreaksOf(f, text)
      )
    ).toStrictEqual([
      "apps/server/src/host/x.ts: write",
      "apps/server/src/host/x.ts: read",
      "apps/server/src/agent-service/x.ts: write",
      "scripts/x.ts: write",
      "scripts/x.ts: read",
      "apps/server/src/agent-service/wakes/x.ts: write",
      "apps/server/src/agent-service/wakes/x.ts: ddl",
      "apps/server/src/agent-service/store/turn-writes.ts: ddl",
      "apps/server/src/host/x.ts: query_only",
      "apps/server/src/host/x.ts: read",
      `${RESTORE_COPY}: write`,
      `${RESTORE_COPY}: read`,
    ]);
    expect(
      (await codeNow()).flatMap(([f, text]: [string, string]): string[] =>
        agentServiceSqlBreaksOf(f, text)
      )
    ).toStrictEqual([]);
  });
  it("case desk-store-transitions: the store exports transitions, never a row writer", async () => {
    expect(
      rowWritersOf([
        [
          `${AGENT_SERVICE_STORE_DIR}x.ts`,
          "export function closeAssignmentRow() {}",
        ],
        [
          `${AGENT_SERVICE_STORE_DIR}x.ts`,
          "export const closeTurnRows = () => 1;",
        ],
        [
          `${AGENT_SERVICE_STORE_DIR}x.ts`,
          "export function closeOpenAssignment() {}",
        ],
        ["apps/server/src/host/x.ts", "export function readRow() {}"],
      ])
    ).toStrictEqual([
      `${AGENT_SERVICE_STORE_DIR}x.ts: closeAssignmentRow`,
      `${AGENT_SERVICE_STORE_DIR}x.ts: closeTurnRows`,
    ]);
    expect(rowWritersOf(await codeNow())).toStrictEqual([]);
  });
});

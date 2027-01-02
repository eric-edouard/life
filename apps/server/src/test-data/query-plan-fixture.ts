import "./only-in-tests";
import { Database } from "bun:sqlite";

import { z } from "zod";

export interface ExplainedQuery {
  name?: string;
  plan: string[];
  /** Executions of this statement inside the window (a `db.run` is one); a prepared statement reused in a loop counts each run. */
  runs?: number;
  sql: string;
}
const proto = Database.prototype;
const original: Record<"prepare" | "query" | "run", unknown> = {
  prepare: Reflect.get(proto, "prepare"),
  query: Reflect.get(proto, "query"),
  run: Reflect.get(proto, "run"),
};
const invokeOriginal = (
  method: "prepare" | "query" | "run",
  db: Database,
  args: unknown[]
): unknown => {
  const fn = original[method];
  if (typeof fn !== "function") {
    throw new TypeError(`Database.prototype.${method} is not a function`);
  }
  return Reflect.apply(fn, db, args);
};
const DML = /^\s*(?:select|with|insert|update|delete|replace)\b/i;
const EXECUTES = ["all", "get", "iterate", "run", "values"] as const;
/** The entry each statement's executions count toward: its latest `query`/`prepare` inside the open window. */
let entryOfStatement = new WeakMap<object, ExplainedQuery>();
const counted = new WeakSet<object>();

/** Statement method `execute`, each run counted toward `statement`'s entry (`ExplainedQuery.runs`). */
const countingOf = (
  statement: object,
  execute: unknown
): ((...args: unknown[]) => unknown) =>
  function countedRun(this: unknown, ...args: unknown[]): unknown {
    const entry = entryOfStatement.get(statement);
    if (entry) {
      entry.runs = (entry.runs ?? 0) + 1;
    }
    return typeof execute === "function"
      ? Reflect.apply(execute, this, args)
      : undefined;
  };

/** `statement`, its executions counted toward `entries`' one from now on. */
const countRuns = <S extends object>(
  statement: S,
  entries: readonly ExplainedQuery[]
): S => {
  const [entry] = entries;
  if (entry) {
    entryOfStatement.set(statement, entry);
  }
  if (!counted.has(statement)) {
    counted.add(statement);
    for (const m of EXECUTES) {
      Reflect.set(
        statement,
        m,
        countingOf(statement, Reflect.get(statement, m))
      );
    }
  }
  return statement;
};

/** Installs the recording readers on the SQLite prototype: each DML statement explained (`record`), its runs counted. */
const recordOnProto = (
  record: (db: Database, sql: string, runs: number) => ExplainedQuery[]
): void => {
  Reflect.set(
    proto,
    "query",
    function query(this: Database, sql: string, ...rest: unknown[]): unknown {
      const stmt = invokeOriginal("query", this, [sql, ...rest]);
      const entries = record(this, sql, 0);
      return typeof stmt === "object" && stmt !== null
        ? countRuns(stmt, entries)
        : stmt;
    }
  );
  Reflect.set(
    proto,
    "prepare",
    function prepare(this: Database, sql: string, ...rest: unknown[]): unknown {
      const stmt = invokeOriginal("prepare", this, [sql, ...rest]);
      const entries = record(this, sql, 0);
      return typeof stmt === "object" && stmt !== null
        ? countRuns(stmt, entries)
        : stmt;
    }
  );
  Reflect.set(
    proto,
    "run",
    function run(this: Database, sql: string, ...rest: unknown[]): unknown {
      record(this, sql, 1);
      return invokeOriginal("run", this, [sql, ...rest]);
    }
  );
};

/** Restores the SQLite prototype and stops counting: later runs leave a closed window's entries as they were. */
const restoreProto = (): void => {
  Reflect.set(proto, "prepare", original.prepare);
  Reflect.set(proto, "query", original.query);
  Reflect.set(proto, "run", original.run);
  entryOfStatement = new WeakMap();
};

const PlanRowSchema = z.object({ detail: z.string() });

/** Intercept synchronous fixture readers only; always restore the global SQLite prototype, including on a throw. */
export function explainedOf(
  run: () => Promise<unknown>,
  name?: string
): Promise<ExplainedQuery[]>;
export function explainedOf(run: () => void, name?: string): ExplainedQuery[];
export function explainedOf(
  run: () => unknown,
  name = "query"
): ExplainedQuery[] | Promise<ExplainedQuery[]> {
  const explained: ExplainedQuery[] = [];
  recordOnProto((db, sql, runs) => {
    const code = sql.replaceAll(QUOTED, "''").replace(TRAILING_SEMICOLON, "");
    if (!DML.test(sql) || code.includes(";")) {
      return [];
    }
    const statement = invokeOriginal("prepare", db, [
      `explain query plan ${sql}`,
    ]);
    if (typeof statement !== "object" || statement === null) {
      return [];
    }
    const allFn: unknown = Reflect.get(statement, "all");
    const finalizeFn: unknown = Reflect.get(statement, "finalize");
    try {
      const rawPlan: unknown =
        typeof allFn === "function" ? Reflect.apply(allFn, statement, []) : [];
      const plan = z.array(PlanRowSchema).parse(rawPlan);
      const entry = { name, plan: plan.map((r) => r.detail), runs, sql };
      explained.push(entry);
      return [entry];
    } finally {
      if (typeof finalizeFn === "function") {
        Reflect.apply(finalizeFn, statement, []);
      }
    }
  });
  try {
    const result = run();
    if (result instanceof Promise) {
      return result.then(() => explained).finally(restoreProto);
    }
    restoreProto();
    return explained;
  } catch (error) {
    restoreProto();
    throw error;
  }
}

const SQL_KEYWORDS = new Set(
  "where on join group order limit left inner cross union using set and select indexed not".split(
    " "
  )
);
/** A correlated query is per-row work even when its inner seek has an index. */
export function planProblemsOf(
  { plan, sql }: ExplainedQuery,
  tables: string[],
  options: { flagIndexScans?: boolean } = {}
) {
  const big = new Set(tables.map((t) => t.toLowerCase()));
  const aliases = [
    ...sql.matchAll(
      /\b(?:from|join|update|into)\s+["`[]?(\w+)["`\]]?(?:\s+(?:as\s+)?(\w+))?/gi
    ),
  ];
  const tableOf = new Map<string, string>();
  for (const [, table = "", alias] of aliases) {
    tableOf.set(table.toLowerCase(), table.toLowerCase());
    if (
      alias !== undefined &&
      alias !== "" &&
      !SQL_KEYWORDS.has(alias.toLowerCase())
    ) {
      tableOf.set(alias.toLowerCase(), table.toLowerCase());
    }
  }
  return plan.filter((line) => {
    if (CORRELATED.test(line)) {
      return true;
    }
    const name = SCAN.exec(line)?.[1]?.toLowerCase();
    return (
      name !== undefined &&
      big.has(tableOf.get(name) ?? name) &&
      ((options.flagIndexScans ?? false) || !INDEXED.test(line))
    );
  });
}

/** Reader-named plan exceptions, with counts: removing work requires lowering its baseline. */
export function queryProblemsOf(
  queries: ExplainedQuery[],
  tables: string[],
  options: { flagIndexScans?: boolean } = {}
) {
  const problems: Record<string, number> = {};
  for (const query of queries) {
    for (const detail of planProblemsOf(query, tables, options)) {
      const key = `${query.name ?? "query"}: ${detail}`;
      problems[key] = (problems[key] ?? 0) + 1;
    }
  }
  return problems;
}

const TRAILING_SEMICOLON = /;\s*$/;
/** A string in SQL: a semicolon inside one (`'computer;'`) ends no statement. */
const QUOTED = /'[^']*'/g;
const CORRELATED = /CORRELATED (?:SCALAR|LIST) SUBQUERY/i;
const SCAN = /^SCAN (?:TABLE )?["`[]?(\w+)/i;
const INDEXED = /USING (?:COVERING )?INDEX|VIRTUAL TABLE INDEX/i;

/** Name each parameterized reader while retaining its result (for a page's cursor, for example). A read that explains nothing throws. */
export function queryReads() {
  const queries: ExplainedQuery[] = [];
  return {
    queries,
    read<T>(name: string, run: () => T): T {
      let box: [T] | undefined;
      const explained = explainedOf(() => {
        box = [run()];
      }, name);
      if (explained.length === 0 || box === undefined) {
        throw new Error(`${name} explained no statement`);
      }
      queries.push(...explained);
      return box[0];
    },
  };
}

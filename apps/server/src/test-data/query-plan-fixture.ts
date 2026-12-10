import "./only-in-tests";
import { Database } from "bun:sqlite";
export interface ExplainedQuery {
  name?: string;
  plan: string[];
  sql: string;
}
const proto = Database.prototype;
const original = { prepare: proto.prepare, query: proto.query, run: proto.run };
const DML = /^\s*(?:select|with|insert|update|delete|replace)\b/i;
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
  const record = (db: Database, sql: string) => {
    if (!DML.test(sql) || sql.replace(TRAILING_SEMICOLON, "").includes(";")) {
      return;
    }
    const statement = original.prepare.call(db, `explain query plan ${sql}`);
    try {
      const plan = statement.all() as { detail: string }[];
      explained.push({ name, plan: plan.map((r) => r.detail), sql });
    } finally {
      statement.finalize();
    }
  };
  proto.query = function (this: Database, sql, ...rest) {
    record(this, sql);
    return original.query.call(this, sql, ...rest);
  } as typeof proto.query;
  proto.prepare = function (this: Database, sql, ...rest) {
    record(this, sql);
    return original.prepare.call(this, sql, ...rest);
  } as typeof proto.prepare;
  proto.run = function (this: Database, sql, ...rest) {
    record(this, sql);
    return original.run.call(this, sql, ...rest);
  } as typeof proto.run;
  try {
    const result = run();
    if (result instanceof Promise) {
      return result
        .then(() => explained)
        .finally(() => Object.assign(proto, original));
    }
    Object.assign(proto, original);
    return explained;
  } catch (error) {
    Object.assign(proto, original);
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
    if (alias && !SQL_KEYWORDS.has(alias.toLowerCase())) {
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
      (options.flagIndexScans || !INDEXED.test(line))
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
const CORRELATED = /CORRELATED (?:SCALAR|LIST) SUBQUERY/i;
const SCAN = /^SCAN (?:TABLE )?["`[]?(\w+)/i;
const INDEXED = /USING (?:COVERING )?INDEX|VIRTUAL TABLE INDEX/i;

/** Name each parameterized reader while retaining its result (for a page's cursor, for example). A read that explains nothing throws. */
export function queryReads() {
  const queries: ExplainedQuery[] = [];
  return {
    queries,
    read<T>(name: string, run: () => T): T {
      let result: T | undefined;
      const explained = explainedOf(() => {
        result = run();
      }, name);
      if (explained.length === 0) {
        throw new Error(`${name} explained no statement`);
      }
      queries.push(...explained);
      return result as T;
    },
  };
}

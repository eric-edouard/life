import "./only-in-tests";
import { Database } from "bun:sqlite";

// The read-budget counter (G5, `scripts/gates/memory-index-work.test.ts`): rows stepped by every SQLite statement, with
// its SQL, and records decoded (`JSON.parse`: a JSONL line or a stored `raw_json`), while `run` runs. Installed by a test
// only; the prototypes and `JSON.parse` are restored on a throw too.

export interface ReadCount {
  /** `JSON.parse` calls: every line of a file and every stored row decoded. */
  decoded: number;
  /** Each statement stepped, with the rows it gave. */
  statements: { rows: number; sql: string }[];
}

const db = Database.prototype;
const original = { parse: JSON.parse, prepare: db.prepare, query: db.query };
const STEPS = ["all", "values", "get"] as const;

/** Rows stepped from statements whose SQL reads `table` (a whole word). */
export const rowsFrom = (count: ReadCount, table: string) =>
  count.statements
    .filter((s) => new RegExp(`\\b${table}\\b`).test(s.sql))
    .reduce((n, s) => n + s.rows, 0);

export async function countReads(run: () => unknown): Promise<ReadCount> {
  const count: ReadCount = { decoded: 0, statements: [] };
  const restore = () => {
    JSON.parse = original.parse;
    Object.assign(db, { prepare: original.prepare, query: original.query });
  };
  JSON.parse = ((...a: Parameters<typeof JSON.parse>): unknown => {
    count.decoded += 1;
    const out: unknown = original.parse(...a);
    return out;
  }) as typeof JSON.parse;
  const counted = new WeakSet<object>();
  const wrap = <S extends object>(s: S, sql: string): S => {
    if (!counted.has(s)) {
      counted.add(s);
      for (const step of STEPS) {
        const own: unknown = Reflect.get(s, step);
        Reflect.set(s, step, (...a: unknown[]) => {
          const out: unknown =
            typeof own === "function" ? Reflect.apply(own, s, a) : undefined;
          const rows = Array.isArray(out)
            ? out.length
            : Number(out !== null && out !== undefined);
          count.statements.push({ rows, sql });
          return out;
        });
      }
    }
    return s;
  };
  db.prepare = function countedPrepare(this: Database, sql, ...rest) {
    return wrap(original.prepare.call(this, sql, ...rest), sql);
  } as typeof db.prepare;
  db.query = function countedQuery(this: Database, sql, ...rest) {
    return wrap(original.query.call(this, sql, ...rest), sql);
  } as typeof db.query;
  try {
    await run();
  } finally {
    restore();
  }
  return count;
}

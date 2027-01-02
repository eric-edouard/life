// The one list of the gates' exemptions (`scripts/gates/exemptions.json`, honest fixtures): each row names its gate,
// the path it exempts, why, its due date, and optionally an issue. A gate skips a path only through `isExempt`; the
// check fails a row past due, a row nothing uses, and a due later than the rebuild's end without an owner ruling
// (`approved`). Rows are not a ratchet (a move adds dated ones); their bound is the date.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";

/** The A-round rebuild's last day: a later `due` needs `approved` naming an owner ruling. */
export const REBUILD_END = "2026-12-31";
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface Exemption {
  /** An owner ruling's reference, required for a `due` past `REBUILD_END`. */
  approved?: string;
  due: string;
  gate: string;
  issue?: number;
  /** Text the exempted file must still hold (a statement, an allowance), so a fixed row fails as unused. */
  match?: string;
  path: string;
  reason: string;
}

/** Each row checked: fields, an ISO due, `approved` past `REBUILD_END`, one row per gate and path. Throws. */
export function parseDated<T extends { approved?: string; due: string }>(
  rows: readonly T[],
  src: string,
  keyOf: (row: T) => string,
  required: (keyof T)[]
): T[] {
  const seen = new Set<string>();
  return rows.map((row, i) => {
    for (const field of required) {
      if (row[field] === undefined || row[field] === "") {
        throw new Error(`${src}[${i}]: ${String(field)} is required`);
      }
    }
    if (!ISO_DAY.test(row.due)) {
      throw new Error(`${src}[${i}]: due must be YYYY-MM-DD`);
    }
    if (
      row.due > REBUILD_END &&
      (row.approved === undefined || row.approved === "")
    ) {
      throw new Error(
        `${src}[${i}]: due ${row.due} is past the rebuild's end (${REBUILD_END}); only an owner ruling (\`approved\`) keeps it`
      );
    }
    const key = keyOf(row);
    if (seen.has(key)) {
      throw new Error(`${src}[${i}]: ${key} is listed twice`);
    }
    seen.add(key);
    return row;
  });
}

export const exemptionKey = (row: Exemption) =>
  `${row.gate} ${row.path}${row.match !== undefined && row.match !== "" ? ` ${row.match}` : ""}`;

export const parseExemptions = (
  raw: string,
  src = "scripts/gates/exemptions.json"
) => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new TypeError(`${src}: expected a JSON array`);
  }
  const items: Exemption[] = parsed.map((item, i) => {
    const rec = isObject(item) ? item : {};
    const { issue } = rec;
    if (
      issue !== undefined &&
      !(typeof issue === "number" && Number.isInteger(issue) && issue > 0)
    ) {
      throw new Error(`${src}[${i}]: issue must be a positive integer`);
    }
    return {
      ...(typeof rec.approved === "string" ? { approved: rec.approved } : {}),
      due: typeof rec.due === "string" ? rec.due : "",
      gate: typeof rec.gate === "string" ? rec.gate : "",
      ...(issue !== undefined ? { issue } : {}),
      ...(typeof rec.match === "string" ? { match: rec.match } : {}),
      path: typeof rec.path === "string" ? rec.path : "",
      reason: typeof rec.reason === "string" ? rec.reason : "",
    };
  });
  return parseDated<Exemption>(items, src, exemptionKey, [
    "gate",
    "path",
    "reason",
    "due",
  ]);
};

let cached: Exemption[] | undefined;
export const readExemptions = () => {
  cached ??= parseExemptions(
    readFileSync(join(LIFE_CODE_DIR, "scripts/gates/exemptions.json"), "utf8")
  );
  return cached;
};

/** Whether `gate` may skip `file`: a row names it, or a folder holding it (a path ending in `/`). */
export const isExempt = (
  gate: string,
  file: string,
  list: Exemption[] = readExemptions()
) =>
  list.some(
    (row) =>
      row.gate === gate &&
      (file === row.path ||
        (row.path.endsWith("/") && file.startsWith(row.path)))
  );

/** The rows past their due on `today` (YYYY-MM-DD). Pure. */
export const overdueOf = <T extends { due: string }>(
  list: T[],
  today: string
) => list.filter((row) => row.due < today);

/** Each row whose `due` moved later than at the base, by `keyOf`. Pure. */
export const laterDuesOf = <T extends { due: string }>(
  base: T[],
  head: T[],
  keyOf: (row: T) => string
) => {
  const was = new Map(base.map((row) => [keyOf(row), row.due]));
  return head
    .filter((row) => {
      const before = was.get(keyOf(row));
      return before !== undefined && row.due > before;
    })
    .map(
      (row) =>
        `${keyOf(row)}: due moved later (${was.get(keyOf(row))} -> ${row.due})`
    );
};

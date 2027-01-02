import type { Database } from "bun:sqlite";

import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceEvent } from "../../records/source";
import { EXCHANGE_COUNTS } from "../store/memory-paths";
import type { PeriodDeps } from "../units/changed-periods";
import {
  directChatsBy,
  monthOf,
  personChatMonthsOf,
  readChangedPeriods,
  readChatPersons,
  readPeriodEventsForChats,
  readPersonMonthTokens,
} from "../units/changed-periods";
import { prepareChangedPeriods } from "../units/period-writer";
import { tables } from "../units/sources";
import type { ExchangeCounts } from "./exchange-counts";
import {
  ExchangeCountsFile,
  exchangeCountsOf,
  readExchangeCounts,
} from "./exchange-counts";
import { readPeopleStamp } from "./people-stamp";

// The night's exchange counts (`exchange-counts.ts`): the (person, month)s that moved counted again, the file rewritten whole.

/** The (person, month)s whose digest moved since stored (all of them without a counted file), each with its new digest. */
function monthsMovedOf(
  db: Database,
  resolve: (s: string) => string | null,
  isCounted: boolean
) {
  const tokens = readPersonMonthTokens(db, resolve);
  const stored = new Map<string, string>();
  const rows = db
    .query<{ digest: string; key: string }, []>(
      "select ref || '|' || month as key, digest from exchange_months"
    )
    .all();
  for (const r of rows) {
    stored.set(r.key, r.digest);
  }
  return [...new Set([...tokens.keys(), ...stored.keys()])].flatMap((key) => {
    const list = tokens.get(key);
    const digest = list ? Bun.hash(list.sort().join("\n")).toString(16) : "";
    const [ref = "", month = ""] = key.split("|");
    return isCounted && stored.get(key) === digest
      ? []
      : [{ digest, month, ref }];
  });
}

/** The counted rows with each moved (person, month)'s rows counted again from `direct` (read around those months). */
function recountOf(
  was: Record<string, ExchangeCounts[]>,
  moved: { month: string; ref: string }[],
  direct: Map<string, SourceEvent[]>
) {
  const people = { ...was };
  for (const [ref, list] of Map.groupBy(moved, (m) => m.ref)) {
    const months = new Set(list.map((m) => m.month));
    const inMoved = (r: ExchangeCounts) => months.has(monthOf(r.start));
    const rows = [
      ...(people[ref] ?? []).filter((r) => !inMoved(r)),
      ...exchangeCountsOf(direct.get(ref) ?? []).filter(inMoved),
    ].toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
    if (rows.length > 0) {
      people[ref] = rows;
    } else {
      Reflect.deleteProperty(people, ref);
    }
  }
  return people;
}

/**
 * Counts the exchanges of the (person, month)s that moved since the last count and rewrites the file whole, through the
 * changed-periods cursor (`memory/units/changed-periods.ts`): nothing moved (no cell, no change in who people are) reads
 * nothing and only restamps `built`; else each (person, month)'s digest is folded from the stored cells, and only the months
 * whose digest moved are read and counted again (an exchange counted in the local month it starts in), the rest of the
 * rows kept. Nothing is written when a source could not be read, or when counting throws (a message with a time no one
 * can read): it is logged, `failed` says so and the last file stands, never a count that misses a source nor a failed night.
 */
export function writeExchangeCounts(
  resolve: (s: string) => string | null,
  deps?: PeriodDeps
) {
  const prepared = prepareChangedPeriods("exchange-counts", {}, deps);
  const periods = readChangedPeriods("exchange-counts", prepared);
  try {
    if (periods.failed.length > 0) {
      throw new Error(`sources failed: ${periods.failed.join(", ")}`);
    }
    const { db } = periods;
    const counted = readExchangeCounts();
    const stamp = readPeopleStamp();
    const isQuiet =
      counted !== null &&
      !periods.cold &&
      periods.months.size === 0 &&
      periods.state === stamp;
    const moved = isQuiet ? [] : monthsMovedOf(db, resolve, counted !== null);
    let people = counted?.people ?? {};
    if (moved.length > 0) {
      const persons = readChatPersons(db, resolve);
      const read = readPeriodEventsForChats(
        personChatMonthsOf(
          persons,
          new Set(moved.map((m) => m.ref)),
          moved.map((m) => m.month)
        ),
        deps
      );
      if (read.failed.length > 0) {
        throw new Error(`sources failed: ${read.failed.join(", ")}`);
      }
      people = recountOf(people, moved, directChatsBy(read.events, persons));
    }
    // Rewritten on every counted night, a quiet one too: `built` says the counts are tonight's.
    writeJson(
      EXCHANGE_COUNTS,
      ExchangeCountsFile.parse({
        built: clock().toISOString(),
        people,
        sources: Object.keys(tables().WITH_PEOPLE),
      })
    );
    if (!isQuiet) {
      const put = db.query(
        "insert or replace into exchange_months values (?, ?, ?)"
      );
      for (const m of moved) {
        put.run(m.ref, m.month, m.digest);
      }
      prepared.commit(periods.top, stamp);
    }
    return { exchanges: Object.values(people).flat().length, failed: 0 };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.exchange-counts",
    });
    return { exchanges: 0, failed: 1 };
  }
}

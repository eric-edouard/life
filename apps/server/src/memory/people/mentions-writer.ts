import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";

import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceEvent } from "../../records/source";
import { eventKey } from "../../records/source";
import { begin } from "../runs/run";
import { mentionsPath, READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import type { PeriodDeps } from "../units/changed-periods";
import {
  monthOf,
  nextMonthOf,
  prevMonthOf,
  readChangedPeriods,
  visitPeriodEvents,
} from "../units/changed-periods";
import { prepareChangedPeriods } from "../units/period-writer";
import type { ExchangeReadWork } from "./exchange-reads";
import type { Mention } from "./mentions";
import { MentionsFile, mentionsOf, monthsKept } from "./mentions";
import { READS, readRepliesOfMonths } from "./read-replies";
import { makeReplies } from "./store-reply";

// The night's mentions (`mentions.ts`): the months that moved checked again and their files in Life's state rewritten whole.

/** Every month a cell, a reply file or a kept mentions file holds: a cold or a new prompt checks them all. */
const everyMonthOf = (db: Database) =>
  new Set([
    ...db
      .query<{ month: string }, []>("select distinct month from chat_months")
      .all()
      .map((r) => r.month),
    ...(existsSync(READ_REPLIES)
      ? readdirSync(READ_REPLIES)
          .filter((n) => n.endsWith(".jsonl"))
          .map((n) => n.slice(0, 7))
      : []),
    ...monthsKept(),
  ]);

/** Rewrites each month of `months` whole with its mentions; a month with none left goes. */
function writeMonths(months: Set<string>, mentions: Mention[]) {
  const built = clock().toISOString();
  const byMonth = Map.groupBy(
    [...Map.groupBy(mentions, (m) => localDate(m.at))],
    ([day]) => day.slice(0, 7)
  );
  for (const month of months) {
    const days = byMonth.get(month);
    if (days) {
      writeJson(
        mentionsPath(month),
        MentionsFile.parse({ built, days: Object.fromEntries(days) })
      );
    } else {
      rmSync(mentionsPath(month), { force: true });
    }
  }
}

/**
 * Keeps the mentions of the stored replies in the month files, through the changed-periods cursor
 * (`memory/units/changed-periods.ts`): nothing moved (no cell, no reply file, the same prompt) reads nothing; else only
 * the months a moved cell or reply file touches are checked again (with their neighbours, which an exchange or a
 * reply's messages may run into) and their files rewritten whole. Like the exchange counts: nothing is written when a
 * source could not be read, or when checking throws; it is logged, `failed` says so and the last files stand.
 * `mentions`: those kept in the months rewritten.
 */
export function writeMentions(deps?: PeriodDeps) {
  const prepared = prepareChangedPeriods(
    "mentions",
    { files: [READ_REPLIES] },
    deps
  );
  const periods = readChangedPeriods("mentions", prepared);
  try {
    if (periods.failed.length > 0) {
      throw new Error(`sources failed: ${periods.failed.join(", ")}`);
    }
    const stamp = READS.mentions.prompt;
    const isAll = periods.cold || periods.state !== stamp;
    const months = isAll
      ? everyMonthOf(periods.db)
      : new Set([
          ...[...periods.months].flatMap((m) => [prevMonthOf(m), m]),
          ...[...periods.files].flatMap((f) => {
            const m = f.slice(0, 7);
            return [prevMonthOf(m), m, nextMonthOf(m)];
          }),
        ]);
    let kept = 0;
    if (months.size > 0) {
      const around = [...months].flatMap((m) => [
        prevMonthOf(m),
        m,
        nextMonthOf(m),
      ]);
      const replies = readRepliesOfMonths(around, "mentions").flat();
      const named = new Set(
        replies.flatMap((l) => ("messages" in l ? l.messages : []))
      );
      const events = new Map<string, SourceEvent>();
      const failed = visitPeriodEvents(
        around,
        (month) => {
          for (const e of month) {
            const key = eventKey(e);
            if (named.has(key)) {
              events.set(key, e);
            }
          }
        },
        deps
      );
      if (failed.length > 0) {
        throw new Error(`sources failed: ${failed.join(", ")}`);
      }
      const mentions = mentionsOf(replies, events).filter((m) =>
        months.has(monthOf(m.at))
      );
      kept = mentions.length;
      writeMonths(months, mentions);
    }
    prepared.commit(periods.top, stamp);
    return { failed: 0, mentions: kept };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.mentions",
    });
    return { failed: 1, mentions: 0 };
  }
}

/** The night's exchange reads: what is due (`readExchangeReadWork`), asked and stored. A failure costs that call only. */
export async function exchangeReads(pending: NonNullable<ExchangeReadWork>) {
  const step = await begin("exchange-reads", "main", {
    prompts: [READS.mentions.prompt],
  });
  return step.end({
    calls: pending.length,
    stored: (await makeReplies(pending, step)).stored,
  });
}

export { closeness } from "./closeness-writer";
export { writeContactPeople } from "./contact-people-writer";
export { conversationSummaries } from "./conversation-summaries-writer";
export { writeExchangeCounts } from "./exchange-counts-writer";
export { writePersonPictures } from "./person-pictures";

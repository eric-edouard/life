import { z } from "zod";

import { daysBefore } from "../../core/clock";
import { filesIn } from "../../core/files";
import { withReadOnlyDb } from "../../core/sqlite";
import type { Unit } from "../../records/unit";
import { styleTargetOfChat } from "../communication-styles/style-targets";
import type { HoldsDeleted } from "../corrections/deletions";
import {
  cutOf,
  isGone,
  NO_DELETIONS,
  refKeyOf,
  shownKeyOf,
} from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { pagedNow } from "../people/closeness";
import { readPeople } from "../people/read-people";
import { chatRefOf } from "../refs/refs";
import { PERIOD_CURSORS, readChatPersonsEver } from "../units/changed-periods";
import { locate } from "../units/quote-check";
import { isDirect, isWithPeople, kindOf } from "../units/sources";
import { isSavedLineRef } from "../units/told-life";
import { unitNow } from "../units/unit-now";
import { conversationKeyOf } from "../units/units";

// Pure types, request validation, cut/match helpers and derived-reach lookups for `memory/delete-from-memory.ts`.

/** A copy of his words a deletion blanks (a thread entry, an instruction line): its id and kind, never its words. */
export interface DeletionCopy {
  id: string;
  kind: "instruction" | "quiet line" | "reminder" | "thread entry";
}

/**
 * The thread's reads, which memory cannot make (the agent service's store), given by the host's door: the entries holding what
 * goes (`holding`), and the words of one entry he still sees (`entryWords`), none when it is not there.
 */
export interface DeletionThreadReads {
  entryWords: (entry: number) => string | undefined;
  holding: (holds: HoldsDeleted) => DeletionCopy[];
  reminderWords: (id: string) => string | undefined;
  /** Whether he said aloud the ask that saved line `ref`, and its own words hold `words`: a recording holds them too. */
  saidAloud: (ref: string, words: string) => boolean;
}
export const NO_THREAD: DeletionThreadReads = {
  entryWords: () => undefined,
  holding: () => [],
  reminderWords: () => undefined,
  saidAloud: () => false,
};

/** Add-on derived reads that `units` could have been shown; required so deletions hide off add-ons' files too. */
export type ShownDerivedReader = (
  units: readonly Unit[]
) => Promise<{ id: string; units: string[] }[]>;

/** Host-layer reads memory cannot make itself (personal add-on derived files, agent service thread). */
export interface DeletionHostReads {
  addOnShownDerivedOf: ShownDerivedReader;
  /** His phone's app asks: the one caller that may remove a line he told Life. Never a field of the request, which callers fill in. */
  mayRemoveSavedLine?: boolean;
  /** Checked on the full planned refs (including cascading instruction lines) before preview or write. */
  onPlanned?: (refs: readonly string[]) => void;
  thread?: DeletionThreadReads;
}

/** What goes alone when named, its own copy and nothing it rests on: his instruction line, his reminder, his entry on the thread, his screen's words. */
export const isAloneOf = (kind: string) =>
  kind === "instruction" ||
  kind === "reminder" ||
  kind === "thread entry" ||
  kind === "screen words";

/** `HoldsDeleted` for `words` (the deleted words, found by `isIn`) and `refs` (the deleted refs, a turn however it is spelled). Pure. */
export function copyMatchOf(
  words: readonly string[],
  refs: readonly string[],
  isIn = (text: string, w: string) => locate(w, [text]) !== null
): HoldsDeleted {
  const gone = { ...NO_DELETIONS, refs: new Set(refs.map(refKeyOf)) };
  return (texts, cited) =>
    cited.some((r) => isGone(r, gone)) ||
    texts.some((t) => t !== null && t !== "" && words.some((w) => isIn(t, w)));
}

export const DeletionRequest = z
  .object({
    confirm: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .optional()
      .describe(
        "The `confirm` of the preview just read: that exact set is written; another one is previewed again"
      ),
    cuts: z
      .array(
        z
          .object({
            quote: z.string().min(1).max(600),
            ref: z.string().min(1).max(400),
          })
          .strict()
      )
      .max(50)
      .default([])
      .describe(
        "Words to blank inside one line (a `msg:…` message, a `…@…` turn or one `screen-words:<number>`), by a quote of them"
      ),
    refs: z
      .array(z.string().min(1).max(400))
      .max(200)
      .default([])
      .describe(
        "What goes whole: a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn, a file:…, a matter, a card, a matching quiet:… or mev_… from retained, an instruction (ins_…), words seen on {{owner}}'s screen (one hit screen-words:<number>, a time span screen-words:<from>/<to>, or one app's screen-words:<from>/<to>/<app's bundle id>, instants with their offset, `to` not in the future), one of {{owner}}'s reminders (rem_…: it stops too), one of {{owner}}'s asks on the Life thread (thread:<id>: with the reminder it set; that entry and its files alone; a spoken ask's recording stays in memory)"
      ),
    said: z.string().trim().min(1).max(8000),
  })
  .strict();
export type DeletionRequest = z.infer<typeof DeletionRequest>;

export function deletionProblemOf(
  ask: DeletionRequest,
  mayRemoveSavedLine = false
) {
  if (!ask.refs.length && !ask.cuts.length) {
    return "a deletion names refs or cuts";
  }
  if ([...ask.refs, ...ask.cuts.map((c) => c.ref)].some(isSavedLineRef)) {
    if (!mayRemoveSavedLine) {
      return "a line he told Life is removed in the iPhone app only";
    }
    if (ask.refs.length !== 1 || ask.cuts.length > 0) {
      return "a line he told Life is removed alone and whole";
    }
  }
  const whole = new Set(ask.refs.map(refKeyOf));
  return ask.cuts.some((c) => whole.has(refKeyOf(c.ref)))
    ? "a target cannot be both whole and partial"
    : null;
}

/**
 * `quote`'s words in a line's `text` as a cut: where they sit and the digest of what was there, or null when they are not
 * in it. The quote check is extraction's (`locate`: no accents, case, quote style or spacing counted).
 */
export function cutInLine(text: string, quote: string, ref: string) {
  const found = locate(quote, [text]);
  const from = found ? text.indexOf(found.verbatim) : -1;
  return found && from >= 0
    ? cutOf(ref, text, from, from + found.verbatim.length)
    : null;
}

/**
 * Reads each folder's `*.json` files as `person:<id>` refs and maps every matching `(unit, person)` through `keysOf`
 * into sorted `{ id, units }` rows. Shared by `SITUATIONS` here and `personal/personal-add-ons.ts` (`PERSONAS`, `HISTORIES`).
 */
export async function collectShownDerived(
  units: readonly Unit[],
  folders: readonly {
    dir: string;
    keysOf: (ref: string, unit: Unit) => readonly string[];
  }[]
) {
  const sets = await Promise.all(
    folders.map(async ({ dir, keysOf }) => ({
      keysOf,
      refs: new Set(
        (await filesIn(dir, ".json")).map(
          (f) => `person:${f.slice(0, -".json".length)}`
        )
      ),
    }))
  );
  const shown = new Map<string, string[]>();
  const add = (key: string, unit: string) =>
    shown.set(key, [...new Set([...(shown.get(key) ?? []), unit])]);
  for (const u of units) {
    for (const ref of u.people) {
      for (const { keysOf, refs } of sets) {
        if (refs.has(ref)) {
          for (const key of keysOf(ref, u)) {
            add(key, u.id);
          }
        }
      }
    }
  }
  return [...shown]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, held]) => ({ id, units: held }));
}

/**
 * `units` with everyone whose stored text their words could be in: who each names, as they are now (`unitNow`: a stored
 * unit names its people as its source does), and who its 1:1 chat or thread is or was with, which a day only he wrote
 * doesn't say. A chat the makers have not read yet could be anyone's with a page: hiding one too many costs its calls, one too
 * few shows words he deleted. A `saved` line's day is told instead by the people of the facts that go with it: it is no
 * one's chat, and a page's text rests on facts its situation does not list.
 */
export async function readUnitsWithWhom(
  units: readonly Unit[],
  saved?: { people: readonly string[]; unit?: string }
) {
  if (units.length === 0) {
    return [];
  }
  const people = await readPeople();
  const withWhom = withReadOnlyDb(
    PERIOD_CURSORS,
    (db) => readChatPersonsEver(db, people.resolve),
    new Map<string, string[]>()
  );
  const paged = await pagedNow(people);
  const stylePeople = () =>
    Promise.resolve({ paged: new Set(paged), resolve: people.resolve });
  return await Promise.all(
    units.map(async (u) => {
      const now = unitNow(u, people.refOf);
      if (u.id === saved?.unit) {
        return {
          ...now,
          people: [
            ...new Set([
              ...now.people,
              ...saved.people.map((p) => people.refOf(p)),
            ]),
          ],
        };
      }
      if (!isWithPeople(kindOf(u.source))) {
        return now;
      }
      // A chat the makers know with no one they know (a group, a shop) is in no one's text.
      const who = withWhom.get(conversationKeyOf(u));
      const styleTarget =
        kindOf(u.source) === "chat"
          ? await styleTargetOfChat(chatRefOf(u.source, u.key), stylePeople)
          : undefined;
      const styled =
        styleTarget !== undefined && styleTarget.startsWith("person:")
          ? [styleTarget]
          : [];
      const isUnsaid =
        !who &&
        isDirect(u.source, u.key, 0) &&
        !u.people.some((p) => p !== OWNER);
      return {
        ...now,
        people: [
          ...new Set([
            ...now.people,
            ...(who ?? []),
            ...styled,
            ...(isUnsaid ? paged : []),
          ]),
        ],
      };
    })
  );
}

/** How many later days' records are shown a day's own (`dayRecords`, `earlier`), so may repeat its words; one shown only those is not followed. */
const RECORDS_AFTER = 3;

/** The records of `days`, and of the days after each that were shown it. */
export const dayRecordKeysOf = (days: readonly string[]) =>
  days.flatMap((day) =>
    Array.from({ length: RECORDS_AFTER + 1 }, (_, n) =>
      shownKeyOf.dayRecord(daysBefore(day, -n))
    )
  );

export interface RebuildOutcome {
  publishError?: string;
  published: string[];
  reindexError?: string;
  reindexed: boolean;
}

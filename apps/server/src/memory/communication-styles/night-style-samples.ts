import type { SourceEvent } from "../../records/source";
import { OWNER } from "../identity/read-truth";
import type { ChangedPeriods, PeriodDeps } from "../units/changed-periods";
import {
  directChatsBy,
  monthOf,
  readChatMonths,
  readChatPersons,
  readPeriodEvents,
} from "../units/changed-periods";
import type { StyleSample } from "./style-samples";
import {
  newestSampleOf,
  SAMPLE,
  sampleMessagesOf,
  styleSampleOf,
} from "./style-samples";

// Each paged person's style sample as the night reads it, through the changed-periods cursor
// (`memory/units/changed-periods.ts`): kept in `period-cursors.sqlite` (`style_targets`), so a night reads again only
// the people whose chats moved. A moved person's sample is the stored one with the moved months read again; when that
// cannot tell the newest `SAMPLE` (a message of the sample deleted, fewer left than the sample holds), or the person is
// new, or a sent draft of theirs changed, every month of their chats is read again.

/** A draft key's chat (`source|chat|text`), by `chatGroups`' key. */
const chatOfDraftKey = (key: string) => key.split("|").slice(0, 2).join("|");

/**
 * The stored sample with the moved `months` read again (`fresh`, that person's events of those months): null when the
 * kept messages and the fresh ones cannot tell the newest `SAMPLE` of a kind (older messages not kept may belong in it).
 */
export function mergedSampleOf(
  kept: StyleSample,
  fresh: SourceEvent[],
  months: ReadonlySet<string>,
  sent: ReadonlySet<string>
) {
  const merged = newestSampleOf([
    ...[...kept.chat, ...kept.mail].filter((m) => !months.has(monthOf(m.at))),
    ...sampleMessagesOf(fresh, sent),
  ]);
  for (const kind of ["chat", "mail"] as const) {
    const floor = kept[kind][0]?.at;
    const isFull = kept[kind].length === SAMPLE[kind];
    if (
      isFull &&
      floor &&
      !(
        merged[kind].length === SAMPLE[kind] &&
        (merged[kind][0]?.at ?? "") >= floor
      )
    ) {
      return null;
    }
  }
  return merged;
}

/**
 * Every paged person's sample now (the owner has none: a style is with someone), from the stored samples and the
 * months that moved; stores what changed and drops the people no longer paged. `failed`: a source that could not be
 * read (nothing is stored then). The caller commits `periods` with `sentKeysOf(sent)` once it is done.
 */
export function readNightStyleSamples(
  periods: ChangedPeriods,
  o: {
    paged: ReadonlySet<string>;
    resolve: (s: string) => string | null;
    sent: ReadonlySet<string>;
  },
  deps?: PeriodDeps
) {
  const { db } = periods;
  const persons = readChatPersons(db, o.resolve);
  const chatsOf = Map.groupBy(persons.keys(), (k) => persons.get(k) ?? "");
  const stored = new Map(
    db
      .query<{ ref: string; sample_json: string }, []>(
        "select ref, sample_json from style_targets"
      )
      .all()
      .map((r) => [r.ref, JSON.parse(r.sample_json) as StyleSample])
  );
  const was = periods.state as string[] | undefined;
  const wasSet = was === undefined ? undefined : new Set(was);
  const draftChats = new Set(
    (wasSet === undefined
      ? []
      : [...new Set([...wasSet, ...o.sent])].filter(
          (k) => !(wasSet.has(k) && o.sent.has(k))
        )
    ).map(chatOfDraftKey)
  );
  const targets = [...o.paged].filter((ref) => ref !== OWNER);
  const touches = (ref: string, chats: ReadonlySet<string>) =>
    (chatsOf.get(ref) ?? []).some((c) => chats.has(c));
  const whole = new Set(
    targets.filter(
      (ref) =>
        periods.cold ||
        was === undefined ||
        !stored.has(ref) ||
        touches(ref, draftChats)
    )
  );
  const merging = targets.filter(
    (ref) => !whole.has(ref) && touches(ref, periods.chats)
  );
  const chatMonths = readChatMonths(db);
  const monthsOf = (refs: Iterable<string>) =>
    new Set(
      [...refs].flatMap((ref) =>
        (chatsOf.get(ref) ?? []).flatMap((c) => chatMonths.get(c) ?? [])
      )
    );
  const samples = new Map<string, StyleSample>();
  const failed: string[] = [];
  const readFor = (months: Set<string>) => {
    const read = readPeriodEvents(months, deps);
    failed.push(...read.failed);
    return directChatsBy(read.events, persons);
  };
  const readMonths = new Set([
    ...(merging.length > 0 ? periods.months : []),
    ...monthsOf(whole),
  ]);
  const first = readFor(readMonths);
  const upgraded: string[] = [];
  for (const ref of merging) {
    const fresh = (first.get(ref) ?? []).filter((e) =>
      periods.months.has(monthOf(e.at))
    );
    const kept = stored.get(ref) as StyleSample;
    const merged = mergedSampleOf(kept, fresh, periods.months, o.sent);
    if (merged) {
      samples.set(ref, merged);
    } else {
      upgraded.push(ref);
    }
  }
  const again = readFor(
    new Set([...monthsOf(upgraded)].filter((m) => !readMonths.has(m)))
  );
  for (const ref of whole) {
    samples.set(ref, styleSampleOf(first.get(ref) ?? [], o.sent));
  }
  for (const ref of upgraded) {
    const events = [...(first.get(ref) ?? []), ...(again.get(ref) ?? [])];
    samples.set(ref, styleSampleOf(dedupe(events), o.sent));
  }
  if (failed.length > 0) {
    return { failed, samples: stored };
  }
  db.transaction(() => {
    const keep = new Set(targets);
    for (const ref of stored.keys()) {
      if (!keep.has(ref)) {
        db.run("delete from style_targets where ref = ?", [ref]);
        stored.delete(ref);
      }
    }
    for (const [ref, sample] of samples) {
      db.run("insert or replace into style_targets values (?, ?)", [
        ref,
        JSON.stringify(sample),
      ]);
      stored.set(ref, sample);
    }
  }).immediate();
  return { failed, samples: stored };
}

/** One event once, by its source, chat and id: two reads around neighbouring months can both hold it. */
const dedupe = (events: SourceEvent[]) => [
  ...new Map(events.map((e) => [`${e.source}|${e.chat}|${e.id}`, e])).values(),
];

/** The sent drafts' keys as the cursor keeps them (`ChangedPeriods.state`), sorted. */
export const sentKeysOf = (sent: ReadonlySet<string>) => [...sent].sort();

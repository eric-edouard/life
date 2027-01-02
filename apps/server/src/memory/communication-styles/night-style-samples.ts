import type { Database } from "bun:sqlite";

import { z } from "zod";

import { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import { OWNER } from "../identity/read-truth";
import type { ChangedPeriods, PeriodDeps } from "../units/changed-periods";
import {
  directChatsBy,
  monthOf,
  personChatMonthsOf,
  readChatMonths,
  readChatPersons,
  readPeriodEventsForChats,
} from "../units/changed-periods";
import { kindOf } from "../units/sources";
import { clip } from "../units/units";
import type { StyleSample } from "./style-samples";
import {
  canonicalChatResolver,
  draftKeyOf,
  MESSAGE_CHARS,
  newestSampleOf,
  SAMPLE,
  sampleMessagesOf,
} from "./style-samples";

// Each paged person's style sample as the night reads it, through the changed-periods cursor
// (`memory/units/changed-periods.ts`): kept in `period-cursors.sqlite` (`style_targets`), so a night reads again only
// the people whose chats moved. A moved person's sample is the stored one with the moved months read again; when that
// cannot tell the newest `SAMPLE` (a message of the sample deleted, fewer left than the sample holds), or the person is
// new, or a sent draft of theirs changed, their chats are read again
// from the newest month back, until the sample is full.

const StyleSampleMessageSchema = z.object({
  at: z.string(),
  fromMe: z.boolean(),
  source: SourceName,
  text: z.string(),
  unit: z.string(),
});
const StyleSampleSchema = z.object({
  chat: z.array(StyleSampleMessageSchema),
  mail: z.array(StyleSampleMessageSchema),
});

/** A draft key's chat (`source|chat|text`), by `chatGroups`' key. */
const chatOfDraftKey = (key: string) => key.split("|").slice(0, 2).join("|");

/** Canonical `source|chat` key for matching raw `@lid` and phone JIDs across cursor state and stored chats. */
const canonicalChatPairOf = (
  pair: string,
  canonicalChatOf: (source: string, chat: string) => string
) => {
  const sep = pair.indexOf("|");
  if (sep <= 0) {
    return pair;
  }
  const source = pair.slice(0, sep);
  const chat = pair.slice(sep + 1);
  return `${source}|${canonicalChatOf(source, chat)}`;
};

/** Sent draft keys clipped the same way cached `StyleSampleMessage`s are (`MESSAGE_CHARS`), indexed by raw and canonical chat. */
const clippedSentKeysOf = (
  sent: ReadonlySet<string>,
  canonicalChatOf: (source: string, chat: string) => string
) => {
  const out = new Set<string>();
  for (const key of sent) {
    const p1 = key.indexOf("|");
    const p2 = p1 !== -1 ? key.indexOf("|", p1 + 1) : -1;
    if (p1 <= 0 || p2 <= p1) {
      continue;
    }
    const source = key.slice(0, p1);
    const chat = key.slice(p1 + 1, p2);
    const text = key.slice(p2 + 1);
    const clipped = clip(
      text,
      MESSAGE_CHARS[kindOf(source) === "mail" ? "mail" : "chat"]
    );
    out.add(draftKeyOf(source, chat, clipped));
    const canonical = canonicalChatOf(source, chat);
    if (canonical !== chat) {
      out.add(draftKeyOf(source, canonical, clipped));
    }
  }
  return out;
};

/** Whether a cached `stored` sample for `ref` still holds any `fromMe` message now excluded by `clippedSent`. */
const hasContaminatedDraft = (
  sample: StyleSample | undefined,
  chats: readonly string[],
  clippedSent: ReadonlySet<string>,
  canonicalChatOf: (source: string, chat: string) => string
) => {
  if (!sample || clippedSent.size === 0 || chats.length === 0) {
    return false;
  }
  const chatPairs = chats.map((c) => {
    const sep = c.indexOf("|");
    const source = c.slice(0, sep);
    const chat = c.slice(sep + 1);
    return { canon: canonicalChatOf(source, chat), chat, source };
  });
  return [...sample.chat, ...sample.mail].some(
    (m) =>
      m.fromMe &&
      chatPairs.some(
        (c) =>
          c.source === m.source &&
          (clippedSent.has(draftKeyOf(m.source, c.chat, m.text)) ||
            clippedSent.has(draftKeyOf(m.source, c.canon, m.text)))
      )
  );
};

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
      typeof floor === "string" &&
      floor !== "" &&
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

/** What tells a person's sample: who each chat is 1:1 with, and the drafts left out. */
interface SampleRules {
  canonicalChatOf: (source: string, chat: string) => string;
  /** Each 1:1 chat's person (`readChatPersons`). */
  persons: Map<string, string>;
  sent: ReadonlySet<string>;
}

/**
 * The samples of `refs` from their own chats (`db`, the chat directory), read a month at a time from the newest and only
 * until each holds its newest `SAMPLE`: a whole history is never held.
 */
export function readNewestStyleSamples(
  db: Database,
  refs: Iterable<string>,
  { canonicalChatOf, persons, sent }: SampleRules,
  deps?: PeriodDeps
) {
  const samples = new Map(
    [...refs].map((ref): [string, StyleSample] => [ref, { chat: [], mail: [] }])
  );
  const chats = [...readChatMonths(db)].flatMap(([chat, months]) => {
    const ref = persons.get(chat);
    return ref !== undefined && samples.has(ref)
      ? [{ chat, kind: sampleKindOf(chat), months: new Set(months), ref }]
      : [];
  });
  const months = [...new Set(chats.flatMap((c) => [...c.months]))]
    .sort()
    .toReversed();
  for (const month of months) {
    const wanted = chats.filter(
      (c) =>
        c.months.has(month) &&
        (samples.get(c.ref)?.[c.kind].length ?? 0) < SAMPLE[c.kind]
    );
    const read = readPeriodEventsForChats(
      new Map(wanted.map((c) => [c.chat, [month]])),
      deps
    );
    if (read.failed.length > 0) {
      return { failed: read.failed, samples };
    }
    const events = read.events.filter((e) => monthOf(e.at) === month);
    for (const [ref, theirs] of directChatsBy(events, persons)) {
      const held = samples.get(ref);
      samples.set(
        ref,
        newestSampleOf([
          ...sampleMessagesOf(theirs, sent, canonicalChatOf),
          ...(held?.chat ?? []),
          ...(held?.mail ?? []),
        ])
      );
    }
  }
  return { failed: [], samples };
}

/** Which part of a sample a chat (`source|chat`) fills. */
const sampleKindOf = (chat: string): "chat" | "mail" =>
  kindOf(chat.slice(0, chat.indexOf("|"))) === "mail" ? "mail" : "chat";

/**
 * Every paged person's sample now (the owner has none: a style is with someone), from the stored samples and the
 * months that moved; stores what changed and drops the people no longer paged. `failed`: a source that could not be
 * read (nothing is stored then). The caller commits `periods` with `sentKeysOf(sent)` once it is done.
 */
export function readNightStyleSamples(
  periods: ChangedPeriods,
  o: {
    canonicalChatOf?: (source: string, chat: string) => string;
    paged: ReadonlySet<string>;
    resolve: (s: string) => string | null;
    sent: ReadonlySet<string>;
  },
  deps?: PeriodDeps
) {
  const { db } = periods;
  const canonicalChatOf = o.canonicalChatOf ?? canonicalChatResolver();
  const persons = readChatPersons(db, o.resolve);
  const chatsOf = Map.groupBy(persons.keys(), (k) => persons.get(k) ?? "");
  const stored = new Map(
    db
      .query<{ ref: string; sample_json: string }, []>(
        "select ref, sample_json from style_targets"
      )
      .all()
      .map((r): [string, StyleSample] => [
        r.ref,
        StyleSampleSchema.parse(JSON.parse(r.sample_json)),
      ])
  );
  const was = z.array(z.string()).safeParse(periods.state).data;
  const wasSet = was === undefined ? undefined : new Set(was);
  const changedSent =
    wasSet === undefined
      ? []
      : [...new Set([...wasSet, ...o.sent])].filter(
          (k) => !(wasSet.has(k) && o.sent.has(k))
        );
  const mailDraftsChanged = changedSent.some(
    (k) => k.startsWith("id:") || k.startsWith("mail|")
  );
  const draftChats = new Set(
    changedSent.flatMap((k) => {
      const raw = chatOfDraftKey(k);
      const canon = canonicalChatPairOf(raw, canonicalChatOf);
      return canon === raw ? [raw] : [raw, canon];
    })
  );
  const targets = [...o.paged].filter((ref) => ref !== OWNER);
  const clippedSent = clippedSentKeysOf(o.sent, canonicalChatOf);
  const touches = (ref: string, chats: ReadonlySet<string>) =>
    (chatsOf.get(ref) ?? []).some(
      (c) => chats.has(c) || chats.has(canonicalChatPairOf(c, canonicalChatOf))
    );
  const whole = new Set(
    targets.filter(
      (ref) =>
        periods.cold ||
        was === undefined ||
        !stored.has(ref) ||
        touches(ref, draftChats) ||
        (mailDraftsChanged && (stored.get(ref)?.mail.length ?? 0) > 0) ||
        hasContaminatedDraft(
          stored.get(ref),
          chatsOf.get(ref) ?? [],
          clippedSent,
          canonicalChatOf
        )
    )
  );
  const merging = targets.filter(
    (ref) => !whole.has(ref) && touches(ref, periods.chats)
  );
  const samples = new Map<string, StyleSample>();
  const moved = readPeriodEventsForChats(
    personChatMonthsOf(persons, new Set(merging), [...periods.months]),
    deps
  );
  const fresh = directChatsBy(moved.events, persons);
  for (const ref of merging) {
    const prev = stored.get(ref);
    if (prev === undefined) {
      continue;
    }
    const merged = mergedSampleOf(
      prev,
      (fresh.get(ref) ?? []).filter((e) => periods.months.has(monthOf(e.at))),
      periods.months,
      o.sent
    );
    if (merged) {
      samples.set(ref, merged);
    } else {
      whole.add(ref);
    }
  }
  const newest = readNewestStyleSamples(
    db,
    whole,
    { canonicalChatOf, persons, sent: o.sent },
    deps
  );
  for (const [ref, sample] of newest.samples) {
    samples.set(ref, sample);
  }
  const failed = [...moved.failed, ...newest.failed];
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

/** The sent drafts' keys as the cursor keeps them (`ChangedPeriods.state`), sorted. */
export const sentKeysOf = (sent: ReadonlySet<string>) => [...sent].sort();

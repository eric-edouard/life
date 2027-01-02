import { z } from "zod";

import { digest } from "../../core/hash";
import { Episode, LocalTime } from "../../records/episode";
import type { MadeBy } from "../../records/fields";
import type { Unit } from "../../records/unit";
import {
  KEEP_AT,
  MemoryType,
  RecordingKind,
  SEARCHABLE_AT,
} from "../../records/unit";
import type { Verdict } from "../../records/verdict";
import { isActivity } from "../../sources/shared/contract";
import { OWNER } from "../identity/read-truth";
import { checkedEntries } from "../runs/run";
import { subjectOf } from "../units/quote-check";
import { kindOf } from "../units/sources";
import { areaOf, normalizeTopics } from "../units/tags";
import type { Resolve } from "../units/units";
import { UNKNOWN } from "../units/units";

// A day's reply from the episodes prompt (`episodes.ts`), read: its verdicts, its episodes with their ids, what it says
// is gone and who the unknown people are. Pure.

const Reply = z.object({
  // Required (#2581): a reply with no episodes fails the attempt, never empties the day.
  episodes: z.array(z.unknown()),
  gone: z.array(z.unknown()).default([]),
  verdicts: z.array(z.unknown()).default([]),
  who: z.array(z.unknown()).default([]),
});
// nothing-is-zero: a verdict the model said is nothing weighs 0, whatever weight it gave (a made-up type keeps its weight).
const Judged = z.preprocess(
  (v) =>
    v !== null &&
    v !== undefined &&
    typeof v === "object" &&
    "type" in v &&
    v.type === "nothing"
      ? { ...v, importance: 0 }
      : v,
  z.object({
    area: z.string().nullable().default(null),
    id: z.string(),
    importance: z.int().min(0).max(3),
    // Chats and mail have no kind; the model sometimes says so with null.
    kind: RecordingKind.nullish().transform((k) => k ?? undefined),
    reason: z.string().min(1).max(300),
    topics: z.array(z.string()).nullish(),
    // A label only (importance decides what is read): a type the model made up, like a recording kind, reads as nothing.
    type: MemoryType.catch("nothing"),
    when: z.iso.date().nullable().default(null),
  })
);
const Said = Episode.pick({
  importance: true,
  people: true,
  title: true,
  what: true,
}).extend({
  copies: z.array(z.string()).default([]),
  end: z.string().nullable().default(null),
  id: z.string(),
  place: z.string().nullable().default(null),
  start: z.string().nullable().default(null),
  units: z.array(z.string()),
  within: z.string().nullable().default(null),
});
const at = (s: string | null) => (LocalTime.safeParse(s).success ? s : null);

/** An episode's id, minted from what it is: its day, its start and units (its title too when two episodes share those). */
export const episodeId = (key: string[]) =>
  `ep_${digest("sha1", key.join("|"), 12)}`;

/**
 * Code's last word on a verdict's importance: activity 1 at most (never extracted); a unit he marked (he asked Life to
 * keep it, which says nothing of its weight) and an agent's report (for what it may close) at least KEEP_AT: always read.
 */
export function importanceOf(u: Unit, importance: number) {
  const kind = kindOf(u.source);
  if (isActivity(kind)) {
    return Math.min(importance, SEARCHABLE_AT);
  }
  return u.marked || kind === "agent"
    ? Math.max(importance, KEEP_AT)
    : importance;
}

/** The verdicts of a day's reply for units of that day, once each, their importance `importanceOf`. */
function verdictsOf(
  list: unknown[],
  ctx: { areas: Map<string, string>; madeBy: MadeBy; units: Map<string, Unit> }
) {
  const { entries } = checkedEntries(
    list,
    Judged,
    (e) => e.id,
    (id) => ctx.units.has(id)
  );
  return new Map(
    entries.flatMap(
      ({ area, id, importance, topics, ...rest }): [string, Verdict][] => {
        const u = ctx.units.get(id);
        if (u === undefined) {
          return [];
        }
        return [
          [
            id,
            {
              ...rest,
              area: areaOf(area, ctx.areas),
              hash: u.hash,
              importance: importanceOf(u, importance),
              madeBy: ctx.madeBy,
              schemaVersion: 1,
              topics: normalizeTopics(topics),
              unit: id,
            },
          ],
        ];
      }
    )
  );
}

/** A person the model named, as a ref: one it was given, or an `unknown:` name resolved by code; never the owner. */
function personOf(ref: string, ctx: { people: Set<string>; resolve: Resolve }) {
  const link = subjectOf(ref, ctx.people, ctx.resolve);
  if ("ref" in link) {
    return link.ref === OWNER ? null : link.ref;
  }
  return "nameAsWritten" in link ? `${UNKNOWN}${link.nameAsWritten}` : null;
}

/** Whether these units can make an episode: not when all are commits, screen time or agent reports. */
const isLived = (units: Unit[]) =>
  units.some((u) => {
    const kind = kindOf(u.source);
    return kind !== "repo" && kind !== "screen" && kind !== "agent";
  });

/**
 * The id a new episode takes over from the day's earlier lines (#1852): the one sharing most of its units, by an older
 * prompt (one shown as `earlier` the model would have reused), not taken by this reply; one he deleted only when it also
 * starts when the deleted one did, so it stays deleted, while another episode on a shared unit (a chat's day) stands.
 * A reread then keeps an episode's id though its units changed, and a trip read day by day in any order stays one.
 */
const priorIdOf = (
  episode: { start: string | null; units: string[] },
  ctx: { before: Episode[]; deleted: Set<string>; earlier: Set<string> },
  found: Map<string, Episode>
) =>
  ctx.before
    .filter(
      (p) =>
        !(ctx.earlier.has(p.id) || found.has(p.id)) &&
        (!ctx.deleted.has(p.id) || p.start === episode.start)
    )
    .map((p) => ({
      id: p.id,
      shared: p.units.filter((u) => episode.units.includes(u)).length,
    }))
    .filter((p) => p.shared > 0)
    .toSorted((a, b) => b.shared - a.shared)[0]?.id;

/**
 * The model's reply for one day, checked: a verdict for a unit of the day (its content hash in `units`), its area one
 * of `areas` (by id or name) or null, commits at importance 1 at most (never extracted); an episode of the day's units
 * (`isLived`), people resolved through the directory (the owner left out), an earlier episode's id kept, a new one minted from
 * the day and its units, `within` mapped from the reply's own ids (`new-1`) to the minted ones; `gone`, episodes of
 * `earlier` he did not hide (`dayFileOf` drops only this day's). Anything else is dropped; `invalid` counts the verdicts dropped.
 */
export function parseDay(
  reply: unknown,
  ctx: {
    areas: Map<string, string>;
    /** The day's lines before its reading began and not yet taken by a part of it, any prompt, deleted ones included (`priorIdOf`). */
    before: Episode[];
    /** Those of `before` he deleted. */
    deleted: Set<string>;
    day: string;
    earlier: Set<string>;
    /** The ids of this day's episodes he hid (`earlierFor`). */
    hidden: Set<string>;
    madeBy: MadeBy;
    /** The person refs the model was given. */
    people: Set<string>;
    resolve: Resolve;
    units: Map<string, Unit>;
  }
) {
  const said = Reply.parse(reply);
  const verdicts = verdictsOf(said.verdicts, ctx);
  const found = new Map<string, Episode>();
  // The reply's own id of each new episode, to the minted one.
  const minted = new Map<string, string>();
  for (const raw of said.episodes) {
    const r = Said.safeParse(raw);
    const unitRecords = r.success
      ? r.data.units.flatMap((u) => {
          const unit = ctx.units.get(u);
          return unit === undefined ? [] : [unit];
        })
      : [];
    const units = unitRecords.map((u) => u.id);
    if (!(r.success && isLived(unitRecords))) {
      continue;
    }
    const m = r.data;
    const people = m.people.flatMap(({ ref, role }) => {
      const p = personOf(ref, ctx);
      return typeof p === "string" && p !== "" ? [{ ref: p, role }] : [];
    });
    const key = [
      ctx.day,
      m.start ?? "",
      ...units.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ];
    const isReused = ctx.earlier.has(m.id);
    // Taken: by an episode of this reply, or, unless the model reused it, by one he hid (read again, it stands on the same units).
    const isTaken = (x: string) =>
      found.has(x) || (!isReused && ctx.hidden.has(x));
    let id = isReused
      ? m.id
      : (priorIdOf({ start: at(m.start), units }, ctx, found) ??
        episodeId(key));
    for (let salt = [m.title]; isTaken(id); salt = [...salt, "again"]) {
      id = episodeId([...key, ...salt]);
    }
    if (!isReused) {
      minted.set(m.id, id);
    }
    found.set(id, {
      copies: m.copies.filter((u) => units.includes(u)),
      day: ctx.day,
      end: at(m.end),
      id,
      importance: m.importance,
      madeBy: ctx.madeBy,
      people,
      place: m.place !== null && m.place !== "" ? m.place : null,
      schemaVersion: 1,
      start: at(m.start),
      title: m.title,
      units,
      what: m.what,
      within: m.within,
    });
  }
  const within = (w: string | null) => {
    const id =
      (typeof w === "string" && w !== "" ? minted.get(w) : undefined) ?? w;
    return typeof id === "string" &&
      id !== "" &&
      (found.has(id) || ctx.earlier.has(id))
      ? id
      : null;
  };
  return {
    episodes: [...found.values()].map((m) => {
      const w = within(m.within);
      return { ...m, within: w === m.id ? null : w };
    }),
    gone: said.gone.filter(
      (id): id is string =>
        typeof id === "string" && ctx.earlier.has(id) && !ctx.hidden.has(id)
    ),
    invalid: said.verdicts.length - verdicts.size,
    verdicts: [...verdicts.values()],
    who: said.who,
  };
}

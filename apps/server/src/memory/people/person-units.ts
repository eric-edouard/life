import { z } from "zod";

import type { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import { isSourceHidden } from "../corrections/hidden-sources";
import { OWNER } from "../identity/read-truth";
import { readIndex } from "../store/read-index";
import { readUnitDays } from "../units/read-units";
import { isDirect, kindOf, SOURCES, sourceOf } from "../units/sources";
import type { Resolve } from "../units/units";
import { oneToOnePersonOf, UNKNOWN } from "../units/units";
import type { People } from "./people-types";
import type { TitledChat } from "./titled-chats";

// A person's units, as the index files them: the one way a reader finds what someone said, wrote or was heard in (the
// network identity, a person's `latest`, `read_chat_history` with `who`). One query of the index, never a scan of a source.

/** A unit as the index lists it: what picks the units to read before any unit file is. */
export interface IndexedUnit {
  date: string;
  id: string;
  /** Who it is with, as the index files them today (`unitNow`): refs, or `unknown:<handle>` while no one is known by it. */
  people: string[];
  source: SourceName;
}

/**
 * The newest `count` units of `refs` (each a person ref, or `unknown:<handle>`) from sources of `kinds`, before the day
 * `before` (exclusive), newest first, and the rest of the oldest day's: a day is never cut, so the next page starts
 * `before` that day. Fewer when they have fewer. One query of the index.
 */
export const readPersonUnits = (
  refs: readonly string[],
  o: { before?: string; count: number; kinds: Descriptor["kind"][] }
): IndexedUnit[] =>
  readIndex((db) =>
    db
      .query<
        { date: string; id: string; people: string; source: SourceName },
        [string, string, string | null, number]
      >(
        `with mine as (
           select u.id, u.date, u.source from units u
            where u.id in (select unit from unit_people where person in (select value from json_each(?1)))
              and u.source in (select value from json_each(?2))
              and (?3 is null or u.date < ?3)),
         edge as (select date from mine order by date desc limit 1 offset ?4 - 1)
         select m.id, m.date, m.source,
                (select json_group_array(q.person) from unit_people q where q.unit = m.id) as people
           from mine m
          where m.date >= coalesce((select date from edge), '')
          order by m.date desc, m.id`
      )
      .all(
        JSON.stringify(refs),
        JSON.stringify(
          SOURCES.filter(
            (s) => o.kinds.includes(s.kind) && !isSourceHidden(s.name)
          ).map((s) => s.name)
        ),
        o.before ?? null,
        o.count
      )
      .map((r) => ({
        ...r,
        people: z.array(z.string()).parse(JSON.parse(r.people)),
      }))
  ) ?? [];

/** Whether a unit is with one of `refs` alone (besides him), as the index can tell: a group's day only its key tells. */
const isWithOnly = (
  u: Pick<IndexedUnit, "people">,
  refs: ReadonlySet<string>
) => {
  const others = u.people.filter((p) => p !== OWNER);
  const [only] = others;
  return others.length === 1 && only !== undefined && refs.has(only);
};

/**
 * `readPersonUnits`' units read from their files (by the days the index gave), each with whether it is with `refs`
 * alone: the index's people say so and its key is no group's. The one test of "their 1:1 chat-day or thread" for
 * `latest`, reach and `read_chat_history` with `who`; a mail's senders no one knows the index leaves out, so `latest` checks
 * a thread's senders too.
 */
export function readPersonUnitFiles(
  refs: readonly string[],
  o: Parameters<typeof readPersonUnits>[1]
) {
  const listed = readPersonUnits(refs, o);
  const byId = new Map(listed.map((x) => [x.id, x]));
  const theirs = new Set(refs);
  const units = readUnitDays([...new Set(listed.map((x) => x.date))]).flatMap(
    (unit): { direct: boolean; unit: Unit }[] => {
      const x = byId.get(unit.id);
      return x
        ? [
            {
              direct:
                isWithOnly(x, theirs) && isDirect(unit.source, unit.key, 1),
              unit,
            },
          ]
        : [];
    }
  );
  return { listed, units };
}

/** What a reader holds of a chat-day or thread: its chat, its name (none for a call-only day), its source. */
interface ChatHeld {
  chat: string;
  chatName?: string | null;
  source: SourceName;
}

/**
 * Who a chat-day only he wrote in is with: the one its key or name names (`oneToOnePersonOf`), else, while no one is
 * known by it, the handle its key holds as `unknown:<handle>`. None for a group's.
 */
export const onlyHisWithOf = (o: ChatHeld, resolve: Resolve) => {
  const handle = sourceOf(o.source).handleOf?.(o.chat);
  return (
    oneToOnePersonOf({ ...o, others: new Set() }, resolve) ??
    (typeof handle === "string" && handle !== "" ? `${UNKNOWN}${handle}` : null)
  );
};

/** What `isWithThemAlone` reads of one chat's events: its chat, its name (none for a call-only day) and who else wrote. */
export const chatHeldOf = (list: readonly SourceEvent[]) => {
  const [first] = list;
  if (!first) {
    throw new Error("chatHeldOf requires a non-empty event list");
  }
  return {
    chat: first.chat,
    chatName: list.every((e) => e.phoneCall) ? null : first.chatName,
    senders: list.filter((e) => !e.fromMe).map((e) => e.sender),
    source: first.source,
  };
};

/**
 * Whether a chat-day or thread is with `ref` alone, by its messages: its key is no group's and every other writer
 * reads as them; or its one other writer is one Life doesn't know whom the chat's own name places as them
 * (`oneToOnePersonOf`, never a mail's subject: a thread a stranger wrote in is not theirs, nor a room they and a stranger
 * wrote in); on a day only he wrote, it is theirs by
 * `onlyHisWithOf`. `latest` checks the index by it (which leaves out a mail's senders no one knows), today's
 * `read_chat_history` with `who` applies it before cutting to the range asked.
 */
export function isWithThemAlone(
  o: ChatHeld & { senders: readonly string[] },
  ref: string,
  { refOf, resolve }: Pick<People, "refOf" | "resolve">
) {
  if (o.senders.length === 0) {
    return onlyHisWithOf(o, resolve) === ref;
  }
  const others = new Set(
    o.senders.map((h) => refOf(`${UNKNOWN}${h}`, o.source))
  );
  if (!others.has(ref) || others.size > 1) {
    // Every distinct writer counted: the chat's name places one Life doesn't know only when they are its one other.
    const [other = ""] = others;
    return (
      others.size === 1 &&
      other.startsWith(UNKNOWN) &&
      oneToOnePersonOf({ ...o, others }, resolve) === ref
    );
  }
  return isDirect(o.source, o.chat, 1);
}

/** How many of a person's newest chat-days are read to find one that is 1:1 (the index can't tell a group). */
const TRIED = 3;

/**
 * The chat-days to try for a network identity, newest first: chat units whose one other person is one of `refs` (as the
 * index files them: their ref, or `unknown:<handle>` while no one is known by it), `TRIED` at most.
 */
export const chatUnitsFor = (
  units: readonly IndexedUnit[],
  refs: ReadonlySet<string>
) =>
  units
    .filter((u) => kindOf(u.source) === "chat" && isWithOnly(u, refs))
    .toSorted((a, b) => b.date.localeCompare(a.date))
    .slice(0, TRIED);

/**
 * The chat-days `refs` are in, newest first, `TRIED` at most: where a network identity is read from a group when they
 * have no 1:1 chat. A day the index files with them alone stays in: only its key tells a group (`isDirect`).
 */
export const groupChatUnitsFor = (
  units: readonly IndexedUnit[],
  refs: ReadonlySet<string>
) =>
  units
    .filter(
      (u) => kindOf(u.source) === "chat" && u.people.some((p) => refs.has(p))
    )
    .toSorted((a, b) => b.date.localeCompare(a.date))
    .slice(0, TRIED);

/** A unit listed by chat key in the index (`readChatUnits`). */
export interface IndexedChatUnit {
  date: string;
  id: string;
  key: string;
  source: SourceName;
}

const CHAT_UNITS_SQL = `with wanted as (
  select distinct json_extract(value, '$.source') as source, json_extract(value, '$.key') as chat from json_each(?1)
), mine as (
  select u.id, u.date, u.source, u.chat as key from units u join wanted w on u.source = w.source and u.chat = w.chat where (?2 = '' or u.date < ?2)
), edge as (select date from mine order by date desc limit 1 offset ?3 - 1)
select m.id, m.date, m.source, m.key from mine m where m.date >= coalesce((select date from edge), '') order by m.date desc, m.id`;

/** `chats`'s newest `count` chat units before `before` (exclusive), newest first, whole oldest day kept. */
export const readChatUnits = (
  chats: readonly Pick<TitledChat, "key" | "source">[],
  o: { before?: string; count: number }
): IndexedChatUnit[] =>
  chats.length === 0 || o.count <= 0
    ? []
    : (readIndex((db) =>
        db
          .query<IndexedChatUnit, [string, string, number]>(CHAT_UNITS_SQL)
          .all(JSON.stringify(chats), o.before ?? "", o.count)
      ) ?? []);

/** `readChatUnits`' units read from their day files (by the days the index gave). */
export const readChatUnitFiles = (
  chats: readonly Pick<TitledChat, "key" | "source">[],
  o: Parameters<typeof readChatUnits>[1]
): { listed: IndexedChatUnit[]; units: Unit[] } => {
  const listed = readChatUnits(chats, o);
  const ids = new Set(listed.map((x) => x.id));
  const units = readUnitDays([...new Set(listed.map((x) => x.date))]).filter(
    (unit) => ids.has(unit.id)
  );
  return { listed, units };
};

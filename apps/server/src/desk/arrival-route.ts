import { clock, daysBefore, HOUR } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { SourceName } from "../core/names";
import { ownerMomentNow } from "../host/owner-state";
import {
  isHeldForMomentOf,
  markOffered,
  shouldInterrupt,
} from "../memory/attention-state";
import {
  ATTENTION_MATTERS,
  appendAttentionMatter,
  readAttentionMatters,
} from "../memory/attention-store";
import { wroteSince } from "../memory/draft-send";
import { deletionsNow, readUnitsOf } from "../memory/memory-files";
import {
  type ConfirmedArrival,
  readConfirmedArrivals,
} from "../memory/read-replies";
import { localDate } from "../memory/zones";
import type { AttentionMatter } from "../records/attention";
import type { SourceEvent } from "../records/source";
import type { Unit } from "../records/unit";
import type { Descriptor } from "../sources/contract";
import type { Desk } from "./desk-store";
import { matterOrPersonalOf, queue, type ReadPeople } from "./event-queue";
import { netsOf } from "./matter-net";
import {
  PERSONAL_BRIEF,
  roleAssignmentOf,
  roleStartBlockOf,
} from "./role-agents";

// A confirmed arrival's one wake (his yes of 20 Nov 2026): the arrival reader's confirmed answer (never Apple's alone)
// chooses one agent, decided here once, beside the hand-out. The wake holds the event's facts, never its words.

/** The event a confirmed arrival queues. */
export const ARRIVAL_CONFIRMED = "arrival.confirmed";
/** How far back each poll looks: a confirm older than this has had its wake, or its day's night reads it. */
const LOOK_BACK = 12 * HOUR;

/** An arrival's facts: the desk's id of its newest message, where, who, and when it was confirmed. */
export interface ArrivalFacts {
  at: string;
  chat: string;
  id: string;
  people: string[];
  source: Unit["source"];
}

/** The facts of `arrival` from its unit, or nothing when the unit is gone (a re-cut day). */
export function arrivalFactsOf(
  arrival: ConfirmedArrival,
  unit: Unit | undefined,
  refOf: (ref: string) => string
): ArrivalFacts | undefined {
  const newest = arrival.messages.at(-1);
  if (!(unit && newest)) {
    return;
  }
  return {
    at: arrival.at,
    chat: unit.key,
    // The stored key is `source|id`; the desk names a message by its id, as `message.received` does.
    id: newest.slice(newest.indexOf("|") + 1),
    // Never `map(refOf)`: map's index would land in `refOf`'s second argument (where a name was read) and crash.
    people: arrival.people.map((p) => refOf(p)),
    source: unit.source,
  };
}

/**
 * Whether he answered an arrival: he wrote in its chat after its newest line, another person's (`events`: what was
 * written there since before it, oldest first), so no agent wakes. His own newest line is a commitment, never answered
 * by his next one. Unseen newest line (older than the read): after the confirm. A mail arrival's chat is its thread.
 * ponytail: a mail with no conversation id is chatted by mailbox and subject, so his reply (in Sent) is never seen.
 */
export function hasAnsweredOf(
  events: Pick<SourceEvent, "at" | "fromMe" | "id">[],
  f: Pick<ArrivalFacts, "at" | "id">
) {
  const newest = events.find((e) => e.id === f.id);
  if (newest?.fromMe) {
    return false;
  }
  const after = newest?.at ?? f.at;
  return events.some((e) => e.fromMe && e.at > after);
}

/** How long a wake on his own promise waits: he may still be doing it himself, with context an agent lacks (life#785). */
export const OWN_PROMISE_WAIT = 3 * HOUR;

/** Whether an arrival is his own commitment, its newest line his (`events` as `hasAnsweredOf` reads them), still within `OWN_PROMISE_WAIT` of its confirm at `now`: its wake waits for a later poll. */
export const isOwnPromiseWaitingOf = (
  events: Pick<SourceEvent, "fromMe" | "id">[],
  f: Pick<ArrivalFacts, "at" | "id">,
  now: Date
) =>
  events.find((e) => e.id === f.id)?.fromMe === true &&
  now.getTime() < Date.parse(f.at) + OWN_PROMISE_WAIT;

/** Facts-only arrival projection from an `AttentionMatter` (never passes message words into Desk wakes). */
export function attentionArrivalFactsOf(
  m: AttentionMatter,
  units: readonly Unit[],
  refOf: (ref: string) => string
): ArrivalFacts | undefined {
  // The newest by time, never by list order: a re-offer's new source may sit anywhere in the list.
  const newest = m.sources.reduce<
    AttentionMatter["sources"][number] | undefined
  >(
    (best, s) => (!best || Date.parse(s.at) > Date.parse(best.at) ? s : best),
    undefined
  );
  if (!newest) {
    return;
  }
  const raw = newest.sourceRef.startsWith("msg:")
    ? newest.sourceRef.slice(4)
    : newest.sourceRef;
  const bar = raw.indexOf("|");
  const id = bar >= 0 ? raw.slice(bar + 1) : raw;
  const channel = newest.channel ?? (bar >= 0 ? raw.slice(0, bar) : undefined);
  const parsedSource = channel ? SourceName.safeParse(channel).data : undefined;
  const foldedPeople = new Set(m.people.map((p) => refOf(p)));
  const matchingUnit = parsedSource
    ? (units.find(
        (u) =>
          u.source === parsedSource &&
          (u.refs.includes(id) || u.refs.includes(raw))
      ) ??
      units.find(
        (u) =>
          u.source === parsedSource &&
          u.people.some((up) => foldedPeople.has(refOf(up)))
      ))
    : undefined;
  return {
    at: m.at,
    chat: matchingUnit?.key ?? "",
    id,
    people: [...foldedPeople],
    source: parsedSource ?? "agent",
  };
}

/**
 * What was written in each arrival's chat from an hour before its confirm (its lines were read minutes before it), or
 * nothing when a source can't be read now: the arrival then wakes as before. Non-chat items (`chat === ""`) skip `wroteSince`.
 */
function answersOf(facts: ArrivalFacts[], sources?: Descriptor[]) {
  const chatIndices: number[] = [];
  const chatFacts: ArrivalFacts[] = [];
  for (const [i, f] of facts.entries()) {
    if (f.chat) {
      chatIndices.push(i);
      chatFacts.push(f);
    }
  }
  const out: Pick<SourceEvent, "at" | "fromMe" | "id">[][] = facts.map(
    () => []
  );
  if (chatFacts.length === 0) {
    return out;
  }
  try {
    const reads = wroteSince(
      chatFacts.map((f) => ({
        draft: { channel: f.source, chat: f.chat },
        since: new Date(Date.parse(f.at) - HOUR),
      })),
      ...(sources ? [sources] : [])
    );
    for (const [j, idx] of chatIndices.entries()) {
      out[idx] = reads[j] ?? [];
    }
    return out;
  } catch (error) {
    log("desk.arrivals", { ...errorOf(error), ok: false });
    return out;
  }
}

/** Of `nets`, the ones whose people wrote an arrival's lines, as `matterOrPersonalOf` ranks them. */
export const arrivalNetsOf = (
  facts: Pick<ArrivalFacts, "people">,
  nets: { assignment: string; people: ReadonlySet<string> }[]
) =>
  nets
    .filter((n) => facts.people.some((p) => n.people.has(p)))
    .map((n) => ({ assignment: n.assignment, by: { why: "person" as const } }));

/**
 * Queues `arrival.confirmed` for the confirmed arrivals of the last 12 hours, each to one assignment
 * (`matterOrPersonalOf`: a matter's whose people wrote its lines, else the Personal agent's own, the desk registering
 * the Personal agent when none stands, `roleAssignmentOf`); one on his own promise waits `OWN_PROMISE_WAIT`. An arrival whose message the desk already queued for any
 * agent (its `message.received`, a `matter.related`, or this event on an earlier poll) is never queued again, so no
 * agent is woken twice and a restart, or a recipient that closed, routes nothing anew; one with nowhere to go now (the
 * Personal agent stopped, or none can be started) is tried again at the next poll.
 */
/** Loads arrival facts (from `attention-matters.jsonl` when active, else legacy `readConfirmedArrivals`). */
function loadArrivalFacts(
  o: {
    arrivals?: ConfirmedArrival[];
    attentionFile?: string;
    attentionMatters?: AttentionMatter[];
    units?: Unit[];
  },
  since: string,
  now: Date,
  refOf: (ref: string) => string
) {
  const first = localDate(since);
  const days = [
    daysBefore(first, 2),
    daysBefore(first, 1),
    first,
    localDate(now.toISOString()),
  ];
  const unitList = o.units ?? readUnitsOf([...new Set(days)]);
  const matterByEventId = new Map<string, AttentionMatter>();
  const useAttention = o.arrivals === undefined;

  if (useAttention) {
    const file = o.attentionFile ?? ATTENTION_MATTERS;
    const offerable = (
      o.attentionMatters ?? readAttentionMatters(deletionsNow(), refOf, file)
    ).filter((m) => shouldInterrupt(m, now));
    const facts = offerable.flatMap((m) => {
      const f = attentionArrivalFactsOf(m, unitList, refOf);
      if (!f) {
        return [];
      }
      matterByEventId.set(f.id, m);
      return [f];
    });
    return { facts, matterByEventId };
  }

  // A low-priority one wakes no one (his decision of 21 Nov 2026); the night still reads its unit.
  const arrivals = (o.arrivals ?? readConfirmedArrivals(since)).filter(
    (a) => a.wakes
  );
  const units = new Map(unitList.map((u) => [u.id, u]));
  const facts = arrivals.flatMap(
    (a) => arrivalFactsOf(a, units.get(a.unit), refOf) ?? []
  );
  return { facts, matterByEventId };
}

export async function pollArrivals(
  desk: Desk,
  readPeopleNow: ReadPeople,
  o: {
    arrivals?: ConfirmedArrival[];
    attentionFile?: string;
    attentionMatters?: AttentionMatter[];
    /** What he is doing now (default: `ownerMomentNow`): at a bad moment a matter waits (`isHeldForMomentOf`). */
    moment?: (now: Date) => Promise<{ badUntil?: number }>;
    now?: Date;
    /** The chat sources read for his answers (default: the enabled ones). */
    sources?: Descriptor[];
    units?: Unit[];
  } = {}
) {
  const now = o.now ?? clock();
  const since = new Date(now.getTime() - LOOK_BACK).toISOString();
  const people = await readPeopleNow();
  const loaded = loadArrivalFacts(o, since, now, people.refOf);
  const { matterByEventId } = loaded;
  // Attention passes readings only: whether now is the moment is D1's one bad-moment function, read once.
  const { badUntil } =
    matterByEventId.size > 0 ? await (o.moment ?? ownerMomentNow)(now) : {};
  const facts = loaded.facts.filter((f) => {
    const m = matterByEventId.get(f.id);
    return !(m && isHeldForMomentOf(m, badUntil));
  });
  if (facts.length === 0) {
    return;
  }

  const markMatterOffered = (eventId: string) => {
    const m = matterByEventId.get(eventId);
    if (!m) {
      return;
    }
    matterByEventId.delete(eventId);
    appendAttentionMatter(
      markOffered(m, now.toISOString()),
      o.attentionFile ?? ATTENTION_MATTERS
    );
  };

  const queued = new Set(
    desk.db
      .query<{ event_id: string }, string[]>(
        `select distinct event_id from event where event_id in (${facts.map(() => "?").join(",")})`
      )
      .all(...facts.map((f) => f.id))
      .map((r) => r.event_id)
  );
  for (const id of queued) {
    markMatterOffered(id);
  }
  const unqueued = facts.filter((f) => !queued.has(f.id));
  if (unqueued.length === 0) {
    return;
  }
  // ponytail: an answered arrival is never queued, so its source is read again on each poll, from an hour before its
  // confirm, until it leaves the 12-hour look-back; store answered ids if that read shows up.
  const wrote = answersOf(unqueued, o.sources);
  const nets = await netsOf(desk, people);
  const routed = unqueued.flatMap((f, i) => {
    const events = wrote[i] ?? [];
    if (hasAnsweredOf(events, f)) {
      markMatterOffered(f.id);
      return [];
    }
    if (isOwnPromiseWaitingOf(events, f, now)) {
      return [];
    }
    return [{ f, related: arrivalNetsOf(f, nets) }];
  });
  const toMatters = routed.filter((r) => r.related.length > 0);
  const toPersonal = routed.filter((r) => r.related.length === 0);
  // A matter's arrivals first, alone: `queue` skips an assignment that closed meanwhile, left for the next poll.
  const queuedMatterIds: string[] = [];
  desk.db.transaction(() => {
    const rows = toMatters.flatMap(({ f, related }) => {
      const assignment = matterOrPersonalOf(related, undefined);
      if (!assignment) {
        return [];
      }
      queuedMatterIds.push(f.id);
      return [{ assignment, eventId: f.id, payload: f }];
    });
    queue(desk.db, ARRIVAL_CONFIRMED, rows);
  })();
  for (const id of queuedMatterIds) {
    markMatterOffered(id);
  }
  if (toPersonal.length === 0) {
    return;
  }
  const newest = toPersonal.reduce((a, r) => (r.f.at > a ? r.f.at : a), "");
  const blocked = await roleStartBlockOf(desk, "personal", () => newest);
  try {
    let personalQueued = false;
    desk.db.transaction(() => {
      const place = roleAssignmentOf(desk, "personal", PERSONAL_BRIEF, blocked);
      if ("assignment" in place) {
        queue(
          desk.db,
          ARRIVAL_CONFIRMED,
          toPersonal.map(({ f }) => ({
            assignment: place.assignment,
            eventId: f.id,
            payload: f,
          }))
        );
        personalQueued = true;
      }
    })();
    if (personalQueued) {
      for (const { f } of toPersonal) {
        markMatterOffered(f.id);
      }
    }
  } catch (error) {
    // Registering the Personal agent failed (its home not made): its arrivals wait for the next poll.
    log("desk.arrivals", { ...errorOf(error), ok: false });
  }
}

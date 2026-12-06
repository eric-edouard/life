import { clock, daysBefore, HOUR } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { SourceName } from "../core/names";
import { asksAnswererOf } from "../core/settings";
import { ARRIVAL_CONFIRMED, type ArrivalFacts } from "../host/events";
import { markOffered, shouldInterrupt } from "../memory/attention-delivery";
import {
  appendUnlessMoved,
  readAttentionMattersForGate,
} from "../memory/attention-store";
import { wroteSince } from "../memory/draft-send";
import { instructionsNow } from "../memory/instructions";
import {
  ATTENTION_MATTERS,
  deletionsNow,
  readUnitsOf,
} from "../memory/memory-files";
import { isOutOf } from "../memory/read-matters";
import { localDate } from "../memory/zones";
import type { AttentionMatter } from "../records/attention";
import type { SourceEvent } from "../records/source";
import type { Unit } from "../records/unit";
import type { Descriptor } from "../sources/contract";
import { type Desk, markDeskWritten } from "./desk-store";
import { matterOrPersonalOf, queue, type ReadPeople } from "./event-queue";
import { netsOf } from "./matter-net";
import {
  readPersonalBrief,
  roleAssignmentOf,
  roleStartBlockOf,
  standingAgentOf,
} from "./role-agents";

// A confirmed arrival's one wake (his yes of 20 Nov 2026): the arrival reader's confirmed answer (never Apple's alone)
// chooses one agent, decided here once, beside the hand-out. The wake holds the event's facts, never its words.

/** How many days of units each poll reads to place an arrival's chat (its matter interrupts however old). */
const LOOK_BACK = 12 * HOUR;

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

/** Loads arrival facts from the open matters that interrupt (`attention-matters.jsonl`), and those under his `out` mode apart (`isOutOf`). */
function loadArrivalFacts(
  o: {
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
  const file = o.attentionFile ?? ATTENTION_MATTERS;
  const offerable = (
    o.attentionMatters ??
    readAttentionMattersForGate(deletionsNow(), refOf, file)
  ).filter((m) => shouldInterrupt(m, now));
  // ponytail: its projects as the attention matter holds them, not the book's (no book read per poll); a `project:`
  // scoped `out` on a project only the book gives it still wakes. Read the book here if that ever happens.
  const isOut = isOutOf(
    instructionsNow(now),
    new Map(offerable.map((m) => [m.id, m]))
  );
  const out: AttentionMatter[] = [];
  const facts = offerable.flatMap((m) => {
    if (
      isOut({
        id: m.id,
        owedTo: [],
        projects: m.projects,
        waitingOn: [],
        with: m.people,
      })
    ) {
      out.push(m);
      return [];
    }
    const f = attentionArrivalFactsOf(m, unitList, refOf);
    if (!f) {
      return [];
    }
    matterByEventId.set(f.id, m);
    return [f];
  });
  return { facts, matterByEventId, out };
}

/** Whether the Personal agent stands and is active: else no agent of Life takes an arrival no matter's agent took. */
const isPersonalActive = (desk: Desk) =>
  standingAgentOf(desk.db, "personal")?.status === "active";

/** Hands `facts` to the agent that answers his asks (`answerer_event`, its `arrival.confirmed` poll), each once. */
function handToAnswerer(desk: Desk, facts: ArrivalFacts[]) {
  const insert = desk.db.query(
    "insert or ignore into answerer_event (event_id, name, payload, handed_at) values (?, ?, ?, ?)"
  );
  const at = clock().toISOString();
  desk.db.transaction(() => {
    for (const f of facts) {
      insert.run(f.id, ARRIVAL_CONFIRMED, JSON.stringify(f), at);
    }
  })();
  markDeskWritten();
  log("desk.arrivals", { answerer: facts.map((f) => f.id) });
}

/**
 * Queues `arrival.confirmed` for the open matters that interrupt, each to one assignment (`matterOrPersonalOf`: an
 * active matter agent's whose people wrote its lines, else the active Personal agent's own). A stopped agent holds no
 * news: with no active agent to take it, an arrival goes to the agent that answers his asks (`desk.asksAnsweredBy`,
 * `answerer_event`, read through the connector), else to a Personal agent the desk registers when none stands; only with
 * the Personal agent stopped or unable to start and no answerer does it wait for the next poll. One on his own promise
 * waits `OWN_PROMISE_WAIT`. An arrival whose message the desk already queued for any agent (its `message.received`, a
 * `matter.related`, or this event on an earlier poll) or handed to the answerer is never routed again, so no one is
 * woken twice and a restart, or a recipient that closed, routes nothing anew. Each routed matter is marked offered.
 */
export async function pollArrivals(
  desk: Desk,
  readPeopleNow: ReadPeople,
  o: {
    attentionFile?: string;
    attentionMatters?: AttentionMatter[];
    now?: Date;
    /** The chat sources read for his answers (default: the enabled ones). */
    sources?: Descriptor[];
    units?: Unit[];
  } = {}
) {
  const now = o.now ?? clock();
  const since = new Date(now.getTime() - LOOK_BACK).toISOString();
  const people = await readPeopleNow();
  const { facts, matterByEventId, out } = loadArrivalFacts(
    o,
    since,
    now,
    people.refOf
  );
  // Under his `out` mode (`isOutOf`) no agent wakes: the matter is marked offered, as one he answered himself, so lifting
  // `out` later never wakes an agent on old news; the hand-out still offers it then.
  for (const m of out) {
    appendUnlessMoved(
      markOffered(m, now.toISOString()),
      o.attentionFile ?? ATTENTION_MATTERS
    );
  }
  if (facts.length === 0) {
    return;
  }

  const markMatterOffered = (eventId: string) => {
    const m = matterByEventId.get(eventId);
    if (!m) {
      return;
    }
    matterByEventId.delete(eventId);
    // A stale mark (he acted meanwhile) is dropped; the next tick marks the matter again if it still interrupts.
    appendUnlessMoved(
      markOffered(m, now.toISOString()),
      o.attentionFile ?? ATTENTION_MATTERS
    );
  };

  const queued = new Set(
    desk.db
      .query<{ event_id: string }, string[]>(
        "select event_id from event where event_id in (select value from json_each(?1)) union select event_id from answerer_event where event_id in (select value from json_each(?1))"
      )
      .all(JSON.stringify(facts.map((f) => f.id)))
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
  const answerer = asksAnswererOf();
  if (answerer && !isPersonalActive(desk)) {
    handToAnswerer(
      desk,
      toPersonal.map((r) => r.f)
    );
    for (const { f } of toPersonal) {
      markMatterOffered(f.id);
    }
    return;
  }
  const newest = toPersonal.reduce((a, r) => (r.f.at > a ? r.f.at : a), "");
  const blocked = await roleStartBlockOf(desk, "personal", () => newest);
  try {
    let personalQueued = false;
    desk.db.transaction(() => {
      const place = roleAssignmentOf(
        desk,
        "personal",
        readPersonalBrief(),
        blocked
      );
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

import { clock, daysBefore, HOUR } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SourceName } from "../../core/names";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { asksAnswererOf, readPreferences } from "../../core/settings";
import {
  type AssignmentRow,
  agentOf,
  openAssignmentOfMatter,
  openAssignments,
} from "../../host/desk-read";
import { ARRIVAL_CONFIRMED, type ArrivalFacts } from "../../host/events";
import {
  MATTER_WOKE,
  type MatterWake,
  readMatterWakes,
} from "../../host/matter-waits";
import { matterWorkOf } from "../../host/move-read";
import { sourceRefOf } from "../../memory/deletions";
import { wroteSince } from "../../memory/draft-send";
import { instructionsNow, matterOverridesNow } from "../../memory/instructions";
import {
  markOffered,
  shouldInterrupt,
} from "../../memory/matters/matter-delivery";
import {
  readIsOwnerHolding,
  readMatterNow,
} from "../../memory/matters/matter-folds";
import { isOutOf } from "../../memory/matters/matter-list";
import {
  appendMatter,
  readMattersForGateNow,
} from "../../memory/matters/matter-store";
import {
  deletionsNow,
  MATTER_LOG,
  readUnitsOf,
} from "../../memory/memory-files";
import { localDate } from "../../memory/zones";
import type { Matter } from "../../records/matter-version";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/contract";
import { type Desk, markDeskWritten } from "../store/desk-store";
import { queue, type ReadPeople } from "./event-queue";

// Unified matter wake router (#2443, C2): routes facts-only `matter.woke` wakes from the single watch loop
// (`host/matter-waits.ts`: non-ending watch match or `until` expiry) and from observer-attached news to the worker
// holding that matter's `matter_work` lease. Respects `ownerHoldsSince` / `control === "owner"`, never emits message
// words, and never auto-registers a Personal agent (unleased matters stay eligible for cheap re-read / `handOutNext`).

/** How many hours of units each poll reads to place an arrival's chat. */
const LOOK_BACK = 12 * HOUR;

/**
 * Whether he answered an arrival: he wrote in its chat after its newest line, another person's (`events`: what was
 * written there since before it, oldest first), so no agent wakes. His own newest line is a commitment, never answered
 * by his next one. Unseen newest line (older than the read): after the confirm. A mail arrival's chat is its thread.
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

/**
 * Whether an arrival is his own commitment, its newest line his (`events` as `hasAnsweredOf` reads them), still within
 * his `ownPromiseWaitHours` of its confirm at `now`: its wake waits for a later poll, as he may still be doing it
 * himself, with context an agent lacks (life#785).
 */
export const isOwnPromiseWaitingOf = (
  events: Pick<SourceEvent, "fromMe" | "id">[],
  f: Pick<ArrivalFacts, "at" | "id">,
  now: Date,
  waitHours = PREFERENCE_DEFAULTS.ownPromiseWaitHours
) =>
  events.find((e) => e.id === f.id)?.fromMe === true &&
  now.getTime() < Date.parse(f.at) + waitHours * HOUR;

/** Extracts the raw message id from a canonical `msg:<source>|<id>` sourceRef (or returns the bare ref). */
const rawMessageIdOf = (sourceRef: string | undefined) => {
  if (!sourceRef) {
    return;
  }
  const raw = sourceRef.startsWith("msg:") ? sourceRef.slice(4) : sourceRef;
  const bar = raw.indexOf("|");
  return bar >= 0 ? raw.slice(bar + 1) : raw;
};

/** Facts-only arrival projection from a `Matter` (never passes message words into Desk wakes). */
export function matterArrivalFactsOf(
  m: Matter,
  units: readonly Unit[],
  refOf: (ref: string) => string
): ArrivalFacts | undefined {
  // The newest by time, never by list order: a re-offer's new source may sit anywhere in the list.
  const newest = m.sources.reduce<Matter["sources"][number] | undefined>(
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
 * The active open assignment holding `matterId`'s live `matter_work` lease (`lease !== "parked"`), or undefined when
 * unleased or parked. Resolves folded matter ids through `matterNow`.
 */
export function leasedAssignmentOf(
  db: Desk["db"],
  matterId: string,
  matterNow: (id: string) => string = (id) => id
): AssignmentRow | undefined {
  const canonical = matterNow(matterId);
  const work = matterWorkOf(db, canonical) ?? matterWorkOf(db, matterId);
  if (work?.lease === "parked") {
    return;
  }
  const direct =
    openAssignmentOfMatter(db, canonical) ??
    openAssignments(db).find(
      (s) => s.matter_id && matterNow(s.matter_id) === canonical
    );
  if (!direct) {
    return;
  }
  return agentOf(db, direct.agent_id)?.status === "active" ? direct : undefined;
}

/** Whether `agentId` already received an event with `rawId` (e.g. `message.received`), preventing double-wakes. */
const hasAgentEvent = (db: Desk["db"], agentId: string, rawId: string) =>
  Boolean(
    db
      .query<{ n: number }, [string, string]>(
        "select 1 as n from event e join assignment s on s.id = e.assignment_id where e.event_id = ?1 and s.agent_id = ?2 limit 1"
      )
      .get(rawId, agentId)
  );

/**
 * Routes facts-only `MatterWake`s to the active worker holding each matter's `matter_work` lease (`matter.woke`):
 * skips owner-held matters (`isOwnerHolding`), skips duplicate raw message ids already queued for that worker, and
 * leaves unleased matters for cheap observer re-read / `handOutNext`.
 */
export function routeMatterWakes(
  desk: Desk,
  wakes: readonly MatterWake[],
  opts: {
    isOwnerHolding?: (id: string | null | undefined) => boolean;
    matterNow?: (id: string) => string;
  } = {}
) {
  const isOwnerHolding = opts.isOwnerHolding ?? readIsOwnerHolding();
  const matterNow = opts.matterNow ?? readMatterNow();
  const queued: MatterWake[] = [];
  const unleased: MatterWake[] = [];
  desk.db.transaction(() => {
    const toQueue: {
      assignment: string;
      eventId: string;
      payload: Omit<MatterWake, "eventId">;
    }[] = [];
    for (const w of wakes) {
      if (isOwnerHolding(w.matter)) {
        continue;
      }
      const s = leasedAssignmentOf(desk.db, w.matter, matterNow);
      if (!s) {
        unleased.push(w);
        continue;
      }
      const rawId = rawMessageIdOf(w.source?.sourceRef);
      if (rawId && hasAgentEvent(desk.db, s.agent_id, rawId)) {
        continue;
      }
      const { eventId, ...payload } = w;
      toQueue.push({ assignment: s.id, eventId, payload });
      queued.push(w);
    }
    queue(desk.db, MATTER_WOKE, toQueue);
  })();
  return { queued, unleased };
}

/**
 * What was written in each arrival's chat from an hour before its confirm (its lines were read minutes before it), or
 * nothing when a source can't be read now. Non-chat items (`chat === ""`) skip `wroteSince`.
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

/** Loads open matters with unoffered observer news (`shouldInterrupt`), separating those under his `out` mode (`isOutOf`). */
function loadArrivalNews(
  o: {
    matterFile?: string;
    storedMatters?: Matter[];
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
  const file = o.matterFile ?? MATTER_LOG;
  const { minInterruptImpact } = readPreferences();
  const overrides = matterOverridesNow(now);
  const offerable = (
    o.storedMatters ?? readMattersForGateNow(deletionsNow(), refOf, file)
  ).filter((m) => shouldInterrupt(m, now, minInterruptImpact, overrides));
  const isOut = isOutOf(
    instructionsNow(now),
    new Map(offerable.map((m) => [m.id, m]))
  );
  const out: Matter[] = [];
  const items: { facts: ArrivalFacts; matter: Matter }[] = [];
  for (const m of offerable) {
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
      continue;
    }
    const facts = matterArrivalFactsOf(m, unitList, refOf);
    if (facts) {
      items.push({ facts, matter: m });
    }
  }
  return { items, out };
}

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

/** Splits unqueued observer news into leased `matter.woke` wakes, answerer hand-offs, and matters to mark offered. */
function classifyArrivalNews(
  desk: Desk,
  fresh: readonly { facts: ArrivalFacts; matter: Matter }[],
  wrote: Pick<SourceEvent, "at" | "fromMe" | "id">[][],
  opts: {
    isOwnerHolding: (id: string | null | undefined) => boolean;
    matterNow: (id: string) => string;
    now: Date;
  }
) {
  const answererFacts: ArrivalFacts[] = [];
  const toMarkOffered: Matter[] = [];
  const newsWakes: MatterWake[] = [];
  const answerer = asksAnswererOf();
  const { ownPromiseWaitHours } = readPreferences();

  for (const [i, { facts: f, matter: m }] of fresh.entries()) {
    const events = wrote[i] ?? [];
    if (hasAnsweredOf(events, f)) {
      toMarkOffered.push(m);
      continue;
    }
    if (
      isOwnPromiseWaitingOf(events, f, opts.now, ownPromiseWaitHours) ||
      opts.isOwnerHolding(m.id)
    ) {
      continue;
    }
    toMarkOffered.push(m);
    if (leasedAssignmentOf(desk.db, m.id, opts.matterNow)) {
      newsWakes.push({
        at: f.at,
        eventId: `${m.id}:news:${f.id}`,
        matter: m.id,
        source: {
          at: f.at,
          channel: f.source,
          sourceRef: sourceRefOf(f.source, f.id),
        },
        why: "news",
      });
    } else if (answerer) {
      answererFacts.push(f);
    }
  }
  return { answererFacts, newsWakes, toMarkOffered };
}

/**
 * The desk's single wake poll (`matter.woke`):
 * 1. Routes watch wakes (`watch` matches and `until` expiries from `host/matter-waits.ts`) to each matter's leased
 *    worker (`matter_work`).
 * 2. Routes observer-attached news to leased workers as facts-only `matter.woke` (`why: "news"`), respecting
 *    `ownerHoldsSince` / `control === "owner"`, `out` mode, chat replies, and his `ownPromiseWaitHours`.
 * Unleased matters are never auto-assigned to a Personal agent: if `asksAnswererOf()` is set, unleased news goes to
 * `answerer_event`; otherwise the matter is marked offered and stays eligible for `handOutNext` (`WORKING_AT_ONCE`).
 */
export async function pollMatterWakes(
  desk: Desk,
  readPeopleNow: ReadPeople,
  o: {
    isOwnerHolding?: (id: string | null | undefined) => boolean;
    matterFile?: string;
    matterNow?: (id: string) => string;
    now?: Date;
    /** The chat sources read for his answers (default: the enabled ones). */
    sources?: Descriptor[];
    storedMatters?: Matter[];
    units?: Unit[];
    waitsCursorFile?: string;
    /** Explicit watch wakes (tests); default reads `host/matter-waits.ts`'s persisted wakes. */
    wakes?: MatterWake[];
  } = {}
) {
  const now = o.now ?? clock();
  const isOwnerHolding = o.isOwnerHolding ?? readIsOwnerHolding();
  const matterNow = o.matterNow ?? readMatterNow();
  const watchWakes = o.wakes ?? readMatterWakes(o.waitsCursorFile, now);
  if (watchWakes.length > 0) {
    routeMatterWakes(desk, watchWakes, { isOwnerHolding, matterNow });
  }

  const since = new Date(now.getTime() - LOOK_BACK).toISOString();
  const people = await readPeopleNow();
  const { items, out } = loadArrivalNews(o, since, now, people.refOf);
  const matterFile = o.matterFile ?? MATTER_LOG;
  const markMatterOffered = (m: Matter) =>
    appendMatter(markOffered(m, now.toISOString()), matterFile, "code");

  for (const m of out) {
    markMatterOffered(m);
  }
  if (items.length === 0) {
    return;
  }

  const alreadySeen = new Set(
    desk.db
      .query<{ event_id: string }, string[]>(
        "select event_id from event where event_id in (select value from json_each(?1)) union select event_id from answerer_event where event_id in (select value from json_each(?1))"
      )
      .all(JSON.stringify(items.map((x) => x.facts.id)))
      .map((r) => r.event_id)
  );
  const fresh = items.filter((item) => {
    if (alreadySeen.has(item.facts.id)) {
      markMatterOffered(item.matter);
      return false;
    }
    return true;
  });
  if (fresh.length === 0) {
    return;
  }

  const wrote = answersOf(
    fresh.map((x) => x.facts),
    o.sources
  );
  const { answererFacts, newsWakes, toMarkOffered } = classifyArrivalNews(
    desk,
    fresh,
    wrote,
    { isOwnerHolding, matterNow, now }
  );
  if (newsWakes.length > 0) {
    routeMatterWakes(desk, newsWakes, { isOwnerHolding, matterNow });
  }
  if (answererFacts.length > 0) {
    handToAnswerer(desk, answererFacts);
  }
  for (const m of toMarkOffered) {
    markMatterOffered(m);
  }
}

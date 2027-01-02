import { z } from "zod";

import { shortMatterTitleOf } from "../../agent-service-reads/agent-label";
import {
  agentHasEventId,
  assignmentHasEventId,
  isSourceQueuedFor,
  isSourceToldTo,
  matterHasEventId,
  seenEventIdsOf,
} from "../../agent-service-reads/agent-reads";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import {
  activeAssignmentOfMatter,
  isMatterPausedOnStoppedAgent,
} from "../../agent-service-reads/matter-wake-reads";
import {
  listeningAssignments,
  requestedWaitSince,
} from "../../agent-service-reads/requested-work";
import { clock, daysBefore, HOUR } from "../../core/clock";
import {
  initiativeSince,
  isAgentRepliesOn,
  requestedWorkSince,
} from "../../core/settings";
import { lap } from "../../core/trace";
import { SEEN_FOR } from "../../events/event-channels";
import type { ArrivalFacts } from "../../events/events";
import type { MatterWake } from "../../host/matters/matter-waits";
import { MATTER_WOKE, readMatterWakes } from "../../host/matters/matter-waits";
import { cursorAt } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { GateMatter } from "../../memory/matters/matter-delivery";
import {
  deliveredHoldsOf,
  hasChangedSinceShown,
  readGateMatters,
  recordMatterDelivered,
  sourceVersionsOfMatter,
} from "../../memory/matters/matter-delivery";
import {
  isStandingAskOf,
  readFirstDirectAt,
  readIsOwnerHolding,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readScopeOfMatter } from "../../memory/matters/matter-scope";
import {
  isMatterAuthorizedForUnattendedWork,
  matterChatOfNow,
} from "../../memory/matters/matter-subject";
import { wroteSince } from "../../memory/owner-requests/requests-for-owner";
import type {
  People,
  StoredWriting,
  WakingSender,
} from "../../memory/people/read-people";
import { withWakingSenders } from "../../memory/people/read-people";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { localDate } from "../../memory/time/zone-store";
import { readUnitDays } from "../../memory/units/units";
import type { MatterNow } from "../../records/matter-event";
import {
  activeWaitsOfMatter,
  sourcesOfMatter,
} from "../../records/matter-event";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import {
  isAskedReplyOf,
  isUnaskedReplyAssignmentOf,
} from "../assignments/reply-assignment";
import { readWorkerBrief } from "../assignments/role-agents";
import type { AgentService } from "../store/agent-service-writes";
import {
  queue,
  runAgentServiceTransaction,
  saveCursor,
} from "../store/agent-service-writes";
import { claimStandingWorkerForMatter } from "../store/agent-session-writes";
import type { ReadPeople } from "./event-queue";

// Unified matter wake router (#2443, C2): routes facts-only `matter.woke` wakes from the single watch loop
// (`host/matters/matter-waits.ts`: non-ending watch match or `until` expiry) and from observer-attached news to the worker
// holding that matter's assignment (or claims one via `selectWorkerOf`). Respects `control === "owner"` and never emits
// message words; unleased matters stay eligible for cheap re-read.

/** How many hours of units each poll reads to place an arrival's chat. */
const LOOK_BACK = 12 * HOUR;

/** How long a wake on his own promise waits for him to do it himself. */
const OWN_PROMISE_WAIT = 3 * HOUR;
const isInOwnPromiseWait = (f: Pick<ArrivalFacts, "at">, now: Date) =>
  now.getTime() < Date.parse(f.at) + OWN_PROMISE_WAIT;

/**
 * Whether an arrival is his own commitment, its newest line his, still within
 * `OWN_PROMISE_WAIT` of its confirm at `now`: its wake waits for a later poll, as he may still be doing it
 * himself, with context an agent lacks (life#785).
 */
export const isOwnPromiseWaitingOf = (
  events: Pick<SourceEvent, "fromMe" | "id">[],
  f: Pick<ArrivalFacts, "at" | "id">,
  now: Date
) =>
  events.find((e) => e.id === f.id)?.fromMe === true &&
  isInOwnPromiseWait(f, now);

/** Facts-only arrival projection from a `Matter` (never passes message words into Agent service wakes). */
export function matterArrivalFactsOf(
  m: MatterNow,
  units: readonly Unit[],
  refOf: (ref: string) => string
): ArrivalFacts | undefined {
  const found = matterChatOfNow(m, units, refOf);
  return (
    found && {
      at: found.at,
      chat: found.chat,
      id: found.id,
      people: [...found.people],
      ref: found.ref,
      source: found.source ?? "agent",
    }
  );
}

/**
 * Routes facts-only `MatterWake`s from the single watch loop (`host/matters/matter-waits.ts`) to the active worker holding each
 * matter's `matter_work` lease (`matter.woke`): skips owner-held matters, deduplicates watch matches already heard by
 * the agent's own wait (`#2060`), and leaves unleased matters for cheap observer re-read.
 */
const rawWatchEventIdOf = (w: MatterWake) => {
  const ref = w.why === "watch" ? w.source?.sourceRef : undefined;
  if (ref === undefined) {
    return undefined;
  }
  const pipe = ref.lastIndexOf("|");
  return pipe !== -1 ? ref.slice(pipe + 1) : undefined;
};

/** `read`, kept by id for one pass: every wake no agent took comes back each pass, many to a matter. */
const readOncePerId = <T>(read: (id: string) => T) => {
  const kept = new Map<string, { value: T }>();
  return {
    forget: (id: string) => kept.delete(id),
    of: (id: string): T => {
      const answer = kept.get(id) ?? { value: read(id) };
      kept.set(id, answer);
      return answer.value;
    },
  };
};

const isListeningFor = (
  db: AgentService["db"],
  s: AssignmentRow,
  w: MatterWake,
  matter: MatterNow | null | undefined
): boolean => {
  const since = requestedWorkSince();
  if (since === undefined || (matter && isStandingAskOf(matter, w))) {
    return true;
  }
  const wakeAt = Date.parse(w.source?.at ?? w.until ?? w.at);
  if (matter && isAskedReplyOf(matter) && wakeAt >= Date.parse(since)) {
    return true;
  }
  const start = requestedWaitSince(db, s, since);
  return start !== undefined && wakeAt >= Date.parse(start);
};

const isAuthorizedForClaim = (
  matter: MatterNow,
  w: MatterWake,
  people?: Pick<People, "isKnownToHim" | "isKnownWriter">
): boolean => {
  const since = requestedWorkSince();
  const cutoff = since === undefined ? undefined : Date.parse(since);
  const wakeAt = Date.parse(w.source?.at ?? w.until ?? w.at);
  if (isReplyMatterKeyOf(matter.matterKey)) {
    // His standing ask ("Draft my replies") covers new messages since requests-only began, not a backlog.
    // Unknown senders are judged by the observer and run read-only (`readAssignmentPower`, set on the turn as it is claimed).
    return isAskedReplyOf(matter) && (cutoff === undefined || wakeAt >= cutoff);
  }
  // His `direct` on who wrote is his ask, whoever else the matter names.
  if (isStandingAskOf(matter, w)) {
    return true;
  }
  const isAllowed = people
    ? isMatterAuthorizedForUnattendedWork(matter, people)
    : matter.origin !== "inferred";
  if (!isAllowed) {
    return false;
  }
  if (cutoff === undefined) {
    return true;
  }
  const openedAt = Date.parse(matter.openedAt ?? matter.lastEventAt);
  return (
    w.why !== "news" &&
    matter.origin !== "inferred" &&
    openedAt >= cutoff &&
    wakeAt >= cutoff
  );
};

/**
 * Subject-based claim for an unleased eligible Matter wake: verifies the Matter is open, not owner-held, not parked,
 * passes the trust boundary (SECURITY.md, "Agents": `isMatterAuthorizedForUnattendedWork`; a reply matter he asked for by
 * Draft my replies instead, read-only for an unknown sender; or his standing ask, `isStandingAskOf`), and honors `requestedWorkSince`
 * before claiming a worker (`selectWorkerOf`: active last worker, single project owner, or a new worker named after the matter).
 * Runs inside the caller's transaction without opening a second one.
 */
const claimUnassignedMatter = (
  agentService: AgentService,
  w: MatterWake,
  canonical: string,
  opts: {
    isPaused: (canonical: string) => boolean;
    matterOf: (canonical: string) => MatterNow | null | undefined;
    people?: Pick<People, "isKnownToHim" | "isKnownWriter">;
  }
): AssignmentRow | undefined => {
  const matter = opts.matterOf(canonical);
  if (
    !(matter && isOpenMatter(matter)) ||
    opts.isPaused(canonical) ||
    matter.control === "owner" ||
    !isAuthorizedForClaim(matter, w, opts.people)
  ) {
    return undefined;
  }
  const scope = readScopeOfMatter(canonical);
  const claimed = claimStandingWorkerForMatter(agentService.db, canonical, {
    name: shortMatterTitleOf(matter.title) || undefined,
    openedBy: matter.origin === "inferred" ? "agent_service" : "owner",
    projects: matter.projects,
    scope,
    workerBrief: readWorkerBrief,
  });
  return claimed
    ? (assignmentOf(agentService.db, claimed.assignmentId) ?? undefined)
    : undefined;
};

const isWakeStillActive = (
  w: MatterWake,
  stored: MatterNow | null | undefined
): boolean => {
  if (stored === null) {
    return true;
  }
  if (
    stored === undefined ||
    !isOpenMatter(stored) ||
    stored.control === "owner"
  ) {
    return false;
  }
  if (w.why !== "until" && w.why !== "watch") {
    return true;
  }
  const active = activeWaitsOfMatter(stored);
  const found = active.find(([key]) => key === (w.waitId ?? "default"))?.[1];
  return (
    found !== undefined &&
    (w.why !== "until" ||
      found.until === w.until ||
      (found.schedule !== undefined && found.firedUntil === w.until))
  );
};

const isFreshWake = (w: MatterWake, start: string): boolean => {
  const at = w.why === "until" ? w.until : w.source?.at;
  if (at === undefined) {
    return false;
  }
  // Day-only payments are represented as midnight UTC by the watcher.
  if (w.source?.channel === "payments" && at.endsWith("T00:00:00.000Z")) {
    return at.slice(0, 10) > localDate(start);
  }
  return Date.parse(at) >= Date.parse(start);
};

export function routeMatterWakes(
  agentService: AgentService,
  wakes: readonly MatterWake[],
  opts: {
    isOwnerHolding?: (id: string | null | undefined) => boolean;
    matterFile?: string;
    matterNow?: (id: string) => string;
    people?: Pick<People, "isKnownToHim" | "isKnownWriter">;
  } = {}
) {
  const isOwnerHolding = opts.isOwnerHolding ?? readIsOwnerHolding();
  const matterNow = opts.matterNow ?? readMergedInto();
  const start = initiativeSince();
  const eligible =
    start === undefined ? wakes : wakes.filter((w) => isFreshWake(w, start));
  const queued: MatterWake[] = [];
  const unleased: MatterWake[] = [];
  const { db } = agentService;
  const matters = readOncePerId((id) =>
    readMatterById(id, deletionsNow(), opts.matterFile)
  );
  const assignments = readOncePerId((id) =>
    activeAssignmentOfMatter(db, id, matterNow)
  );
  const paused = readOncePerId((id) =>
    isMatterPausedOnStoppedAgent(db, id, matterNow)
  );
  const unaskedReplies = readOncePerId((id) => {
    const s = assignments.of(id);
    return s !== undefined && isUnaskedReplyAssignmentOf(s);
  });
  runAgentServiceTransaction(agentService.db, () => {
    const toQueue: {
      assignment: string;
      eventId: string;
      payload: Omit<MatterWake, "eventId">;
    }[] = [];
    for (const w of eligible) {
      const canonical = matterNow(w.matter);
      if (
        isOwnerHolding(w.matter) ||
        !isWakeStillActive(w, matters.of(canonical))
      ) {
        continue;
      }
      let s = assignments.of(canonical);
      let isFreshlyClaimed = false;
      // A wake its matter already heard claims no one: `queue` would refuse it, leaving an empty first turn each tick.
      if (!s && seenEventIdsOf(agentService.db, [w.eventId]).size > 0) {
        queued.push(w); // heard counts as delivered (`routeArrivalNews`)
        continue;
      }
      if (!s) {
        s = claimUnassignedMatter(agentService, w, canonical, {
          isPaused: paused.of,
          matterOf: matters.of,
          people: opts.people,
        });
        isFreshlyClaimed = s !== undefined;
        if (isFreshlyClaimed) {
          assignments.forget(canonical);
        }
      }
      if (!s) {
        unleased.push(w);
        continue;
      }
      const rawId = rawWatchEventIdOf(w);
      if (
        !(
          isFreshlyClaimed ||
          isListeningFor(agentService.db, s, w, matters.of(canonical))
        ) ||
        unaskedReplies.of(canonical) ||
        // A fresh claim always takes its wake: heard elsewhere, it would leave an empty first turn.
        (!isFreshlyClaimed &&
          rawId !== undefined &&
          rawId !== "" &&
          agentHasEventId(agentService.db, s.agent_id, rawId))
      ) {
        continue;
      }
      const { eventId, ...payload } = w;
      toQueue.push({ assignment: s.id, eventId, payload });
      queued.push(w);
    }
    queue(agentService.db, MATTER_WOKE, toQueue);
  });
  return { queued, unleased };
}

/**
 * What was written in each arrival's chat from an hour before its confirm (its lines were read minutes before it), or
 * nothing for one whose source can't be read now (`wroteSince`). Non-chat items (`chat === ""`) skip `wroteSince`,
 * and so does an arrival past `OWN_PROMISE_WAIT`: only that wait reads this, and news no agent took comes back every
 * poll, so an old one would read its whole channel since then each time.
 */
function answersOf(facts: ArrivalFacts[], now: Date, sources?: Descriptor[]) {
  const chatIndices: number[] = [];
  const chatFacts: ArrivalFacts[] = [];
  for (const [i, f] of facts.entries()) {
    if (!(f.chat && isInOwnPromiseWait(f, now))) {
      continue;
    }
    chatIndices.push(i);
    chatFacts.push(f);
  }
  const out: Pick<SourceEvent, "at" | "fromMe" | "id">[][] = facts.map(
    () => []
  );
  if (chatFacts.length === 0) {
    return out;
  }
  const reads = wroteSince(
    chatFacts.map((f) => ({
      draft: { channel: f.source, chat: f.chat },
      since: cursorAt(new Date(Date.parse(f.at) - HOUR)),
    })),
    ...(sources ? [sources] : [])
  );
  for (const [j, idx] of chatIndices.entries()) {
    out[idx] = reads[j] ?? [];
  }
  return out;
}

/** Whether news of matter `m` may wake anyone now: open, not in his own hands, no Later or snooze pending. */
const isWakeable = (m: GateMatter): boolean => {
  if (!isOpenMatter(m) || m.control === "owner") {
    return false;
  }
  const holds = deliveredHoldsOf(m, m.delivered);
  return holds.deferredAt === undefined && holds.snoozedUntil === undefined;
};

const isFreshObserverNews = (m: GateMatter): boolean => {
  if (!isWakeable(m)) {
    return false;
  }
  const { shown } = deliveredHoldsOf(m, m.delivered);
  return (
    shown === undefined ||
    hasChangedSinceShown(m) ||
    shown.versions !== sourceVersionsOfMatter(m)
  );
};

/** Loads open matters with fresh observer news (independent of phone-interruption presentation gates). */
function loadArrivalNews(
  o: {
    units?: Unit[];
  },
  matters: readonly GateMatter[],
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
  const unitList = o.units ?? readUnitDays([...new Set(days)]);
  lap("units", unitList.length);
  const offerable = matters.filter(isFreshObserverNews);
  const start = initiativeSince();
  const items: { facts: ArrivalFacts; matter: MatterNow }[] = [];
  for (const m of offerable) {
    const facts = matterArrivalFactsOf(m, unitList, refOf);
    if (
      start !== undefined &&
      (!facts || Date.parse(facts.at) < Date.parse(start))
    ) {
      continue;
    }
    if (facts) {
      items.push({ facts, matter: m });
    }
  }
  return items;
}

/** One matter's fresh news: where its newest source came from and, under his `direct`, who sent it. */
interface ArrivalNews {
  facts: ArrivalFacts;
  matter: MatterNow;
  sent?: WakingSender | undefined;
}

/** News `x` as its matter's facts-only wake, its known sender stamped for the synchronous gates (`isStandingAskOf`). */
const newsWakeOf = ({
  facts: f,
  matter: m,
  sent,
}: ArrivalNews): MatterWake => ({
  at: f.at,
  eventId: `${m.id}:news:${f.id}`,
  matter: m.id,
  source: {
    at: f.at,
    channel: f.source,
    sourceRef: f.ref,
    ...sent,
  },
  why: "news",
});

/** Each agent service store's messages already opened for their sender, so no poll opens one twice (`readStandingNews`). */
const openedWritings = new WeakMap<
  AgentService["db"],
  Map<string, StoredWriting>
>();

/**
 * His standing asks (`isStandingAskOf`) among `matters` that no assignment heard yet: every source of theirs, not only
 * the newest, so his own "ok" or anyone's line screened with an ask never hides it. An ask is new by its own news id,
 * never by a delivery mark or a material change: Life having shown him the matter says nothing of its worker, and nor
 * does another assignment's wait having heard the message.
 */
function readStandingNews(
  db: AgentService["db"],
  matters: readonly MatterNow[],
  people: People
): ArrivalNews[] {
  const requested = requestedWorkSince();
  const directAt = readFirstDirectAt();
  if (requested === undefined || directAt === undefined) {
    return [];
  }
  const since = Math.max(directAt, Date.parse(requested));
  const recent = matters
    .filter((m) => !isReplyMatterKeyOf(m.matterKey))
    .flatMap((matter) =>
      sourcesOfMatter(matter)
        .filter((source) => Date.parse(source.at) >= since)
        .flatMap((source) => {
          const facts = matterArrivalFactsOf(
            { ...matter, primary: source, sources: [source] },
            [],
            people.refOf
          );
          return facts ? [{ facts, matter }] : [];
        })
    );
  const seen = seenEventIdsOf(
    db,
    recent.map((x) => newsWakeOf(x).eventId)
  );
  const opened = openedWritings.get(db);
  const kept = new Map(
    recent.flatMap(({ facts: { ref } }) => {
      const w = opened?.get(ref);
      return w ? [[ref, w] as const] : [];
    })
  );
  openedWritings.set(db, kept);
  return withWakingSenders(
    people,
    (senderOfRef) =>
      recent.flatMap((x) => {
        if (seen.has(newsWakeOf(x).eventId)) {
          return [];
        }
        const news = { ...x, sent: senderOfRef(x.facts.ref) };
        if (!isStandingAskOf(x.matter, newsWakeOf(news))) {
          return [];
        }
        // One wake a message: the matter's own watch may have told its worker of this one already.
        const own = activeAssignmentOfMatter(db, x.matter.id);
        return own && isSourceToldTo(db, own.id, x.facts.ref) ? [] : [news];
      }),
    kept
  );
}

/** `news` with each one's sender when his `direct` could hold on it, for the synchronous gates (`readIsDirect`). */
function withSenders(
  news: readonly ArrivalNews[],
  people: People
): ArrivalNews[] {
  const directAt = readFirstDirectAt();
  return withWakingSenders(people, (senderOfRef) =>
    news.map((x) =>
      directAt === undefined || Date.parse(x.facts.at) < directAt
        ? x
        : { ...x, sent: senderOfRef(x.facts.ref) }
    )
  );
}

/** Builds facts-only `matter.woke` news wakes for eligible fresh observer news without dropping quiet work or assuming an owner reply settles every question. */
function classifyArrivalNews(
  fresh: readonly ArrivalNews[],
  wrote: Pick<SourceEvent, "at" | "fromMe" | "id">[][],
  opts: {
    isOwnerHolding: (id: string | null | undefined) => boolean;
    now: Date;
  }
) {
  const newsWakes: MatterWake[] = [];

  for (const [i, news] of fresh.entries()) {
    const { facts: f, matter: m } = news;
    const events = wrote[i] ?? [];
    if (
      isOwnPromiseWaitingOf(events, f, opts.now) ||
      opts.isOwnerHolding(m.id)
    ) {
      continue;
    }
    newsWakes.push(newsWakeOf(news));
  }
  return newsWakes;
}

const UNLEASED_WATCH_WAKES = "unleased_watch_wakes";
const MAX_UNLEASED_WATCH_WAKES = 256;

const isWithinUnleasedRetention = (w: MatterWake, now: Date): boolean => {
  const at = Date.parse(w.at);
  return Number.isFinite(at) && now.getTime() - at < SEEN_FOR;
};

const MatterWakeSchema: z.ZodType<MatterWake> = z.object({
  at: z.string(),
  eventId: z.string(),
  fallbackReason: z.string().optional(),
  matter: z.string(),
  source: z
    .object({
      at: z.string(),
      channel: z.string().optional(),
      chat: z.string().optional(),
      sender: z.string().optional(),
      sourceRef: z.string(),
    })
    .optional(),
  until: z.string().optional(),
  waitId: z.string().optional(),
  why: z.enum(["news", "until", "watch"]),
});

const readUnleasedWatchWakes = (db: AgentService["db"]): MatterWake[] => {
  const raw = readCursor(db, UNLEASED_WATCH_WAKES);
  if (raw === null || raw === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = z.array(MatterWakeSchema).safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
};

/**
 * The agent service's single wake poll (`matter.woke`):
 * 1. Routes watch wakes (`watch` matches and `until` expiries from `host/matters/matter-waits.ts`) by durable Matter
 *    subject (reusing an active execution or claiming an eligible standing worker under `SECURITY.md` trust checks),
 *    retaining unleased watch wakes until a worker claims them or their watch/matter closes.
 * 2. Routes fresh observer-attached news through the same trust-checked claim path, independent of presentation gates
 *    (`shouldInterrupt`) and blanket `hasAnsweredOf` drops, retaining undelivered evidence when no worker is available.
 */
export async function pollMatterWakes(
  agentService: AgentService,
  readPeopleNow: ReadPeople,
  o: {
    isOwnerHolding?: (id: string | null | undefined) => boolean;
    matterFile?: string;
    matterNow?: (id: string) => string;
    now?: Date;
    /** The chat sources read for his answers (default: the enabled ones). */
    sources?: Descriptor[];
    storedMatters?: GateMatter[];
    units?: Unit[];
    waitsCursorFile?: string;
    /** Explicit watch wakes (tests); default reads `host/matters/matter-waits.ts`'s persisted wakes. */
    wakes?: MatterWake[];
  } = {}
) {
  const now = o.now ?? clock();
  const isOwnerHolding = o.isOwnerHolding ?? readIsOwnerHolding();
  const matterNow = o.matterNow ?? readMergedInto();
  const retainedRaw = readUnleasedWatchWakes(agentService.db);
  const retained = retainedRaw.filter((w) => isWithinUnleasedRetention(w, now));
  const incoming = o.wakes ?? readMatterWakes(o.waitsCursorFile, now);
  const byId = new Map<string, MatterWake>();
  for (const w of [...retained, ...incoming]) {
    if (isWithinUnleasedRetention(w, now) && !byId.has(w.eventId)) {
      byId.set(w.eventId, w);
    }
  }
  const watchWakes = [...byId.values()];
  lap("matter_wakes", watchWakes.length);
  if (watchWakes.length > 0) {
    const people = await readPeopleNow();
    const { unleased } = routeMatterWakes(agentService, watchWakes, {
      isOwnerHolding,
      matterFile: o.matterFile,
      matterNow,
      people,
    });
    const kept = unleased
      .filter((w) => isWithinUnleasedRetention(w, now))
      .slice(-MAX_UNLEASED_WATCH_WAKES);
    const next = kept.length > 0 ? JSON.stringify(kept) : null;
    if (next !== readCursor(agentService.db, UNLEASED_WATCH_WAKES)) {
      saveCursor(agentService.db, UNLEASED_WATCH_WAKES, next);
    }
    lap("route_matter_wakes", watchWakes.length);
  } else if (retainedRaw.length > 0) {
    saveCursor(agentService.db, UNLEASED_WATCH_WAKES, null);
  }

  const requested = requestedWorkSince();
  const isRequestsOnly = requested !== undefined;
  const isReplyAsked = isAgentRepliesOn();
  const listeningMatters = isRequestsOnly
    ? new Set(
        listeningAssignments(agentService.db).flatMap((s) =>
          s.matter_id === null ? [] : [matterNow(s.matter_id)]
        )
      )
    : undefined;
  const hasListening = (listeningMatters?.size ?? 0) > 0;
  if (
    isRequestsOnly &&
    !isReplyAsked &&
    !hasListening &&
    readFirstDirectAt() === undefined
  ) {
    return;
  }
  const since = new Date(now.getTime() - LOOK_BACK).toISOString();
  const people = await readPeopleNow();
  lap("people");
  const route = {
    isOwnerHolding,
    matterFile: o.matterFile,
    matterNow,
    people,
  };
  const matters = (
    o.storedMatters ??
    readGateMatters(deletionsNow(), people.refOf, o.matterFile ?? MATTER_LOG)
  ).filter(isWakeable);
  lap("matters", matters.length);
  // Requests-only lets through his standing asks (drafted replies, `direct`) and active requested matters with an explicit wait.
  const arrivals =
    isRequestsOnly && !isReplyAsked && !hasListening
      ? []
      : loadArrivalNews(o, matters, since, now, people.refOf);
  const filtered = isRequestsOnly
    ? arrivals.filter(
        (x) =>
          isAskedReplyOf(x.matter) ||
          listeningMatters?.has(matterNow(x.matter.id)) === true
      )
    : arrivals;
  const items = withSenders(filtered, people);
  lap("arrivals", items.length);
  const shown: MatterNow[] =
    items.length > 0
      ? routeArrivalNews(agentService, items, o.sources, now, route)
      : [];
  lap("route_arrivals", items.length);
  const asks = readStandingNews(agentService.db, matters, people);
  lap("standing_asks", asks.length);
  if (asks.length > 0) {
    const { queued } = routeMatterWakes(
      agentService,
      asks.map(newsWakeOf),
      route
    );
    const heard = new Set(queued.map((w) => w.matter));
    shown.push(...matters.filter((m) => heard.has(m.id)));
  }
  recordMatterDelivered(shown, now.toISOString(), o.matterFile ?? MATTER_LOG);
  lap("matters_delivered", shown.length);
}

/** Routes fresh arrival news through `routeMatterWakes`; marks only already-seen or actually-queued matters delivered so unclaimed evidence is retained. */
function routeArrivalNews(
  agentService: AgentService,
  items: readonly ArrivalNews[],
  sources: Descriptor[] | undefined,
  now: Date,
  route: {
    isOwnerHolding: (id: string | null | undefined) => boolean;
    matterFile?: string;
    matterNow: (id: string) => string;
    people?: Pick<People, "isKnownToHim" | "isKnownWriter">;
  }
) {
  const seenNews = seenEventIdsOf(
    agentService.db,
    items.map((x) => newsWakeOf(x).eventId)
  );
  // Deduplicate per matter (leased assignment or prior events on the same matter) so overlapping matters sharing one message all hear it without duplicate work.
  const isAlreadySeenFor = (item: ArrivalNews): boolean => {
    const newsId = newsWakeOf(item).eventId;
    const canonical = route.matterNow(item.matter.id);
    const active = activeAssignmentOfMatter(
      agentService.db,
      canonical,
      route.matterNow
    );
    if (active) {
      return (
        assignmentHasEventId(agentService.db, active.id, item.facts.id) ||
        assignmentHasEventId(agentService.db, active.id, newsId) ||
        isSourceToldTo(agentService.db, active.id, item.facts.ref) ||
        isSourceQueuedFor(agentService.db, active.id, item.facts.ref)
      );
    }
    return (
      seenNews.has(newsId) ||
      matterHasEventId(
        agentService.db,
        canonical,
        item.facts.id,
        route.matterNow
      )
    );
  };
  const seen = items.filter(isAlreadySeenFor);
  const fresh = items.filter((item) => !isAlreadySeenFor(item));
  if (fresh.length === 0) {
    return seen.map((item) => item.matter);
  }
  const wrote = answersOf(
    fresh.map((x) => x.facts),
    now,
    sources
  );
  const newsWakes = classifyArrivalNews(fresh, wrote, {
    isOwnerHolding: route.isOwnerHolding,
    now,
  });
  const routed =
    newsWakes.length > 0
      ? routeMatterWakes(agentService, newsWakes, route)
      : { queued: [], unleased: [] };
  const queuedMatters = new Set(routed.queued.map((w) => w.matter));
  return [
    ...seen.map((item) => item.matter),
    ...fresh
      .filter((item) => queuedMatters.has(item.matter.id))
      .map((item) => item.matter),
  ];
}

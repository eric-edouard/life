import {
  isSourceToldTo,
  seenEventIdsOf,
} from "../../agent-service-reads/agent-reads";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { daysBefore, HOUR } from "../../core/clock";
import { initiativeSince, requestedWorkSince } from "../../core/settings";
import { lap } from "../../core/trace";
import type { ArrivalFacts } from "../../events/events";
import type { MatterWake } from "../../host/matters/matter-waits";
import { cursorAt } from "../../memory/asks/draft";
import type { GateMatter } from "../../memory/matters/matter-delivery";
import {
  deliveredHoldsOf,
  hasChangedSinceShown,
  sourceVersionsOfMatter,
} from "../../memory/matters/matter-delivery";
import {
  isStandingAskOf,
  readFirstDirectAt,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { matterChatOfNow } from "../../memory/matters/matter-subject";
import { wroteSince } from "../../memory/owner-requests/requests-for-owner";
import type {
  People,
  StoredWriting,
  WakingSender,
} from "../../memory/people/read-people";
import { withWakingSenders } from "../../memory/people/read-people";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import { localDate } from "../../memory/time/zone-store";
import { readUnitDays } from "../../memory/units/units";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import type { AgentService } from "../store/agent-service-writes";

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

/** One matter's fresh news: where its newest source came from and, under his `direct`, who sent it. */
export interface ArrivalNews {
  facts: ArrivalFacts;
  matter: MatterNow;
  sent?: WakingSender | undefined;
}

/** News `x` as its matter's facts-only wake, its known sender stamped for the synchronous gates (`isStandingAskOf`). */
export const newsWakeOf = ({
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

/**
 * What was written in each arrival's chat from an hour before its confirm (its lines were read minutes before it), or
 * nothing for one whose source can't be read now (`wroteSince`). Non-chat items (`chat === ""`) skip `wroteSince`,
 * and so does an arrival past `OWN_PROMISE_WAIT`: only that wait reads this, and news no agent took comes back every
 * poll, so an old one would read its whole channel since then each time.
 */
export function answersOf(
  facts: ArrivalFacts[],
  now: Date,
  sources?: Descriptor[]
) {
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
export const isWakeable = (m: GateMatter): boolean => {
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
export function loadArrivalNews(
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
export function readStandingNews(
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
export function withSenders(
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
export function classifyArrivalNews(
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

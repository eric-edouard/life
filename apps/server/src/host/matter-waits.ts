import { join } from "node:path";
import { clock } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_STATE_DIR } from "../core/paths";
import { subjectOfMatter } from "../memory/attention-filter";
import { onWaitMatched } from "../memory/attention-state";
import {
  appendUnlessMoved,
  readAttentionMatters,
} from "../memory/attention-store";
import { MAX_PAGE } from "../memory/changes";
import { sourceRefOf } from "../memory/deletions";
import { attentionPolicyHash, attentionRulesNow } from "../memory/instructions";
import { ATTENTION_MATTERS } from "../memory/memory-files";
import { type People, readPeople } from "../memory/who";
import type { AttentionMatter, AttentionSource } from "../records/attention";
import { EVENT_CHANNELS, isOnOrAfter, SEEN_FOR } from "./event-channels";
import { type Matchable, matcherOf } from "./event-match";
import { messageMatchableOf, readMessageEvents } from "./events";

// A matter's evidence checks, run by code (plan step 3, docs/glossary.md "matter wait"): on the watcher's minute, the new
// messages and, while a wait names them, the event channels' events (payments, arrivals, conversations), each tested against every open matter's wait by the one matcher
// (`matcherOf`). A match ends the matter when its wait says so, else makes it due now for the observer to reread; no
// model call either way. Writes only `attention-matters.jsonl`, by its one single-line appender; nothing leaves the Mac.

const CURSOR = join(LIFE_STATE_DIR, "watch", "matter-waits.json");
/** What the watcher keeps: the message cursor, and each matter and event it matched (`seenKeyOf`) with when, since
 * the event channels are read again each beat over a look-back. */
interface Cursor {
  cursor: string | null;
  seen?: Record<string, string>;
}

/** A matter and an event it matched, kept so the same event never matches it again. */
export const seenKeyOf = (matterId: string, sourceRef: string) =>
  `${matterId} ${sourceRef}`;
/** The channel whose event settles one matter at most: one payment pays one thing. */
const PAYMENTS = "payments";

export interface Waiting {
  isMatch: (x: Matchable) => boolean;
  matter: AttentionMatter;
}

/** The open matters with a wait, each with its matcher: a filter naming no one Life knows matches nothing. */
export const waitingOf = (
  matters: readonly AttentionMatter[],
  people?: People
) =>
  matters.flatMap((matter): Waiting[] => {
    if (matter.state !== "open" && matter.state !== "offered") {
      return [];
    }
    // Matter waits (`memory-attention-observer`) omit `from_me` for incoming replies; keep incoming-only by default.
    const matchers = (matter.wait?.events ?? []).flatMap(
      (f) => matcherOf({ from_me: false, ...f }, people) ?? []
    );
    return matchers.length > 0
      ? [{ isMatch: (x) => matchers.some((m) => m(x)), matter }]
      : [];
  });

/** An event as a wait sees it: what a filter tests, the source it would cite, and when it happened (a payment booked
 * without an instant: its day alone, `when`). */
export interface WaitEvent {
  matchable: Matchable;
  source: AttentionSource;
  when?: { at?: string; day: string };
}

/**
 * The first event each waiting matter's wait matches, at or after its `since` (by day when the event has no instant),
 * in the events' order, never one it already matched (`seen`): one event per matter; a message may answer every
 * matter waiting on it, a payment settles one.
 * The one place a wait's `since` is tested. Pure.
 */
export function matchesOf(
  waiting: readonly Waiting[],
  events: readonly WaitEvent[],
  claimed: ReadonlySet<string> = new Set(),
  seen: ReadonlySet<string> = new Set()
) {
  const taken = new Set(claimed);
  const found = new Map<string, AttentionSource>();
  for (const e of events) {
    const isPayment = e.matchable.channel === PAYMENTS;
    for (const x of waiting) {
      if (isPayment && taken.has(e.source.sourceRef)) {
        break;
      }
      if (
        !(
          found.has(x.matter.id) ||
          seen.has(seenKeyOf(x.matter.id, e.source.sourceRef))
        ) &&
        isOnOrAfter(e.when ?? e.source, x.matter.wait?.since ?? "") &&
        x.isMatch(e.matchable)
      ) {
        found.set(x.matter.id, e.source);
        if (isPayment) {
          taken.add(e.source.sourceRef);
        }
      }
    }
  }
  return found;
}

const channelReadAt = new Map<string, number>();
let looking = false;

/**
 * The events of each event channel a wait names, at most once a beat, as a matter cites them (the event's id, the one
 * ref a deletion of it names: a payment's `payments:<id>`, a conversation's first turn).
 * A channel off or failing is skipped, a failure logged, so the messages still go on.
 */
async function readChannelsFor(
  waiting: readonly Waiting[],
  now: number,
  people: People,
  channels = EVENT_CHANNELS
): Promise<WaitEvent[]> {
  const filters = waiting.flatMap((w) => w.matter.wait?.events ?? []);
  const out: WaitEvent[] = [];
  for (const c of channels) {
    const naming = filters.filter((f) => f.channels?.includes(c.name));
    const last = channelReadAt.get(c.name) ?? Number.NEGATIVE_INFINITY;
    if (naming.length === 0 || now - last < c.beat || c.block()) {
      continue;
    }
    channelReadAt.set(c.name, now);
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one channel at a time, each read bounded by its own timeout
      const events = await c.read(now, naming, people);
      out.push(
        ...events.map(
          (e): WaitEvent => ({
            matchable: e.matchable,
            source: {
              at: e.at ?? `${e.day}T00:00:00.000Z`,
              channel: c.name,
              sourceRef: e.eventId,
            },
            when: { at: e.at, day: e.day },
          })
        )
      );
    } catch (error) {
      log("source.read", { ...errorOf(error), ok: false, what: c.name });
    }
  }
  return out;
}

/**
 * Appends each match's revision (`onWaitMatched`) and marks it in `seen`. A stale match (he acted on the matter
 * meanwhile) stays unseen, its page read again: the next minute matches it on the matter as it stands. Whether any was.
 */
export function recordWaitMatches(
  matched: ReadonlyMap<string, AttentionSource>,
  waiting: readonly Waiting[],
  seen: Record<string, string>,
  now: Date,
  file = ATTENTION_MATTERS
) {
  const at = now.toISOString();
  const rules = attentionRulesNow(now);
  let isStale = false;
  for (const [id, source] of matched) {
    const m = waiting.find((w) => w.matter.id === id)?.matter;
    const next =
      m &&
      onWaitMatched(m, source, {
        at,
        policyHash: attentionPolicyHash(subjectOfMatter(m), rules),
      });
    if (next && !appendUnlessMoved(next, file)) {
      isStale = true;
      continue;
    }
    seen[seenKeyOf(id, source.sourceRef)] = at;
    if (next) {
      log("matter.wait_matched", {
        ended: next.state !== "open" && next.state !== "offered",
        matter: id,
      });
    }
  }
  return isStale;
}

/**
 * The watcher's minute for matter waits: one at a time; with no open matter waiting, nothing is read and the message
 * cursor starts again at now. Each match is one revision (`onWaitMatched`).
 */
export async function lookForMatterWaits(now = clock()) {
  if (looking) {
    return;
  }
  looking = true;
  try {
    const matters = readAttentionMatters();
    const people = await readPeople();
    const waiting = waitingOf(
      matters.filter((m) => m.wait),
      people
    );
    const kept = readJson<Cursor>(CURSOR);
    const seen = Object.fromEntries(
      Object.entries(kept?.seen ?? {}).filter(
        ([, when]) => now.getTime() - Date.parse(when) < SEEN_FOR
      )
    );
    if (waiting.length === 0) {
      writeJson(CURSOR, { cursor: null, seen } satisfies Cursor);
      return;
    }
    const read = await readMessageEvents(
      kept?.cursor ?? null,
      MAX_PAGE,
      people,
      (m, e) => ({
        matchable: messageMatchableOf(m, e, people),
        source: {
          at: m.at,
          channel: m.source,
          sourceRef: sourceRefOf(m.source, m.id),
        },
      })
    );
    const claimed = new Set(matters.flatMap((m) => m.closingRefs ?? []));
    const events = [
      ...read.items,
      ...(await readChannelsFor(waiting, now.getTime(), people)),
    ];
    const matched = matchesOf(
      waiting,
      events,
      claimed,
      new Set(Object.keys(seen))
    );
    const isStale = recordWaitMatches(matched, waiting, seen, now);
    writeJson(CURSOR, {
      cursor: isStale ? (kept?.cursor ?? null) : read.cursor,
      seen,
    } satisfies Cursor);
  } finally {
    looking = false;
  }
}

/** `lookForMatterWaits` with its failure logged, never thrown: the watcher's minute goes on. */
export const lookForMatterWaitsLogged = () =>
  lookForMatterWaits().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.matter-waits" })
  );

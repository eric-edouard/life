import { HOUR, SECOND } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import type { CallNotice } from "../shared/networks";

const callKey = (event: SourceEvent, notice: CallNotice) =>
  `${event.chat}|${notice.video}`;

// A bridge's notices have no call id. A start expires after half a day.
export const CALL_CONTEXT = 12 * HOUR;

type PhoneCall = NonNullable<SourceEvent["phoneCall"]>;
interface CallOutcome {
  at: number;
  atIso: string;
  ended: boolean;
}
interface CallStart {
  at: number;
  call: PhoneCall;
  fromMe: boolean;
  matchedBy?: CallOutcome;
}
interface CallPool {
  outcomes: CallOutcome[];
  starts: CallStart[];
}

const matchesStart = (start: CallStart, outcome: CallOutcome) =>
  outcome.at >= start.at &&
  outcome.at - start.at < CALL_CONTEXT &&
  (outcome.ended || !start.fromMe);

/** Incremental augmenting-path match; mutates `matchedBy` only when a full matching exists. */
function augment(
  starts: CallStart[],
  outcome: CallOutcome,
  seen: Set<CallStart>
): boolean {
  for (let i = starts.length - 1; i >= 0; i -= 1) {
    const start = starts[i];
    if (!start) {
      continue;
    }
    if (outcome.at - start.at >= CALL_CONTEXT) {
      break;
    }
    if (seen.has(start) || !matchesStart(start, outcome)) {
      continue;
    }
    seen.add(start);
    if (!start.matchedBy || augment(starts, start.matchedBy, seen)) {
      start.matchedBy = outcome;
      return true;
    }
  }
  return false;
}

/** Pair one end or miss against `pool`, assigning duration only when the match is uniquely isolated. */
function applyOutcome(
  open: Map<string, CallPool>,
  key: string,
  pool: CallPool | undefined,
  outcome: CallOutcome
): boolean {
  if (!pool) {
    return false;
  }
  const eligible = pool.starts.filter((s) => matchesStart(s, outcome));
  if (eligible.length === 0) {
    return false;
  }
  const [sole] = eligible;
  if (
    eligible.length === 1 &&
    sole !== undefined &&
    !pool.outcomes.some((o) => matchesStart(sole, o))
  ) {
    sole.call.seconds = outcome.ended
      ? Math.max(1, Math.round((outcome.at - sole.at) / SECOND))
      : 0;
    if (outcome.ended && outcome.at > sole.at) {
      sole.call.until = outcome.atIso;
    }
    const remaining = pool.starts.filter((s) => s !== sole);
    if (remaining.length > pool.outcomes.length) {
      open.set(key, { outcomes: pool.outcomes, starts: remaining });
    } else {
      open.delete(key);
    }
    return true;
  }
  if (!augment(pool.starts, outcome, new Set())) {
    return false;
  }
  pool.outcomes.push(outcome);
  if (pool.outcomes.length === pool.starts.length) {
    open.delete(key);
  }
  return true;
}

function recordStart(
  open: Map<string, CallPool>,
  key: string,
  start: CallStart
) {
  const current = open.get(key);
  if (!current) {
    open.set(key, { outcomes: [], starts: [start] });
    return;
  }
  const prior =
    current.outcomes.length === 0
      ? current.starts.filter((s) => start.at - s.at < CALL_CONTEXT)
      : current.starts;
  open.set(key, { outcomes: current.outcomes, starts: [...prior, start] });
}

/** Consume one slot per outcome. Calls without IDs keep unknown times whenever starts compete. */
export function withCalls(
  events: SourceEvent[],
  notices: Map<string, CallNotice>
) {
  const open = new Map<string, CallPool>();
  return events.flatMap((e) => {
    const c = notices.get(e.id);
    if (!c) {
      return [e];
    }
    const key = callKey(e, c);
    const at = Date.parse(e.at);
    let pool = open.get(key);
    if (pool?.starts.every((start) => at - start.at >= CALL_CONTEXT) === true) {
      open.delete(key);
      pool = undefined;
    }
    if (
      (c.ends === true || c.missed === true) &&
      (applyOutcome(open, key, pool, {
        at,
        atIso: e.at,
        ended: c.ends === true,
      }) ||
        c.ends === true)
    ) {
      return [];
    }
    const phoneCall: PhoneCall =
      c.seconds === undefined
        ? { video: c.video }
        : { seconds: c.seconds, video: c.video };
    if (c.seconds === undefined) {
      recordStart(open, key, { at, call: phoneCall, fromMe: e.fromMe });
    }
    return [{ ...e, phoneCall }];
  });
}

function neededCallHistory(
  events: SourceEvent[],
  notices: ReadonlyMap<string, CallNotice>,
  within: (e: SourceEvent) => boolean
) {
  const first = new Map<string, { at: number; chat: string }>();
  const needed = new Set<string>();
  for (const event of events) {
    const notice = notices.get(event.id);
    if (!notice || (notice.seconds !== undefined && notice.seconds > 0)) {
      continue;
    }
    const key = callKey(event, notice);
    if (!first.has(key)) {
      first.set(key, { at: Date.parse(event.at), chat: event.chat });
    }
    if (within(event)) {
      needed.add(key);
    }
  }

  return new Map([...first].filter(([key]) => needed.has(key)));
}

/** One earlier notice: it extends its open chain, or closes the chain when the gap is a full context. */
function extendChain(
  event: SourceEvent,
  notices: ReadonlyMap<string, CallNotice>,
  open: Map<string, { at: number; chat: string }>,
  keep: (event: SourceEvent) => void
) {
  const notice = notices.get(event.id);
  const head = notice && open.get(callKey(event, notice));
  if (!(notice && head)) {
    return;
  }
  const at = Date.parse(event.at);
  if (head.at - at >= CALL_CONTEXT) {
    open.delete(callKey(event, notice));
  } else {
    keep(event);
    head.at = at;
  }
}

/** A full gap resets a room and call kind. Keep looking back only for chains that cross the first read edge. */
export function earlierCallNotices(
  events: SourceEvent[],
  notices: ReadonlyMap<string, CallNotice>,
  within: (e: SourceEvent) => boolean,
  start: number,
  read: (from: Date, until: Date, chats: string[]) => SourceEvent[]
) {
  const earlier: SourceEvent[] = [];
  const alreadyRead = new Set(events.map((e) => e.id));
  const open = neededCallHistory(events, notices, within);
  let edge = start;
  while (open.size) {
    for (const [key, event] of open) {
      if (event.at - edge >= CALL_CONTEXT) {
        open.delete(key);
      }
    }
    if (!open.size) {
      break;
    }
    const lower = edge - CALL_CONTEXT;
    const chats = [...new Set([...open.values()].map((event) => event.chat))];
    for (const event of read(
      new Date(lower),
      new Date(edge),
      chats
    ).toReversed()) {
      extendChain(event, notices, open, (e) => {
        // A long call already read (it ended inside the window) still extends its chain, but is not read twice.
        if (!alreadyRead.has(e.id)) {
          earlier.push(e);
        }
      });
    }
    edge = lower;
  }
  return earlier.toReversed();
}

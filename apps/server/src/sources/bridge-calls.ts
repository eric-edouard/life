import { HOUR, SECOND } from "../core/clock";
import type { SourceEvent } from "../records/source";
import type { CallNotice } from "./networks";

const callKey = (event: SourceEvent, notice: CallNotice) =>
  `${event.chat}|${notice.video}`;

// A bridge's notices have no call id. A start expires after half a day.
export const CALL_CONTEXT = 12 * HOUR;

type PhoneCall = NonNullable<SourceEvent["phoneCall"]>;
interface CallStart {
  at: number;
  call: PhoneCall;
  fromMe: boolean;
}
interface CallOutcome {
  at: number;
  ended: boolean;
}
interface CallPool {
  outcomes: CallOutcome[];
  starts: CallStart[];
}

const matchesStart = (start: CallStart, outcome: CallOutcome) =>
  outcome.at >= start.at &&
  outcome.at - start.at < CALL_CONTEXT &&
  (outcome.ended || !start.fromMe);

/** Exact bipartite matching: whether every outcome can pair with a distinct compatible start. */
function canMatch(starts: CallStart[], outcomes: CallOutcome[]) {
  if (outcomes.length > starts.length) {
    return false;
  }
  const owner = new Array<number>(starts.length).fill(-1);
  for (let i = 0; i < outcomes.length; i += 1) {
    const seen = new Uint8Array(starts.length);
    const augment = (u: number): boolean => {
      const outcome = outcomes[u] as CallOutcome;
      for (let v = 0; v < starts.length; v += 1) {
        if (seen[v] || !matchesStart(starts[v] as CallStart, outcome)) {
          continue;
        }
        seen[v] = 1;
        if (owner[v] === -1 || augment(owner[v] as number)) {
          owner[v] = u;
          return true;
        }
      }
      return false;
    };
    if (!augment(i)) {
      return false;
    }
  }
  return true;
}

/** Pair one end or miss against `pool`, assigning duration only when the match is unique. */
function applyOutcome(
  open: Map<string, CallPool>,
  key: string,
  pool: CallPool | undefined,
  outcome: CallOutcome
): boolean {
  if (!pool) {
    return false;
  }
  if (pool.outcomes.length === 0) {
    const live = pool.starts.filter((s) => outcome.at - s.at < CALL_CONTEXT);
    const eligible = live.filter((s) => matchesStart(s, outcome));
    if (eligible.length === 0) {
      return false;
    }
    if (eligible.length === 1) {
      const [sole] = eligible as [CallStart];
      sole.call.seconds = outcome.ended
        ? Math.max(1, Math.round((outcome.at - sole.at) / SECOND))
        : 0;
      const remaining = live.filter((s) => s !== sole);
      if (remaining.length) {
        open.set(key, { outcomes: [], starts: remaining });
      } else {
        open.delete(key);
      }
      return true;
    }
    open.set(key, { outcomes: [outcome], starts: live });
    return true;
  }
  const next = [...pool.outcomes, outcome];
  if (!canMatch(pool.starts, next)) {
    return false;
  }
  if (next.length === pool.starts.length) {
    open.delete(key);
  } else {
    open.set(key, { outcomes: next, starts: pool.starts });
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
    if (pool?.starts.every((start) => at - start.at >= CALL_CONTEXT)) {
      open.delete(key);
      pool = undefined;
    }
    if (
      (c.ends || c.seconds === 0) &&
      (applyOutcome(open, key, pool, { at, ended: Boolean(c.ends) }) || c.ends)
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

/** A full gap resets a room and call kind. Keep looking back only for chains that cross the first read edge. */
export function earlierCallNotices(
  events: SourceEvent[],
  notices: ReadonlyMap<string, CallNotice>,
  within: (e: SourceEvent) => boolean,
  start: number,
  read: (from: Date, until: Date, chats: string[]) => SourceEvent[]
) {
  const earlier: SourceEvent[] = [];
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
      const notice = notices.get(event.id);
      if (!notice) {
        continue;
      }
      const key = callKey(event, notice);
      const head = open.get(key);
      if (!head) {
        continue;
      }
      const at = Date.parse(event.at);
      if (head.at - at >= CALL_CONTEXT) {
        open.delete(key);
      } else {
        earlier.push(event);
        head.at = at;
      }
    }
    edge = lower;
  }
  return earlier.reverse();
}

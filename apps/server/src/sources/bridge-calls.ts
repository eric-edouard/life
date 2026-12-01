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
  /** Original start instant of an incoming call this slot may represent (undefined when strictly outgoing). */
  incomingAt?: number;
  isAmbiguous?: true;
}

/** Consume one slot. An unmatched miss stands alone; an unmatched end carries no call. */
function afterOutcome(candidates: CallStart[], at: number, ended?: true) {
  const [first, ...remaining] = candidates;
  if (!first) {
    return;
  }
  if (remaining.length) {
    // The oldest slot only bounds expiry. No specific start is credited with this outcome.
    // Preserve incoming capacity and its original expiry when an ambiguous end drops an incoming start.
    if (ended && first.incomingAt !== undefined) {
      const outgoing = remaining.find((s) => s.incomingAt === undefined);
      if (outgoing) {
        outgoing.incomingAt = first.incomingAt;
      }
    }
    for (const pending of remaining) {
      pending.isAmbiguous = true;
    }
  } else if (!first.isAmbiguous) {
    first.call.seconds = ended
      ? Math.max(1, Math.round((at - first.at) / SECOND))
      : 0;
  }
  return first;
}

/** Consume one slot per outcome. Calls without IDs keep unknown times whenever starts compete. */
export function withCalls(
  events: SourceEvent[],
  notices: Map<string, CallNotice>
) {
  const open = new Map<string, CallStart[]>();
  return events.flatMap((e) => {
    const c = notices.get(e.id);
    if (!c) {
      return [e];
    }
    const key = callKey(e, c);
    const at = Date.parse(e.at);
    const candidates = (open.get(key) ?? []).filter(
      (start) => at - start.at < CALL_CONTEXT
    );
    if (c.ends || c.seconds === 0) {
      const eligible = c.ends
        ? candidates
        : candidates
            .filter(
              (start) =>
                start.incomingAt !== undefined &&
                at - start.incomingAt < CALL_CONTEXT
            )
            .sort(
              (a, b) => (a.incomingAt as number) - (b.incomingAt as number)
            );
      const consumed = afterOutcome(eligible, at, c.ends);
      const remaining = candidates.filter((start) => start !== consumed);
      if (remaining.length) {
        open.set(key, remaining);
      } else {
        open.delete(key);
      }
      if (c.ends || consumed) {
        return [];
      }
    }
    const phoneCall: PhoneCall =
      c.seconds === undefined
        ? { video: c.video }
        : { seconds: c.seconds, video: c.video };
    if (c.seconds === undefined) {
      open.set(key, [
        ...candidates,
        { at, call: phoneCall, ...(e.fromMe ? {} : { incomingAt: at }) },
      ]);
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

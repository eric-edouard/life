import { INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/server";
import type { z } from "zod";

import { clock } from "../../core/clock";
import { foldersOf, onFileChange } from "../../core/file-trigger";
import { CHAT_CHANGES_WRITTEN } from "../../core/paths";
import { notDone } from "../../core/refused";
import { thrownErrorOf } from "../../core/thrown-error";
import {
  channelEventTypes,
  isChannelEvent,
  pollChannelEvents,
} from "../../events/channel-events-poll";
import type { PollParams } from "../../events/events";
import {
  EventPollError,
  eventTypes,
  MAX_POLL_WAIT_MS,
  MESSAGE_RECEIVED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_EVENTS,
  ownerRequestCursorOf,
  pollMessagesReceived,
  pollOwnerRequests,
} from "../../events/events";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Reader } from "../../memory/corrections/corrections";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAgentQuestionsSnapshot } from "../../memory/owner-requests/submitted-requests";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import { CHAT_CHANGED, pollChatChanges } from "../messaging/chat-changes";
import { CHAT_MARKS } from "../messaging/chat-marks";

// `events/poll`'s one dispatcher (`pollEvents`), its held form (`pollEventsHeld`) and the signal both it and a push
// stream (`event-stream.ts`) wait on (`watchEventSignal`).

/** `events/list`: messages and requests for the owner (`eventTypes`), calls, payments and arrivals (`channelEventTypes`). */
export const listEvents = () => {
  const list = eventTypes();
  return { ...list, events: [...list.events, ...channelEventTypes()] };
};

// The Events extension's provisional error code for an unknown event name.
const NOT_FOUND = -32_023;

const toProtocolError = (error: unknown): never => {
  if (error instanceof EventPollError) {
    throw new ProtocolError(
      error.kind === "not_found" ? NOT_FOUND : INVALID_PARAMS,
      error.message,
      error.data
    );
  }
  throw error;
};

/** A card's id, which `life events wait` takes in place of an event's name. */
const CARD_ID = /^dec_[0-9a-f]{12}$/;

/**
 * What became of card `id` past `cursor` (none: since it was asked, so an answer given before the wait is news), as its
 * own asker hears it: his answer, a change he asked, its lapse or its withdrawal. His hand edit leaves it open: no news.
 */
const readCardEvents = async (id: string, cursor: string | null) => {
  const { now, questions } = await readAgentQuestionsSnapshot();
  const card = questions.find((d) => d.id === id);
  if (!card) {
    throw new EventPollError("not_found", `No card ${id}`, { kind: "card" });
  }
  const from = cursor ?? ownerRequestCursorOf(new Date(card.at));
  // A poll keeps the asker's own withdrawal from it; a waiter hears any, or it would wait forever on a card that is gone.
  const cards = questions.map((d) =>
    d === card && d.withdrawn
      ? { ...d, withdrawn: { ...d.withdrawn, byOwner: true as const } }
      : d
  );
  const polls = OWNER_REQUEST_EVENTS.filter(
    (name) => name !== OWNER_REQUEST_DRAFT_EDITED
  ).map((name) => pollOwnerRequests(name, from, card.asker, cards, now));
  return {
    ...pollOwnerRequests(OWNER_REQUEST_ANSWERED, from, card.asker, [], now),
    events: polls.flatMap((r) => r.events.filter((e) => e.data.id === id)),
  };
};

/** `events/poll`: the caller's requests for the owner settled since `cursor` (`pollOwnerRequests`), calls, payments and arrivals (`pollChannelEvents`, without what he deleted), else its messages (`pollMessagesReceived`). `agent` is the grant's claim, which decides what is its own; `reader` who the events are handed to. */
const readEvents = async (
  p: z.infer<typeof PollParams>,
  agent: string | undefined,
  reader: Reader
) => {
  try {
    if (p.name === CHAT_CHANGED) {
      return pollChatChanges(p.arguments, p.cursor, reader);
    }
    if (
      CARD_ID.test(p.name) &&
      agent === undefined &&
      reader.kind === "owner"
    ) {
      return await readCardEvents(p.name, p.cursor);
    }
    if (isChannelEvent(p.name)) {
      return await pollChannelEvents(p, () => deletionsNow());
    }
    if (OWNER_REQUEST_EVENTS.includes(p.name)) {
      const { now, questions } = await readAgentQuestionsSnapshot();
      return pollOwnerRequests(p.name, p.cursor, agent, questions, now);
    }
    return await pollMessagesReceived(p);
  } catch (error) {
    return toProtocolError(error);
  }
};

/** Bound replay at delivery, preserving each source's cursor; old backlogs still drain page by page. */
export const pollEvents = async (
  p: z.infer<typeof PollParams>,
  agent: string | undefined,
  reader: Reader
) => {
  const floor =
    p.maxAgeMs === undefined ? undefined : clock().getTime() - p.maxAgeMs;
  const result = await readEvents(p, agent, reader);
  if (floor === undefined) {
    return result;
  }
  const events = result.events.filter((e) => Date.parse(e.timestamp) >= floor);
  return {
    ...result,
    events,
    truncated: result.truncated || events.length < result.events.length,
  };
};

/** A held poll's look again whatever its signal: the only one for channels, and for messages iMessage and Apple Mail bring (never archived). */
const HOLD_REPOLL_MS = 10_000;

/**
 * The files each held event is signalled by (each written open-write-close when it happens), none for an event with no
 * file. `requestForOwner.lapsed` happens by time: its re-poll finds it; so does a message no archive copied. `chat.changed`
 * waits on `chat-sync`'s stamp, never its store's `-wal` (a watch never hears a WAL its writer holds open).
 */
const signalOf = (name: string): string[] => {
  if (OWNER_REQUEST_EVENTS.includes(name) || CARD_ID.test(name)) {
    return [OWNER_REQUESTS];
  }
  if (name === MESSAGE_RECEIVED) {
    return [MESSAGES_ARRIVED];
  }
  if (name === CHAT_CHANGED) {
    return [CHAT_CHANGES_WRITTEN, CHAT_MARKS, OWNER_REQUESTS];
  }
  return [];
};

export type Poll = Awaited<ReturnType<typeof pollEvents>>;

/**
 * Runs `run` each time `name`'s file changes (`signalOf`, `onFileChange`, whose fallback runs it every
 * `HOLD_REPOLL_MS` and counts a change its watch missed), or every `HOLD_REPOLL_MS` for an event with no file; once at
 * once either way. Returns its stop. A held poll's and a push stream's one watch.
 */
export function watchEventSignal(
  name: string,
  run: () => Promise<void> | void,
  job = "events/poll"
) {
  const folders = foldersOf(signalOf(name));
  if (folders.length === 0) {
    void run();
    const every = setInterval(() => {
      void run();
    }, HOLD_REPOLL_MS);
    return () => clearInterval(every);
  }
  const stops = folders.map((f) =>
    onFileChange({
      debounceMs: 20,
      fallbackMs: HOLD_REPOLL_MS,
      job,
      ...f,
      run,
    })
  );
  return () => {
    for (const s of stops) {
      s();
    }
  };
}

/** Whether a poll has news for its caller: any event. */
const isNewsOf = (r: Poll) => r.truncated || r.hasMore || r.events.length > 0;

/**
 * `events/poll` held up to `p.wait` ms: answered once there is news (`isNewsOf`), at the deadline, or when the caller
 * goes (`abort`). Re-polled from the cursor it reached each time its event's file changes (`onFileChange`, whose
 * fallback re-polls every `HOLD_REPOLL_MS` and counts a change its watch missed) and every `HOLD_REPOLL_MS` for an
 * event with no file. No `wait`: one poll, as before.
 */
export async function pollEventsHeld(
  p: z.infer<typeof PollParams>,
  agent: string | undefined,
  reader: Reader,
  abort: AbortSignal
): Promise<Poll> {
  if (p.wait === undefined || p.wait === 0) {
    return await pollEvents(p, agent, reader);
  }
  if (heldPolls >= MAX_HELD_POLLS) {
    throw notDone("too many polls are waiting; poll again shortly.");
  }
  heldPolls += 1;
  try {
    return await readHeldPoll(p, p.wait, agent, reader, abort);
  } finally {
    heldPolls -= 1;
  }
}

/** Polls held at once, across clients: each holds a file watch and a timer (as `MAX_EVENT_STREAMS` caps streams). */
const MAX_HELD_POLLS = 32;
let heldPolls = 0;

const emptyPollOf = (cursor: string | null): Poll => ({
  cursor,
  events: [],
  hasMore: false,
  nextPollMs: 0,
  resultType: "complete",
  truncated: false,
});

/** `pollEventsHeld`'s hold of `wait` ms. */
async function readHeldPoll(
  p: z.infer<typeof PollParams>,
  wait: number,
  agent: string | undefined,
  reader: Reader,
  abort: AbortSignal
): Promise<Poll> {
  // The cursor moves with each re-poll.
  let { cursor } = p;
  /** The read under way: reads of one hold never overlap, and the hold's end answers it rather than read again. */
  let reading: Promise<Poll> | undefined;
  const read = () => {
    reading ??= pollEvents({ ...p, cursor }, agent, reader).finally(() => {
      reading = undefined;
    });
    return reading;
  };
  if (abort.aborted) {
    return emptyPollOf(cursor);
  }
  return await new Promise<Poll>((answer, fail) => {
    let isSettled = false;
    let isWatchStopped = false;
    const stopWatch = () => {
      if (isWatchStopped) {
        return;
      }
      isWatchStopped = true;
      stop();
      clearTimeout(deadline);
    };
    const settle = (fn: () => void) => {
      if (isSettled) {
        return;
      }
      isSettled = true;
      stopWatch();
      abort.removeEventListener("abort", onAbort);
      fn();
    };
    const runEnd = async (last: () => Promise<Poll> | Poll): Promise<void> => {
      try {
        const r = await last();
        settle(() => answer(r));
      } catch (e: unknown) {
        settle(() => fail(thrownErrorOf(e)));
      }
    };
    const end = (last: () => Promise<Poll> | Poll) => {
      if (isWatchStopped || isSettled) {
        return;
      }
      stopWatch();
      void runEnd(last);
    };
    const onAbort = () => settle(() => answer(emptyPollOf(cursor)));
    /** A signal heard while a read ran: read once more after it (two files' triggers may fire together). */
    let again = false;
    const isAgain = (): boolean => again;
    const run = async () => {
      if (isWatchStopped || isSettled) {
        return;
      }
      if (reading) {
        again = true;
        return;
      }
      try {
        again = false;
        const r = await read();
        cursor = r.cursor !== null && r.cursor !== "" ? r.cursor : cursor;
        if (isNewsOf(r)) {
          end(() => r);
        } else if (isAgain()) {
          await run();
        }
      } catch (e: unknown) {
        end(() => Promise.reject(thrownErrorOf(e)));
      }
    };
    const onDeadline = () => end(() => reading ?? read());
    const deadline = setTimeout(onDeadline, wait);
    abort.addEventListener("abort", onAbort);
    // Armed before the first read (`onFileChange` arms, then runs), so no change falls between them.
    const stop = watchEventSignal(p.name, run);
  });
}

/**
 * `bun life events wait` and `POST /events/wait` on `LOCAL_PORT`: `events/poll` held as the owner, hold after hold,
 * until there is news, for an agent outside the agent service (his T3 thread's watcher script) to be woken by it. A
 * read only, with the caller's own cursor: no agent service state, no claim, so a registered agent waiting on the same
 * events is woken as before. `wait` is each hold's length. Undefined once `hasCaller` says nobody is left to hear it or
 * `abort` fires.
 */
export async function waitForEvents(
  p: Omit<z.infer<typeof PollParams>, "wait">,
  wait = MAX_POLL_WAIT_MS,
  hasCaller = () => true,
  abort?: AbortSignal
): Promise<Poll | undefined> {
  let { cursor } = p;
  const signal = abort ?? new AbortController().signal;
  const isAborted = () => signal.aborted;
  while (hasCaller() && !isAborted()) {
    const r = await pollEventsHeld(
      { ...p, cursor, wait },
      undefined,
      { kind: "owner" },
      signal
    );
    if (isAborted()) {
      return undefined;
    }
    cursor = r.cursor !== null && r.cursor !== "" ? r.cursor : cursor;
    // A cut page (`hasMore`) with nothing matched is no news for a waiter: read on from it.
    if (r.events.length > 0) {
      return { ...r, cursor };
    }
  }
  return undefined;
}

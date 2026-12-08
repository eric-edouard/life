import { basename, dirname } from "node:path";
import { INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/server";
import { z } from "zod";
import { clock, HOUR, MIN } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { CHAT_CHANGES_WRITTEN, DESK_WRITTEN } from "../core/paths";
import { asksAnswererOf } from "../core/settings";
import { askFilePathOf, askFilesOf } from "../desk-store/ask-files";
import { readDesk } from "../desk-store/desk-read";
import {
  answererEventsAfter,
  latestAnswererRowBefore,
  waitingAsksOf,
} from "../desk-store/thread-reads";
import {
  channelEventTypes,
  isChannelEvent,
  pollChannelEvents,
} from "../events/channel-events-poll";
import {
  ARRIVAL_CONFIRMED,
  type ArrivalFacts,
  DECISION_EVENTS,
  eventTypes,
  MESSAGE_RECEIVED,
  type PollParams,
  pollDecisions,
  pollMessagesReceived,
} from "../events/events";
import { decode, encode } from "../memory/changes";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { hiddenFor, type Reader } from "../memory/visibility";
import { MESSAGES_ARRIVED } from "../sources/archived";
import { CHAT_CHANGED, pollChatChanges } from "./chat-changes";
import { CHAT_MARKS } from "./chat-marks";
import { conversationAroundOf, decisionsAroundOf } from "./life-thread";

// `events/poll`'s one dispatcher (`pollEvents`), and its `ask.received` (his T3 trial, his yes of 4 Dec 2026): his asks to Life, for the one paired agent that answers them
// (`desk.asksAnsweredBy`; `desk/main-session/main-session-outside.ts`). The event is his ask itself, so it carries his words and the
// talk just before it (`conversationAroundOf`: his words and Life's answers, deleted ones hidden), as `ask_main_session`
// hands them to the main session, and the cards in his thread around it (`decisionsAroundOf`: what he just answered or sent,
// drafts included, his yes of 4 Dec 2026). Computed at poll from the desk's thread entries: every ask still waiting, whatever the cursor.
// His attached files go as their paths on this Mac, never their bytes (`/files` refuses an agent's token): only an answerer
// running on this Mac can open them.
// Privacy: his asks' words, the talk and cards around them go only to the paired agent `desk.asksAnsweredBy` names; unset, none is polled.

export const ASK_RECEIVED = "ask.received";
/** How often the answerer polls: his phone waits on it. */
const ASK_POLL_MS = 1000;

/** How long an ask still waiting on its answerer is kept: delivered again on each poll, and resumed after a restart. */
export const ASK_KEPT_FOR = 30 * MIN;

/**
 * Every ask still waiting on an answer, for `agent`, which must be the answerer `desk.asksAnsweredBy` names: delivered
 * again on each poll until answered or ended (its event id `ask:<entry>` the same each time), so one a restart caught
 * reaches the answerer again once Life is back (his ruling of 4 Dec 2026). The answerer runs each entry once.
 */
export function pollAsks(agent: string | undefined) {
  if (!agent || agent !== asksAnswererOf()) {
    throw new ProtocolError(
      INVALID_PARAMS,
      "Only the agent that answers his asks (`desk.asksAnsweredBy`) polls them"
    );
  }
  const since = new Date(clock().getTime() - ASK_KEPT_FOR).toISOString();
  const read = readDesk(
    (db) => {
      const rows = waitingAsksOf(db, since);
      return {
        events: rows.map((r) => {
          const around = conversationAroundOf(db, r.id);
          // His deletion hides the entry from the talk at once (before the desk blanks it): then nothing of it goes.
          const own = around.find((e) => e.id === r.id);
          return {
            data: {
              around: around.filter((e) => e.id !== r.id),
              at: r.asked_at,
              decisions: decisionsAroundOf(r.asked_at),
              entry: r.id,
              // The files he attached, in his order, each at its path on this Mac (the answerer runs here).
              files: own
                ? askFilesOf(db, r.id).map((f) => ({
                    ...f,
                    path: askFilePathOf(f.id),
                  }))
                : [],
              // The refs on his screen as his phone sent them (`ask_main_session`'s `screen`): the item open, the tab.
              screen: r.screen ? (JSON.parse(r.screen) as unknown) : null,
              words: own?.words ?? "",
            },
            eventId: `ask:${r.id}`,
            name: ASK_RECEIVED,
            timestamp: r.asked_at,
          };
        }),
      };
    },
    { events: [] }
  );
  if (read.state !== "ok") {
    throw new ProtocolError(
      INVALID_PARAMS,
      read.state === "off" ? "Life's desk is off" : read.why
    );
  }
  return {
    // Nothing to resume from: each poll gives every ask still waiting.
    cursor: "",
    // An entry he deleted before it was read carries no words or files: never handed on.
    events: read.value.events.filter(
      (e) => e.data.words || e.data.files.length
    ),
    hasMore: false,
    nextPollMs: ASK_POLL_MS,
    resultType: "complete",
    truncated: false,
  };
}

/** How far back an answerer's first poll (no cursor: its first ever, or its state lost) reads what the desk handed it. */
const FIRST_POLL_LOOK_BACK = 12 * HOUR;

/**
 * `arrival.confirmed` for the answerer (`desk.asksAnsweredBy`) alone: the arrivals the desk handed it, no active agent
 * taking them (`desk/wakes/arrival-route.ts`), facts only, past `cursor` (the row it read last); a first poll reads what was handed within `FIRST_POLL_LOOK_BACK`: the desk marked
 * those matters offered when it handed them, so none is lost to a watcher that started late or lost its cursor.
 */
export function pollAnswererArrivals(
  agent: string | undefined,
  cursor: string | null
) {
  if (!agent || agent !== asksAnswererOf()) {
    throw new ProtocolError(
      INVALID_PARAMS,
      "Only the agent that answers his asks (`desk.asksAnsweredBy`) polls arrivals"
    );
  }
  const read = readDesk(
    (db) => {
      // A first poll starts past the last row handed before the look-back, so its cursor is right even when it reads none.
      const after =
        cursor === null
          ? latestAnswererRowBefore(
              db,
              new Date(clock().getTime() - FIRST_POLL_LOOK_BACK).toISOString()
            )
          : decode(cursor, z.object({ row: z.int() }), { row: 0 }).row;
      const rows = answererEventsAfter(db, ARRIVAL_CONFIRMED, after);
      return { after, rows };
    },
    { after: 0, rows: [] }
  );
  if (read.state !== "ok") {
    throw new ProtocolError(
      INVALID_PARAMS,
      read.state === "off" ? "Life's desk is off" : read.why
    );
  }
  const { after, rows } = read.value;
  return {
    cursor: encode({ row: rows.at(-1)?.row ?? after }),
    events: rows.map((r) => {
      const data = JSON.parse(r.payload) as ArrivalFacts;
      return {
        data,
        eventId: `arrival:${data.id}`,
        name: ARRIVAL_CONFIRMED,
        timestamp: r.handed_at,
      };
    }),
    hasMore: false,
    // The desk routes arrivals each minute.
    nextPollMs: MIN,
    resultType: "complete",
    truncated: false,
  };
}

/** `events/list`: messages and decisions (`eventTypes`), calls, payments and arrivals (`channelEventTypes`). */
export const listEvents = () => {
  const list = eventTypes();
  return { ...list, events: [...list.events, ...channelEventTypes()] };
};

/** `events/poll`: the caller's decisions settled since `cursor` (`pollDecisions`), his asks and the arrivals handed to their answerer (`pollAsks`, `pollAnswererArrivals`), calls, payments and arrivals (`pollChannelEvents`, without what is hidden from `reader`), else its messages (`pollMessagesReceived`). `agent` is the grant's claim, which decides what is its own; `reader` who the events are handed to. */
export const pollEvents = async (
  p: z.infer<typeof PollParams>,
  agent: string | undefined,
  reader: Reader
) => {
  if (p.name === ASK_RECEIVED) {
    return pollAsks(agent);
  }
  if (p.name === ARRIVAL_CONFIRMED) {
    return pollAnswererArrivals(agent, p.cursor);
  }
  if (p.name === CHAT_CHANGED) {
    return pollChatChanges(p.arguments, p.cursor, reader);
  }
  if (isChannelEvent(p.name)) {
    return await pollChannelEvents(p, () => hiddenFor(reader));
  }
  return DECISION_EVENTS.includes(p.name)
    ? pollDecisions(p.name, p.cursor, agent)
    : await pollMessagesReceived(p);
};

/** A held poll's look again whatever its signal: the only one for channels, and for messages iMessage and Apple Mail bring (never archived). */
const HOLD_REPOLL_MS = 10_000;

/**
 * The files each held event is signalled by (each written open-write-close when it happens), none for an event with no
 * file. `decision.lapsed` happens by time: its re-poll finds it; so does a message no archive copied. `chat.changed`
 * waits on `chat-sync`'s stamp, never its store's `-wal` (a watch never hears a WAL its writer holds open).
 */
const signalOf = (name: string): string[] => {
  if (DECISION_EVENTS.includes(name)) {
    return [DECISIONS];
  }
  if (name === MESSAGE_RECEIVED) {
    return [MESSAGES_ARRIVED];
  }
  if (name === CHAT_CHANGED) {
    return [CHAT_CHANGES_WRITTEN, CHAT_MARKS, DECISIONS];
  }
  return name === ASK_RECEIVED || name === ARRIVAL_CONFIRMED
    ? [DESK_WRITTEN]
    : [];
};

/** `files` as file triggers take them: one per folder, naming each of its files. */
const foldersOf = (files: readonly string[]) =>
  [...new Set(files.map((f) => dirname(f)))].map((dir) => {
    const names = new Set(
      files.filter((f) => dirname(f) === dir).map((f) => basename(f))
    );
    return { dir, named: (n: string) => names.has(n) };
  });

type Poll = Awaited<ReturnType<typeof pollEvents>>;

/** Whether a poll has news for its caller: any event, past the newest ask it already has for `ask.received` (its cursor, the client's own). */
const isNewsOf = (p: z.infer<typeof PollParams>, r: Poll) =>
  r.hasMore ||
  (p.name === ASK_RECEIVED
    ? r.events.some(
        (e) =>
          Number((e.data as { entry: number }).entry) > Number(p.cursor ?? -1)
      )
    : r.events.length > 0);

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
  if (!p.wait) {
    return await pollEvents(p, agent, reader);
  }
  const { wait } = p;
  // Asks' cursor is the caller's (the newest it has); every other's moves with each re-poll.
  let { cursor } = p;
  /** The read under way: reads of one hold never overlap, and the hold's end answers it rather than read again. */
  let reading: Promise<Poll> | undefined;
  const read = () => {
    reading ??= pollEvents(
      p.name === ASK_RECEIVED ? p : { ...p, cursor },
      agent,
      reader
    ).finally(() => {
      reading = undefined;
    });
    return reading;
  };
  return await new Promise<Poll>((answer, fail) => {
    let isOver = false;
    const end = (last: () => Promise<Poll> | Poll) => {
      if (isOver) {
        return;
      }
      isOver = true;
      stop();
      clearTimeout(deadline);
      abort.removeEventListener("abort", atEnd);
      Promise.resolve().then(last).then(answer, fail);
    };
    /** A signal heard while a read ran: read once more after it (two files' triggers may fire together). */
    let isAgain = false;
    const run = async () => {
      if (isOver) {
        return;
      }
      if (reading) {
        isAgain = true;
        return;
      }
      try {
        isAgain = false;
        const r = await read();
        cursor = r.cursor || cursor;
        if (isNewsOf(p, r)) {
          end(() => r);
        } else if (isAgain) {
          await run();
        }
      } catch (e) {
        end(() => Promise.reject(e));
      }
    };
    const atEnd = () => end(() => reading ?? read());
    const deadline = setTimeout(atEnd, abort.aborted ? 0 : wait);
    abort.addEventListener("abort", atEnd);
    const folders = foldersOf(signalOf(p.name));
    // Armed before the first read (`onFileChange` arms, then runs), so no change falls between them.
    const stop =
      folders.length > 0
        ? (() => {
            const stops = folders.map((f) =>
              onFileChange({
                debounceMs: 20,
                fallbackMs: HOLD_REPOLL_MS,
                job: "events/poll",
                ...f,
                run,
              })
            );
            return () => {
              for (const s of stops) {
                s();
              }
            };
          })()
        : (() => {
            run();
            const every = setInterval(run, HOLD_REPOLL_MS);
            return () => clearInterval(every);
          })();
  });
}

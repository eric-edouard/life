import { INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/server";
import type { z as Z } from "zod";
import { z } from "zod";
import { asksAnswererOf } from "../core/settings";
import { decode, encode } from "../memory/changes";
import {
  channelEventTypes,
  isChannelEvent,
  pollChannelEvents,
} from "./channel-events-poll";
import { readDesk } from "./desk-read";
import {
  DECISION_EVENTS,
  eventTypes,
  type PollParams,
  pollDecisions,
  pollMessagesReceived,
} from "./events";
import { cardsAroundOf, conversationAroundOf } from "./life-thread";

// `events/poll`'s one dispatcher (`pollEvents`), and its `ask.received` (his T3 trial, his yes of 4 Dec 2026): his asks to Life, for the one paired agent that answers them
// (`desk.asksAnsweredBy`; `desk/main-session-outside.ts`). The event is his ask itself, so it carries his words and the
// talk just before it (`conversationAroundOf`: his words and Life's answers, deleted ones hidden), as `ask_main_session`
// hands them to the main session, and the cards in his thread around it (`cardsAroundOf`: what he just answered or sent,
// drafts included, his yes of 4 Dec 2026). Computed at poll from the desk's thread entries; the cursor is the last entry seen.
// Privacy: his asks' words, the talk and cards around them go only to the paired agent `desk.asksAnsweredBy` names; unset, none is polled.

export const ASK_RECEIVED = "ask.received";
/** How often the answerer polls: his phone waits on it. */
const ASK_POLL_MS = 1000;

/** His thread entries past `after` still waiting on an answer: no answer, no error, not deleted. */
const WAITING =
  "select id, asked_at, screen from thread_entry where id > ? and words != '' and answer is null and error is null and deleted_at is null order by id";

/** The asks past `cursor` (none: from now) for `agent`, which must be the answerer `desk.asksAnsweredBy` names. */
export function pollAsks(cursor: string | null, agent: string | undefined) {
  if (!agent || agent !== asksAnswererOf()) {
    throw new ProtocolError(
      INVALID_PARAMS,
      "Only the agent that answers his asks (`desk.asksAnsweredBy`) polls them"
    );
  }
  const read = readDesk(
    (db) => {
      const last =
        db
          .query<{ id: number | null }, []>(
            "select max(id) as id from thread_entry"
          )
          .get()?.id ?? 0;
      const after = decode(cursor ?? undefined, z.object({ entry: z.int() }), {
        entry: last,
      }).entry;
      const rows = db
        .query<
          { asked_at: string; id: number; screen: string | null },
          [number]
        >(WAITING)
        .all(after);
      return {
        events: rows.map((r) => {
          const around = conversationAroundOf(db, r.id);
          return {
            data: {
              around: around.filter((e) => e.id !== r.id),
              at: r.asked_at,
              cards: cardsAroundOf(r.asked_at),
              entry: r.id,
              // The refs on his screen as his phone sent them (`ask_main_session`'s `screen`): the item open, the tab.
              screen: r.screen ? (JSON.parse(r.screen) as unknown) : null,
              words: around.find((e) => e.id === r.id)?.words ?? "",
            },
            eventId: `ask:${r.id}`,
            name: ASK_RECEIVED,
            timestamp: r.asked_at,
          };
        }),
        last: Math.max(after, last),
      };
    },
    { events: [], last: 0 }
  );
  if (read.state !== "ok") {
    throw new ProtocolError(
      INVALID_PARAMS,
      read.state === "off" ? "Life's desk is off" : read.why
    );
  }
  return {
    cursor: encode({ entry: read.value.last }),
    // An entry he deleted before it was read carries no words: never handed on.
    events: read.value.events.filter((e) => e.data.words),
    hasMore: false,
    nextPollMs: ASK_POLL_MS,
    resultType: "complete",
    truncated: false,
  };
}

/** `events/list`: messages and decisions (`eventTypes`), calls, payments and arrivals (`channelEventTypes`). */
export const listEvents = () => {
  const list = eventTypes();
  return { ...list, events: [...list.events, ...channelEventTypes()] };
};

/** `events/poll`: the caller's decisions settled since `cursor` (`pollDecisions`), his asks for their answerer (`pollAsks`), calls, payments and arrivals (`pollChannelEvents`), else its messages (`pollMessagesReceived`). */
export const pollEvents = async (
  p: Z.infer<typeof PollParams>,
  agent: string | undefined
) => {
  if (p.name === ASK_RECEIVED) {
    return pollAsks(p.cursor, agent);
  }
  if (isChannelEvent(p.name)) {
    return await pollChannelEvents(p);
  }
  return DECISION_EVENTS.includes(p.name)
    ? pollDecisions(p.name, p.cursor, agent)
    : await pollMessagesReceived(p);
};

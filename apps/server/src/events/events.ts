import { z } from "zod";

import { clock, isMeasuredCopy } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/source-name";
import { lap } from "../core/trace";
import { OWNER } from "../memory/identity/read-truth";
import type { SubmittedRequestForOwner } from "../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
import { directChats } from "../memory/people/closeness";
import type { People } from "../memory/people/read-people";
import { readPeople } from "../memory/people/read-people";
import type { Source } from "../memory/reads/changes";
import { feedPage } from "../memory/reads/changes";
import { MAX_PAGE, PAGE } from "../memory/store/page-cursor";
import { hearVoiceNotes } from "../memory/units/message-files";
import { readFiles, showFiles } from "../memory/units/read-files";
import {
  deletedReadOf,
  enabledSources,
  ownMailAccountsNow,
  readySources,
  SOURCES,
  sourceOf,
} from "../memory/units/sources";
import { isLifeOutput, speakerOf } from "../memory/units/units";
import { briefText, readOwnerName } from "../models/prompt-parts";
import { EventFilter } from "../records/registered-agent";
import type { SourceEvent } from "../records/source";
import { eventKey } from "../records/source";
import type { Unit } from "../records/unit";
import type { Descriptor } from "../sources/shared/contract";
import { accountsLineOf } from "../sources/shared/normalize";
import { EVENT_CHANNELS } from "./event-channels";
import type { Matchable } from "./event-match";
import { matcherOf, unknownInFilterOf } from "./event-match";
import type { ReplayCursor, ReplayRead } from "./message-replay";
import {
  finishReplayCursor,
  parseMessageCursor,
  readReplayFeed,
} from "./message-replay";
import {
  EventPollError,
  NEXT_POLL_MS,
  OWNER_REQUEST_EVENT_OF,
  OwnerRequestEventPayload,
  pollOwnerRequestsFrom,
} from "./owner-request-events";
import { windowRefusalOf } from "./wait-filters";

export {
  EventPollError,
  OWN_ASKER_EVENTS,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_EVENTS,
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_REVISION_ASKED,
  OWNER_REQUEST_WITHDRAWN,
  ownerRequestCursorOf,
  requestAnswerEventIdOf,
  requestAnswerEventMatchOf,
} from "./owner-request-events";

export function pollOwnerRequests(
  name: string,
  cursor: string | null,
  agent: string | undefined,
  cards?: SubmittedRequestForOwner[],
  now = clock()
) {
  return pollOwnerRequestsFrom(
    name,
    cursor,
    agent,
    cards ?? agentQuestionsNow(now),
    now
  );
}

// Events: what an agent can wait for, MCP's Events extension (SEP-3415; `io.modelcontextprotocol/events`),
// served by poll and push (`DELIVERY`), never webhook. The agent picks its own arguments and Life matches them by code. An event is computed when it
// is polled, from each source's own order (`incoming`), or from the current requests (`agentQuestionsNow`): Life
// stores nothing for it, and the agent keeps its cursor.

export const EVENTS = "io.modelcontextprotocol/events";
/** How every event of Life's is delivered: polled (`events/poll`) or pushed on a stream (`events/stream`), never to a webhook. */
export const DELIVERY = ["poll", "push"];
export const MESSAGE_RECEIVED = "message.received";
/** A gate reassessment. The agent reads the original request using its id. */
/** The event a card sent back wakes its agent with: the card's id only; the agent reads the gate's note at its agent tool server. */
export const SENT_BACK = "requestForOwner.sent_back";
/** Another asker's card waits on the open card of the agent woken, both drafting into one chat: the agent service's event alone, facts only (the waiting card's id, its asker, the chat, the held card, until when), never words (`pollContests`). */
export const DRAFT_CONTESTED = "draft.contested";
/** The holder kept its card against the waiting card of the agent woken: the agent service's event alone, with the holder's why. */
export const DRAFT_KEPT = "draft.kept";
/** A confirmed arrival's facts (`agent-service/wakes/arrival-route.ts`): the agent service's id of its newest message, where, who, and when it was confirmed. */
export interface ArrivalFacts {
  at: string;
  chat: string;
  id: string;
  people: string[];
  /** The message or turn as `fetch` opens it: a message's `msg:<source>|<id>`, a recorded turn with its instant. */
  ref: string;
  source: Unit["source"];
}
/** A call of his that ended, once the voice server holds its words (`ended-calls.ts`). */
export const CALL_ENDED = "call.ended";
/** His hand-back of a matter he held, to its open assignment: the agent service's event alone, facts only (the matter, since when he held it; `agent-service/wakes/hand-back.ts`). */
export const MATTER_HANDED_BACK = "matter.handed_back";
/** His words the main session told one agent (`forward_owner_ask_to_agent`): the agent service's event alone, facts only (where his words are, never them; `agent-service/main-session/spoken-and-told-ask-intake.ts`). */
export const ASK_TOLD = "ask.told";
/** The main session's question to an agent about its matter, and its turn's cause: the agent service's event alone, woken like his answer (`agent-service/main-session/main-questions.ts`). */
export const MAIN_QUESTION = "main_question";
/** His reaction on an agent's late reply (`thread-entries.ts`, `react`), to the assignment whose turn wrote it: the agent service's event alone, facts only (the entry, the ask it follows, his reaction). */
export const REPLY_REACTED = "reply.reacted";
/** The result of work handed on, to the assignment it reports to: the agent service's event alone, facts only (whose, of which ask; `agent-service/store/handed-results.ts`). It wakes only an assignment that said it waits for it. */
export const WORK_REPORTED = "work.reported";
/** How long a poll waits for its page's voice notes to be heard. */
const HEAR_VOICE_NOTES_MS = 60_000;

/** A chat or mail source whose new messages reach agents as `message.received`: it says what it wrote after a row. */
export type ListenedSource = Descriptor & {
  incoming: NonNullable<Descriptor["incoming"]>;
  kind: "chat" | "mail";
  read: (since: Date) => SourceEvent[];
};

/** Whether a source's new messages can wake a wait: a chat or mail app that says what it wrote after a row. */
const isListened = (s: Descriptor): s is ListenedSource =>
  (s.kind === "chat" || s.kind === "mail") && Boolean(s.incoming);

/** The sources with events now: on, readable and listened. */
export const listenedSources = () => readySources().filter(isListened);

/**
 * The apps a message wait may name: every listened source he turned on, readable this second or not. One that cannot
 * be read for a while (a lost permission) keeps its cursor and stays quiet until it reads again, never refused.
 */
const listenedNames = () =>
  enabledSources()
    .filter(isListened)
    .map((s) => s.name);

/** The arguments an agent polls with: an `EventFilter` (its apps among the sources on now). */
const argumentsOf = (channels: string[]) =>
  EventFilter.omit({
    above: true,
    below: true,
    latitude: true,
    longitude: true,
    meaning: true,
    quantity: true,
    radius_m: true,
  })
    .extend({
      channels: z
        .array(
          channels.length
            ? z.enum(channels as [string, ...string[]])
            : z.never()
        )
        .optional()
        .describe("Only these apps; every one by default"),
    })
    .strict();

export const MessagePayload = z.object({
  at: z.iso.datetime(),
  chat: z.string(),
  chatName: z.string().optional(),
  id: z.string().describe("Its id: `fetch` or `read_chat_history` reads it"),
  person: z
    .string()
    .nullable()
    .describe("Who wrote it (person:<id>), or the 1:1 chat's for his own"),
  source: z.string(),
});

export type MessagePayload = z.infer<typeof MessagePayload>;

/** A message as an event says it: who wrote it (his own: the 1:1 chat's person, when it is one by its id or name alone, never by who else wrote in this read), where and when. */
export function messagePayloadOf(
  e: SourceEvent,
  people: People
): MessagePayload {
  const [chatPerson] = e.fromMe ? directChats([e], people.resolve).keys() : [];
  const who = e.fromMe ? chatPerson : speakerOf(e.source, e, people.resolve);
  return {
    at: e.at,
    chat: e.chat,
    ...(typeof e.chatName === "string" && e.chatName !== ""
      ? { chatName: e.chatName }
      : {}),
    id: e.id,
    person: who === undefined ? null : people.refOf(who),
    source: e.source,
  };
}

/** `events/list`: the event types an agent can poll now, built from the sources that are on (a plugin's come with it). */
export function eventTypes() {
  const channels = listenedNames();
  return {
    events: [
      {
        delivery: DELIVERY,
        description: briefText("event-message.v2"),
        inputSchema: z.toJSONSchema(
          argumentsOf(channels).extend({
            account: EventFilter.shape.account.describe(
              `${EventFilter.shape.account.description}. {{owner}}'s accounts: ${accountsLineOf(ownMailAccountsNow())}`
            ),
          }),
          { io: "input" }
        ),
        name: MESSAGE_RECEIVED,
        payloadSchema: z.toJSONSchema(MessagePayload),
      },
      ...Object.entries(OWNER_REQUEST_EVENT_OF).map(([name, { about }]) => ({
        delivery: DELIVERY,
        description: about.includes("{{owner}}")
          ? about.replaceAll("{{owner}}", () => readOwnerName())
          : about,
        inputSchema: z.toJSONSchema(z.object({}).strict(), { io: "input" }),
        name,
        payloadSchema: z.toJSONSchema(OwnerRequestEventPayload),
      })),
    ],
    resultType: "complete",
  };
}

/** The longest an `events/poll` may be held (`wait`). */
export const MAX_POLL_WAIT_MS = 50_000;

export const PollParams = z.object({
  arguments: z.record(z.string(), z.unknown()).default({}),
  cursor: z.string().nullable().default(null),
  maxAgeMs: z.int().min(0).optional(),
  maxEvents: z.int().min(1).max(MAX_PAGE).optional(),
  name: z.string(),
  /** Hold the poll up to this many ms until an event comes (`pollEventsHeld`); none answers at once. */
  wait: z.int().min(0).max(MAX_POLL_WAIT_MS).optional(),
});

/**
 * One source's new messages from row `from`, at most a page (`MAX_PAGE`: a bridge's backfill pages through, `hasMore`),
 * as `read` makes them: a row it skips (a newsletter, a draft) is no message. With no `from`, none: the cursor starts at
 * the source's end, now.
 */
function readNewMessages(
  s: ListenedSource,
  from: number | undefined,
  fallbackSince?: string,
  activeReplay?: ReplayCursor
) {
  if (activeReplay) {
    return readReplayFeed(
      s,
      fallbackSince,
      activeReplay,
      activeReplay.realEnd,
      false
    );
  }
  const { end, rows } = s.incoming(from);
  // No cursor yet, or Mail rebuilt its index (renumbered): when a portable `fallbackSince` is supplied (watch/alert
  // effective time), replay from `s.read(fallbackSince)` instead of jumping to `end` and dropping pending messages.
  if (from === undefined || from > end) {
    return fallbackSince !== undefined && fallbackSince.length > 0
      ? readReplayFeed(s, fallbackSince, undefined, end, from !== undefined)
      : {
          end,
          from: end,
          isCut: false,
          messages: [],
          truncated: from !== undefined,
        };
  }
  // A measured copy reads up to its clock: a later message waits for the clock to pass it.
  const now = clock().toISOString();
  const later = isMeasuredCopy() ? rows.findIndex((r) => r.at > now) : -1;
  const visible = later === -1 ? rows : rows.slice(0, later);
  const kept = visible.slice(0, MAX_PAGE);
  const since = kept.reduce((t, r) => (r.at < t ? r.at : t), kept[0]?.at ?? "");
  const until = kept.reduce((t, r) => (r.at > t ? r.at : t), kept[0]?.at ?? "");
  const before = until ? new Date(Date.parse(until) + 1) : undefined;
  const byId = new Map(
    (since ? deletedReadOf(s.name, s.read)(new Date(since), before) : []).map(
      (e) => [e.id, e]
    )
  );
  // Rows past the clock are not a cut page: `hasMore` would spin on them until the clock passes.
  const isCut = visible.length > kept.length;
  return {
    end: isCut || later !== -1 ? (kept.at(-1)?.row ?? from - 1) + 1 : end,
    from,
    isCut,
    messages: kept.flatMap((r) => {
      const e = byId.get(r.id);
      return e && !isLifeOutput(e) ? [[r.row, e] as [number, SourceEvent]] : [];
    }),
    truncated: false,
  };
}

/** Whether a chat is a group, as its source tells by its id alone (`group`); nothing for a source that can't tell. */
export const isGroupOf = (source: SourceName, chat: string) => {
  const { group } = sourceOf(source);
  return group ? { isGroup: group(chat) } : {};
};

/** Non-owner recipient refs on his own sent mail (`e.recipients`), resolved through `people`. */
const recipientRefsOf = (e: SourceEvent, people: People) => {
  if (!(e.fromMe && (e.recipients?.length ?? 0) > 0)) {
    return [];
  }
  const refs: string[] = [];
  for (const address of e.recipients ?? []) {
    const who = people.resolve(address);
    if (typeof who === "string" && who !== "" && who !== OWNER) {
      refs.push(people.refOf(who));
    }
  }
  return refs;
};

/** A message as a filter sees it: its writer (his own: the 1:1 chat's person, `messagePayloadOf`, and a sent mail's recipients) and its text. */
export const messageMatchableOf = (
  m: MessagePayload,
  e: SourceEvent,
  people: People
): Matchable => ({
  ...(typeof e.account === "string" && e.account !== ""
    ? { account: e.account }
    : {}),
  at: m.at,
  channel: m.source,
  chat: m.chat,
  fromMe: e.fromMe,
  ...isGroupOf(e.source, e.chat),
  people: [
    ...new Set([
      ...(typeof m.person === "string" && m.person !== "" ? [m.person] : []),
      ...recipientRefsOf(e, people),
    ]),
  ],
  text: e.text,
});

/**
 * The messages past `cursor` (none: start at now) that `item` makes something of, at most `max`, and the cursor past
 * them: one read for the connector's polls and the agent service's. A source that cannot be read keeps its place, so nothing it
 * wrote meanwhile is skipped.
 */
export async function readMessageEvents<T>(
  cursor: string | null | undefined,
  max: number,
  people: People,
  item: (m: MessagePayload, e: SourceEvent) => T | null,
  sources = listenedSources(),
  fallbackSince?: string
) {
  const { positions: at, replay: prevReplay } = parseMessageCursor(
    cursor ?? undefined
  );
  let truncated = false;
  let isCut = false;
  const replayFeeds = new Map<string, ReplayRead>();
  const feeds: (Source<SourceEvent> & { from: number })[] = sources.flatMap(
    (s) => {
      const from = at[s.name];
      try {
        const r = readNewMessages(s, from, fallbackSince, prevReplay[s.name]);
        lap(`new_messages.${s.name}`, r.messages.length);
        truncated ||= r.truncated;
        isCut ||= r.isCut;
        if ("replay" in r) {
          replayFeeds.set(s.name, r.replay);
        }
        return [
          { end: r.end, from: r.from, name: s.name, rows: () => r.messages },
        ];
      } catch (error) {
        log("source.read", {
          ...errorOf(error),
          ok: false,
          source: s.name,
          what: "events",
        });
        return from === undefined
          ? []
          : [{ end: from, from, name: s.name, rows: () => [] }];
      }
    }
  );
  const read = feeds.flatMap((f) => Array.from(f.rows(f.from), ([, e]) => e));
  // A chat's voice note is heard before it is matched, so a wait on words sees what was said; past the bound it goes
  // as it is (the arrival pass hears it).
  const chats = new Set(
    sources.filter((s) => s.kind === "chat").map((s) => s.name)
  );
  await Promise.race([
    hearVoiceNotes(read.filter((e) => chats.has(e.source))),
    Bun.sleep(HEAR_VOICE_NOTES_MS),
  ]).catch((error: unknown) =>
    log("source.read", { ...errorOf(error), ok: false, what: "voice notes" })
  );
  lap("voice_notes");
  // What a filter matches is the text every reader sees: its files' lines included.
  const shown = new Map(
    showFiles(read, readFiles()).map((e) => [eventKey(e), e])
  );
  lap("files", read.length);
  const page = feedPage(
    feeds,
    { ...at, ...Object.fromEntries(feeds.map((f) => [f.name, f.from])) },
    max,
    (_s, raw) => {
      const e = shown.get(eventKey(raw)) ?? raw;
      return item(messagePayloadOf(e, people), e);
    }
  );
  lap("match_messages", read.length);
  const finished = finishReplayCursor(page.cursor, prevReplay, replayFeeds);
  return {
    cursor: finished.cursor,
    hasMore: page.remaining > 0 || isCut || finished.hasMore,
    items: page.items,
    truncated,
  };
}

/** The messages matching `arguments` past `cursor`. */
export async function pollMessagesReceived(
  p: z.infer<typeof PollParams>,
  readable?: ListenedSource[],
  turnedOn?: ListenedSource[]
) {
  const sources = readable ?? listenedSources();
  const names =
    turnedOn?.map((s) => s.name) ??
    (readable ? sources.map((s) => s.name) : listenedNames());
  if (p.name !== MESSAGE_RECEIVED) {
    throw new EventPollError("not_found", `No event ${p.name}`, {
      kind: "event",
    });
  }
  const parsed = argumentsOf(names).safeParse(p.arguments);
  if (!parsed.success) {
    throw new EventPollError("invalid_params", z.prettifyError(parsed.error));
  }
  const window = windowRefusalOf(parsed.data);
  if (window) {
    throw new EventPollError("invalid_params", window);
  }
  const people = await readPeople();
  const isMatch = matcherOf(parsed.data, people);
  if (!isMatch) {
    throw new EventPollError(
      "invalid_params",
      unknownInFilterOf(parsed.data, people) ?? ""
    );
  }
  const read = await readMessageEvents(
    p.cursor,
    p.maxEvents ?? PAGE,
    people,
    (m, e) =>
      isMatch(messageMatchableOf(m, e, people))
        ? { data: m, eventId: m.id, name: MESSAGE_RECEIVED, timestamp: m.at }
        : null,
    sources
  );
  return {
    cursor: read.cursor,
    events: read.items,
    hasMore: read.hasMore,
    nextPollMs: NEXT_POLL_MS,
    resultType: "complete",
    truncated: read.truncated,
  };
}

/** Whether a source can wake an agent service wait: a listened app, or a chat app whose calls end (`call.ended`); never a retired one (GitHub), which gets nothing new. */
export const isWaitable = (s: Descriptor) =>
  isListened(s) || (s.kind === "chat" && !s.retired);

/**
 * The channels a wait may name: those Life knows (every app that can wake one, and the event channels) and those on
 * (the apps he turned on, readable this second or not, as `listenedNames`; the event channels that can be read), so
 * "off" and "unknown" differ.
 */
export const waitChannelsOf = (
  sources: { name: string }[] = enabledSources().filter(isWaitable),
  channels = EVENT_CHANNELS
) => ({
  known: [
    ...SOURCES.filter(isWaitable).map((s) => s.name),
    ...channels.map((c) => c.name),
  ],
  on: [
    ...sources.map((s) => s.name),
    ...channels
      .filter((c) => {
        const blocked = c.block();
        return blocked === null || blocked === "";
      })
      .map((c) => c.name),
  ],
});

import { z } from "zod";

import { clock, iso } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { Deletions } from "../memory/corrections/deletions";
import type { People } from "../memory/people/read-people";
import { readPeople } from "../memory/people/read-people";
import { decode, encode } from "../memory/store/page-cursor";
import { enabledSources } from "../memory/units/sources";
import { EventFilter } from "../records/registered-agent";
import type { CallPayload as CallRead } from "./ended-calls";
import {
  callMatchableOf,
  endedCallEventIdOf,
  readEndedCalls,
  readSettledCallsWithRecordings,
} from "./ended-calls";
import type { EventChannel } from "./event-channels";
import {
  CONVERSATION_RECORDED,
  EVENT_CHANNELS,
  isOnOrAfter,
  PAYMENT_BOOKED,
  SEEN_FOR,
  STAY_ARRIVED,
} from "./event-channels";
import type { Matchable } from "./event-match";
import { matcherOf, unknownInFilterOf } from "./event-match";
import {
  CALL_ENDED,
  DELIVERY,
  EventPollError,
  isWaitable,
  MessagePayload,
  waitChannelsOf,
} from "./events";
import { filterRefusalOf } from "./wait-filters";

// The connector's `call.ended`, `payment.booked`, `stay.arrived` and `conversation.recorded` (his yes of 4 Dec 2026): what Life's own agents
// wait on, for a paired agent, over the same readers, the same filter check (`filterRefusalOf`) and the same matcher.
// Facts only, as the agent service's wakes: a call's chat, people, span and turn refs; a payment's amount, currency and
// category; an arrival's time and coordinates; a conversation's span, people and first turn. Never words: the agent reads them itself (`fetch`, `read_payments`,
// `read_places_visited`), as it already may.
// Each read looks back (calls 7 days, payments 35, arrivals 48 h) since a sync can come late, so the cursor is not an
// instant: it is when the poll started (`since`) and the ids it already handed (`seen`), each kept past every read's
// look-back (`SEEN_FOR`). Life keeps nothing.

/** How often an agent should poll these: they come minutes after the fact. */
const CHANNEL_POLL_MS = 60_000;

/** The cursor: when the poll started, and each id handed (or matching at the start), with its instant or day. */
const Cursor = z.object({
  seen: z.record(z.string(), z.string()),
  since: z.int(),
});
type Cursor = z.infer<typeof Cursor>;
const EMPTY: Cursor = { seen: {}, since: 0 };

/** One event a poll reads, as the matcher sees it and as it is handed. */
interface ReadEvent {
  at?: string;
  /** A call's, to hear before it goes out. */
  call?: CallRead;
  day?: string;
  eventId: string;
  matchable: Matchable;
  payload: unknown;
  ref?: string;
}

const CallRecordings = z
  .array(
    z.object({
      conversation: z
        .string()
        .describe("The voice server's id of the conversation, as it is now"),
      lastAt: z.iso
        .datetime()
        .describe("When the last of its turns overlapping the call began"),
      turn: z
        .string()
        .describe(
          "A recorded turn's ref: `fetch` it with `at` and `until` set to the call's span for what was said"
        ),
      turns: z.int().describe("How many turns of this conversation overlap it"),
    })
  )
  .describe(
    "Empty when the voice server holds none of it (not recorded): no words will come; one recording landing later sends the call again with it"
  );

const CallPayload = MessagePayload.extend({
  answeredElsewhere: z
    .literal(true)
    .optional()
    .describe(
      "He picked it up on another device: its `until` is the end of the conversation recorded with it, which may run on past the call"
    ),
  people: z.array(z.string()).describe("Who was on it (person:<id>)"),
  recordings: CallRecordings,
  until: z.iso.datetime().describe("When it ended; `at` is when it began"),
  video: z.boolean(),
});

/** The chat apps whose calls a wait may name: on, and able to wake one, readable this second or not. */
const callAppsOf = () =>
  enabledSources()
    .filter((s) => s.kind === "chat" && isWaitable(s))
    .map((s) => s.name);

const callArgumentsOf = (apps: string[]) => {
  const [first, ...rest] = apps;
  return EventFilter.pick({
    after: true,
    before: true,
    chat: true,
    is_group: true,
    person: true,
  })
    .extend({
      channels: z
        .array(first !== undefined ? z.enum([first, ...rest]) : z.never())
        .optional()
        .describe("Only these apps; every one by default"),
    })
    .strict();
};

/** An event channel's arguments: its words, a window, its quantities, a place when its events hold one, a person when they say who was on them. */
const channelArgumentsOf = (c: EventChannel) => {
  const [firstQuantity, ...restQuantities] = c.quantities;
  return EventFilter.pick({
    after: true,
    before: true,
    text_matches: true,
    ...(c.hasPeople ? { person: true } : {}),
    ...(c.quantities.length ? { above: true, below: true } : {}),
    ...(c.hasPoint ? { latitude: true, longitude: true, radius_m: true } : {}),
  })
    .extend(
      firstQuantity !== undefined
        ? {
            quantity: z
              .enum([firstQuantity, ...restQuantities])
              .optional()
              .describe(
                "A quantity it holds, compared with `above` and `below`"
              ),
          }
        : {}
    )
    .strict();
};

const CHANNEL_ABOUT: Record<string, string> = {
  [CONVERSATION_RECORDED]:
    "A recorded conversation of {{owner}}'s (the lifelog): its id, its span (`at` to `until`), who was on it (person:<id>) and its first turn's ref (`turn`), never a word.",
  [PAYMENT_BOOKED]:
    "A payment booked in {{owner}}'s accounts, money out or in: its amount, currency, EUR, whether it is spending, the money app's category, its day (and time when known), never the merchant or {{owner}}'s note.",
  [STAY_ARRIVED]:
    "{{owner}}'s arrival at a place: when, and its coordinates, never the place's name.",
};

/** `events/list`'s lines for these events. */
export const channelEventTypes = (channels = EVENT_CHANNELS) => [
  {
    delivery: DELIVERY,
    description:
      "A call of {{owner}}'s that ended (phone, FaceTime or a chat app), once the voice server holds its words or has moved past it unrecorded (`recordings` empty): the chat, who was on it, its span (`at` to `until`) and where its recorded turns are (`recordings`), never a word. For what was said, `fetch` a `recordings[].turn` ref with `at` and `until` set to the call's span. Name the chat or person: a bare filter wakes on every call.",
    inputSchema: z.toJSONSchema(callArgumentsOf(callAppsOf()), { io: "input" }),
    name: CALL_ENDED,
    payloadSchema: z.toJSONSchema(CallPayload),
  },
  ...channels.map((c) => ({
    delivery: DELIVERY,
    description: `${CHANNEL_ABOUT[c.event] ?? ""} ${c.about}.`.trim(),
    inputSchema: z.toJSONSchema(channelArgumentsOf(c), { io: "input" }),
    name: c.event,
    // ponytail: loose; each channel's payload is its own (`event-channels.ts`). Typed when a client needs it.
    payloadSchema: z.toJSONSchema(z.record(z.string(), z.unknown())),
  })),
];

/** The names `pollChannelEvents` answers. */
export const isChannelEvent = (name: string, channels = EVENT_CHANNELS) =>
  name === CALL_ENDED || channels.some((c) => c.event === name);

/** What a poll of `name` reads: its filter from `args`, and its events over the look-back to `now`. */
function pollOf(
  name: string,
  args: Record<string, unknown>,
  channels: EventChannel[],
  readCalls: typeof readEndedCalls
) {
  const parse = <T>(schema: z.ZodType<T>) => {
    const r = schema.safeParse(args);
    if (!r.success) {
      throw new EventPollError("invalid_params", z.prettifyError(r.error));
    }
    return r.data;
  };
  if (name === CALL_ENDED) {
    return {
      filter: EventFilter.parse(parse(callArgumentsOf(callAppsOf()))),
      read: (now: number, people: People): Promise<ReadEvent[]> =>
        Promise.resolve(
          readCalls(people, undefined, now).map((call) => ({
            at: call.until,
            call,
            eventId: `${call.id}.ended`,
            matchable: callMatchableOf(call),
            payload: call,
          }))
        ),
    };
  }
  const c = channels.find((x) => x.event === name);
  if (!c) {
    throw new EventPollError("not_found", `No event ${name}`, {
      kind: "event",
    });
  }
  const filter = EventFilter.parse({
    ...parse(channelArgumentsOf(c)),
    channels: [c.name],
  });
  return {
    filter,
    read: (
      now: number,
      people: People,
      hiddenOf: () => Deletions
    ): Promise<ReadEvent[]> => c.read(now, [filter], people, hiddenOf),
  };
}

/**
 * `events/poll` for `call.ended` and the event channels' events (`payment.booked`, `stay.arrived`, `conversation.recorded`): the events matching `arguments` since the
 * cursor's start, each once. No cursor starts at now: what matches already is only marked seen. A call goes out once
 * its words are heard or it is settled unrecorded (`readSettledCallsWithRecordings`); until then it is asked again. A read that fails keeps the cursor.
 */
export async function pollChannelEvents(
  p: {
    arguments: Record<string, unknown>;
    cursor: string | null;
    name: string;
  },
  hiddenOf: () => Deletions,
  channels = EVENT_CHANNELS,
  readCalls = readEndedCalls,
  hear: (calls: ReadEvent[]) => Promise<ReadEvent[]> = hearCalls
) {
  const poll = pollOf(p.name, p.arguments, channels, readCalls);
  const { filter } = poll;
  const heardOf = (events: ReadEvent[]) =>
    p.name === CALL_ENDED ? hear(events) : Promise.resolve(events);
  const refusal = filterRefusalOf(
    filter,
    waitChannelsOf(undefined, channels),
    channels
  );
  if (typeof refusal === "string" && refusal !== "") {
    throw new EventPollError("invalid_params", refusal);
  }
  const people = await readPeople();
  const isMatch = matcherOf(filter, people);
  if (!isMatch) {
    throw new EventPollError(
      "invalid_params",
      unknownInFilterOf(filter, people) ?? ""
    );
  }
  const now = clock().getTime();
  const cursor =
    typeof p.cursor === "string" && p.cursor !== ""
      ? decode(p.cursor, Cursor, EMPTY)
      : null;
  const since = cursor?.since ?? now;
  const answer = (seen: Cursor["seen"] | null, out: ReadEvent[]) => ({
    cursor: seen ? encode({ seen, since }) : null,
    events: out.map((e) => ({
      data: e.payload,
      eventId: e.eventId,
      name: p.name,
      timestamp: e.at ?? e.day ?? iso(now),
    })),
    hasMore: false,
    nextPollMs: CHANNEL_POLL_MS,
    resultType: "complete",
    truncated: false,
  });
  let matching: ReadEvent[];
  let handed: ReadEvent[];
  try {
    matching = (await poll.read(now, people, hiddenOf)).filter(
      (e) => isOnOrAfter(e, iso(since)) && isMatch(e.matchable)
    );
    const isNew = (e: ReadEvent) => !(cursor && e.eventId in cursor.seen);
    // A call is asked by its `.ended` id, and goes out by the outcome's (`endedCallEventIdOf`).
    handed = cursor
      ? (await heardOf(matching.filter(isNew))).filter(isNew)
      : [];
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, what: p.name });
    // A first poll that could not read starts again from no cursor, so nothing before it is ever handed.
    return answer(cursor?.seen ?? null, []);
  }
  // A first poll only marks what matches already. An id is kept past every read's look-back, never by its presence
  // in this read: a source unreadable for a while would hand its events again.
  const kept = Object.entries(cursor?.seen ?? {}).filter(
    ([, at]) => Date.parse(at) >= now - SEEN_FOR
  );
  return answer(
    Object.fromEntries([
      ...kept,
      ...(cursor ? handed : matching).map((e): [string, string] => [
        e.eventId,
        e.at ?? e.day ?? iso(now),
      ]),
    ]),
    handed
  );
}

/** The calls whose words are heard, each with its `recordings`. */
async function hearCalls(events: ReadEvent[]): Promise<ReadEvent[]> {
  const heard = new Map(
    (
      await readSettledCallsWithRecordings(
        events.flatMap((e) => (e.call ? [e.call] : []))
      )
    ).map((c) => [c.id, c])
  );
  return events.flatMap((e) => {
    const call = e.call && heard.get(e.call.id);
    return call
      ? [{ ...e, eventId: endedCallEventIdOf(call), payload: call }]
      : [];
  });
}

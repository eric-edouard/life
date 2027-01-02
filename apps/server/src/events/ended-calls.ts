import { existsSync } from "node:fs";

import { clock, DAY, iso } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { People } from "../memory/people/read-people";
import { overlappingPhoneCallsOf } from "../memory/people/voice-naming";
import {
  deletedReadOf,
  enabledSources,
  readySources,
} from "../memory/units/sources";
import { callSpanOf } from "../memory/units/unit-lines";
import type { EventFilter } from "../records/registered-agent";
import type { SourceEvent } from "../records/source";
import type { Descriptor } from "../sources/shared/contract";
import {
  pickedUpCallEndOf,
  recordingsOf,
} from "../voice-server/voice-server-speech";
import {
  readStore,
  storeFiles,
  WATCH,
  withStore,
} from "../voice-server/voice-store";
import { EVENT_CHANNELS, OWNER_DAY_CHANNEL_NAME } from "./event-channels";
import type { Matchable } from "./event-match";
import type { ListenedSource, MessagePayload } from "./events";
import { isGroupOf, isWaitable, messagePayloadOf } from "./events";

// Calls of his that ended (`call.ended`): read from each chat app's own records, heard once the voice server holds
// their words. One reader for the agent service's wakes (`pollCalls`) and the connector's poll (`channel-events-poll.ts`).

/** How far back an ended call can be recovered: each poll asks again, so a late pendant sync still wakes. */
export const CALLS_BACK = 7 * DAY;

/**
 * A call that ended, as `call.ended` says it: its message's payload, when it ended, whether it had video, who was on it,
 * and whether he picked it up on another device (its end then the voice store's, `pickedUpCallEndOf`).
 */
export interface CallPayload extends MessagePayload {
  answeredElsewhere?: true;
  people: string[];
  until: string;
  video: boolean;
}

const EVENT_CHANNEL_NAMES = new Set([
  ...EVENT_CHANNELS.map((c) => c.name),
  OWNER_DAY_CHANNEL_NAME,
]);

/**
 * The calls wait filter `f` hears, as a filter, or null for none (his decision of 7 Dec 2026: watching someone hears
 * their calls): one naming a person hears that person's calls in any app, one naming a chat (and no person) that chat's,
 * each within its window, whatever its words, side, account or group. Any other hears the calls its own keys let
 * through: none with words, his own side or an account (a call has none). None for a quantity, a place, or only event
 * channels. One rule for the agent service's call wakes (`pollCalls`) and what a wait is shown to hear (`messageLineOf`). Pure.
 */
export const callFilterOf = (f: EventFilter): EventFilter | null => {
  const hasText = (s: string | undefined): s is string =>
    s !== undefined && s !== "";
  const apps = f.channels?.filter((n) => !EVENT_CHANNEL_NAMES.has(n));
  if (hasText(f.quantity) || f.latitude !== undefined || apps?.length === 0) {
    return null;
  }
  const window = {
    ...(hasText(f.after) ? { after: f.after } : {}),
    ...(hasText(f.before) ? { before: f.before } : {}),
  };
  if (hasText(f.person) || hasText(f.chat)) {
    return hasText(f.person)
      ? { person: f.person, ...window }
      : { chat: f.chat, ...window };
  }
  return hasText(f.text_matches) || f.from_me === true || hasText(f.account)
    ? null
    : f;
};

/** A call as a filter sees it: who was on it, never who dialed; not his own message and no text. */
export const callMatchableOf = (c: CallPayload): Matchable => ({
  at: c.at,
  channel: c.source,
  chat: c.chat,
  ...isGroupOf(c.source, c.chat),
  people: c.people,
  until: c.until,
});

/** The chat apps that are on, readable and waitable: where calls are, whether or not they say what came after a row (the phone's don't). */
const chatSources = () =>
  readySources().filter(
    (s): s is Descriptor & { kind: "chat"; read: ListenedSource["read"] } =>
      s.kind === "chat" && isWaitable(s)
  );

type CallSource = Pick<ListenedSource, "name" | "read"> & {
  readEnded?: (since: Date, through: Date) => SourceEvent[];
};

/**
 * Calls ending in the past week, newest first. Sources with an end reader recover them regardless of when they started.
 * A call he picked up on another device has no length here: it ends as the voice store says (`pickedUpCallEndOf`).
 */
export function readEndedCalls(
  people: People,
  sources: CallSource[] = chatSources(),
  now = clock().getTime(),
  watchDir = WATCH
): CallPayload[] {
  const contextSince = new Date(now - CALLS_BACK - DAY);
  const contextStart = contextSince.toISOString();
  const reads = sources.map((s) => {
    try {
      const { readEnded } = s;
      return readEnded
        ? deletedReadOf(s.name, (since) => readEnded(since, new Date(now)))(
            new Date(now - CALLS_BACK)
          )
        : deletedReadOf(s.name, s.read)(contextSince, new Date(now + 1));
    } catch (error) {
      log("source.read", {
        ...errorOf(error),
        ok: false,
        source: s.name,
        what: "calls",
      });
      return [];
    }
  });
  const pickedUp = pickedUpSpansOf(
    reads.flat().flatMap((e) => (e.phoneCall?.answeredElsewhere ? [e.at] : [])),
    watchDir
  );
  return reads
    .flatMap((events) => {
      // One source's read: its events' chats are keyed by `chat` alone.
      const chats = Map.groupBy(events, (e) => e.chat);
      return events.flatMap((e) => {
        const call = e.phoneCall;
        const span = call?.answeredElsewhere
          ? pickedUp.get(e.at)
          : call?.seconds !== undefined && call.seconds !== 0
            ? callSpanOf(e)
            : undefined;
        if (
          call === undefined ||
          span === undefined ||
          Date.parse(span.until) > now ||
          Date.parse(span.until) < now - CALLS_BACK
        ) {
          return [];
        }
        const { at, until } = span;
        return [
          {
            ...messagePayloadOf(e, people),
            ...(call.answeredElsewhere && { answeredElsewhere: true as const }),
            at,
            people: overlappingPhoneCallsOf(
              (chats.get(e.chat) ?? []).filter(
                (other) => other === e || other.at >= contextStart
              ),
              at,
              until,
              people,
              e
            ).people.map((p) => people.refOf(p)),
            until,
            video: call.video,
          },
        ];
      });
    })
    .sort((a, b) => b.until.localeCompare(a.until));
}

/** The span of each call rung at one of `rings` and picked up on another device, by the voice store, once known. */
function pickedUpSpansOf(rings: string[], watchDir: string) {
  const spans = new Map<string, { at: string; until: string }>();
  if (rings.length === 0 || !canHearCalls(watchDir)) {
    return spans;
  }
  let store: ReturnType<typeof readStore> | undefined;
  try {
    store = readStore(watchDir);
    for (const rang of rings) {
      const at = iso(Date.parse(rang));
      const until = pickedUpCallEndOf(store, at);
      if (typeof until === "string" && until !== "") {
        spans.set(rang, { at, until });
      }
    }
  } catch (error) {
    log("source.read", {
      ...errorOf(error),
      ok: false,
      what: "picked-up calls",
    });
  } finally {
    store?.close();
  }
  return spans;
}

/** A heard call's event id: a call not recorded goes out under its own, so a recording landing later still goes out. */
export const endedCallEventIdOf = (c: { id: string; recordings: Recordings }) =>
  `${c.id}.${c.recordings.length ? "ended" : "unrecorded"}`;

/** The recordings lookup's result for one call: each conversation overlapping it, its first turn's ref and how many. */
export type Recordings = NonNullable<ReturnType<typeof recordingsOf>>;

/** Whether a call's words can be heard at all: voice is on and its store exists. */
export const canHearCalls = (watchDir = WATCH) =>
  enabledSources().some((s) => s.kind === "voice") &&
  existsSync(storeFiles(watchDir).file);

/**
 * Each call of `calls` the voice server has settled (`recordingsOf`), with its recordings: none when it was not recorded.
 * A call not settled yet (no turn inside and the store not past it, or one still to come) is left out, to be asked
 * again. None while voice is off or has no store yet.
 */
export async function readSettledCallsWithRecordings<
  T extends Pick<CallPayload, "at" | "id" | "until">,
>(calls: T[], watchDir = WATCH): Promise<(T & { recordings: Recordings })[]> {
  if (calls.length === 0 || !canHearCalls(watchDir)) {
    return [];
  }
  return await withStore(
    (store) =>
      calls.flatMap((c) => {
        const recordings = recordingsOf(store, c.at, c.until);
        return recordings ? [{ ...c, recordings }] : [];
      }),
    () => readStore(watchDir)
  );
}

import { existsSync } from "node:fs";
import { clock, DAY } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/names";
import { overlappingPhoneCallsOf } from "../memory/naming-context";
import { deletedReadOf, enabledSources, readySources } from "../memory/sources";
import { callSpanOf } from "../memory/units";
import type { People } from "../memory/who";
import type { SourceEvent } from "../records/source";
import type { Descriptor } from "../sources/contract";
import {
  readStore,
  storeFiles,
  WATCH,
  withStore,
} from "../sources/voice-server";
import { recordingsOf } from "../sources/voice-server-speech";
import type { Matchable } from "./event-match";
import {
  isGroupOf,
  isWaitable,
  type MessagePayload,
  type Messaging,
  messagePayloadOf,
} from "./events";

// Calls of his that ended (`call.ended`): read from each chat app's own records, heard once the voice server holds
// their words. One reader for the desk's wakes (`pollCalls`) and the connector's poll (`channel-events-poll.ts`).

/** How far back an ended call can be recovered: each poll asks again, so a late pendant sync still wakes. */
export const CALLS_BACK = 7 * DAY;

/** A call that ended, as `call.ended` says it: its message's payload, when it ended, whether it had video, who was on it. */
export interface CallPayload extends MessagePayload {
  people: string[];
  until: string;
  video: boolean;
}

/** A call as a filter sees it: who was on it, never who dialed; not his own message and no text. */
export const callMatchableOf = (c: CallPayload): Matchable => ({
  at: c.at,
  channel: c.source,
  chat: c.chat,
  ...isGroupOf(c.source as SourceName, c.chat),
  people: c.people,
  until: c.until,
});

/** The chat apps that are on, readable and waitable: where calls are, whether or not they say what came after a row (the phone's don't). */
const chatSources = () =>
  readySources().filter(
    (s): s is Descriptor & { kind: "chat"; read: Messaging["read"] } =>
      s.kind === "chat" && isWaitable(s)
  );

type CallSource = Pick<Messaging, "name" | "read"> & {
  readEnded?: (since: Date, through: Date) => SourceEvent[];
};

/** Calls ending in the past week, newest first. Sources with an end reader recover them regardless of when they started. */
export function readEndedCalls(
  people: People,
  sources: CallSource[] = chatSources(),
  now = clock().getTime()
): CallPayload[] {
  const contextSince = new Date(now - CALLS_BACK - DAY);
  const contextStart = contextSince.toISOString();
  return sources
    .flatMap((s) => {
      let events: SourceEvent[];
      try {
        const { readEnded } = s;
        events = readEnded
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
      // One source's read: its events' chats are keyed by `chat` alone.
      const chats = Map.groupBy(events, (e) => e.chat);
      return events.flatMap((e) => {
        if (!e.phoneCall?.seconds) {
          return [];
        }
        const span = callSpanOf(e);
        if (
          !span ||
          Date.parse(span.until) > now ||
          Date.parse(span.until) < now - CALLS_BACK
        ) {
          return [];
        }
        const { at, until } = span;
        return [
          {
            ...messagePayloadOf(e, people),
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
            video: e.phoneCall.video,
          },
        ];
      });
    })
    .sort((a, b) => b.until.localeCompare(a.until));
}

/** The recordings lookup's result for one call: each conversation overlapping it, its first turn's ref and how many. */
export type Recordings = NonNullable<ReturnType<typeof recordingsOf>>;

/** Whether a call's words can be heard at all: voice is on and its store exists. */
export const canHearCalls = (watchDir = WATCH) =>
  enabledSources().some((s) => s.kind === "voice") &&
  existsSync(storeFiles(watchDir).file);

/**
 * Each call of `calls` whose words the voice server holds now (`recordingsOf`), with them; a call not heard yet (no
 * turn inside, or one still to come) is left out, to be asked again. None while voice is off or has no store yet.
 */
export async function heardCallsOf<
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

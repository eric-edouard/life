import { clock, DAY, HOUR, MIN } from "../../core/clock";
import type { FileCursor } from "../../core/jsonl";
import { readLogSince } from "../../core/jsonl";
import { CHAT_CHANGES } from "../../core/paths";
import { withReadOnlyDb } from "../../core/sqlite";
import type { StylePeople } from "../../memory/communication-styles/communication-style-read";
import {
  chatOfRef,
  messagingOfSource,
  readCanonicalChatRef,
  readOnce,
  readStyleOf,
  readStylePeople,
  styleTargetOfChat,
} from "../../memory/communication-styles/communication-style-read";
import type { StyleMade } from "../../memory/communication-styles/communication-styles";
import { makeCommunicationStyle } from "../../memory/communication-styles/communication-styles";
import type { StyleWant } from "../../memory/communication-styles/record-style-wants";
import {
  STYLE_WANTS,
  WANT_KEPT,
  dropStyleWants,
  readStyleWants,
} from "../../memory/communication-styles/record-style-wants";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import {
  agentQuestionsNow,
  sentDraftsNow,
} from "../../memory/owner-requests/submitted-requests";
import { chatRefOf } from "../../memory/refs/refs";
import { isLocked, locked } from "../../memory/store/memory-lock";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatChange } from "../messaging/chat-changes";
import { CHAT_CHANGES_SCHEMA } from "../messaging/chat-changes";

// The one maker of a wanted communication style (glossary "style want"), and the refresh of a style on events: a
// watcher job (`watch-jobs.ts`). Each pass makes the wants first, then the event refreshes that came due, each
// under the memory lock (`locked`), model call included, as the night makes them; while a run holds it, nothing is
// made and the next pass (10 s on) tries again. Wants settled are dropped from `style-wants.jsonl` under the appenders'
// own turn (`dropStyleWants`), so no want appended meanwhile is lost. One pass at a time in one process: two wants for
// one ref, from any process, make one call. A failed want is tried again `RETRY_FAILED` on, `TRIES` calls at most in a
// process, and dropped `WANT_KEPT` after its line (drafts stop waiting on it after `DRAFTS_WAIT`); a failed event
// refresh is dropped at once (the next event brings it back).
//
// Events, read past cursors kept by the pass (a pass reads only what is new, whatever the history's length):
// `chat-changes.sqlite`'s `message` rows past its `seq` (the chats that moved), each counted from its style's `built` on
// the chat's `(chat, at)` index, at most `NEW_MESSAGES` rows; and `requests-for-owner.jsonl`'s lines past its byte offset: his
// sent typed card, his hand edit. Each due `DEBOUNCE` after the last; a target made within a day is not made again; at
// most `REFRESHES_AN_HOUR` event refreshes an hour.

/** How often the job runs: a want is made within it outside a night run, and a held lock is tried again after it. */
export const STYLE_REFRESH_EVERY = 10_000;
/** How long after the last event a refresh waits, so a burst of sends or messages makes one. */
const DEBOUNCE = 10 * MIN;
/** New messages in a chat since its style was made that refresh it. */
const NEW_MESSAGES = 30;
/** The most event refreshes an hour (never a want). */
const REFRESHES_AN_HOUR = 20;
/** How long a failed want waits before it is tried again. */
const RETRY_FAILED = 10 * MIN;
/** The most calls a want gets in one process. */
const TRIES = 3;

/** What a pass reads and does, each injectable for tests. */
export interface StyleRefreshDeps {
  cards: () => readonly Pick<
    SubmittedRequestForOwner,
    "draft" | "id" | "origin"
  >[];
  changesPath: string;
  /** Runs `run` under the memory lock, or gives null without running while a run holds it. */
  locked: <T>(run: () => Promise<T>) => Promise<T | null>;
  make: (want: Pick<StyleWant, "ref" | "sample">) => Promise<StyleMade>;
  messagingOf: (source: string) => MessagingReads | undefined;
  now: () => Date;
  ownerRequestsPath: string;
  people: () => Promise<StylePeople>;
  wantsPath: string;
}

const depsNow = (): StyleRefreshDeps => ({
  cards: () =>
    agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
  changesPath: CHAT_CHANGES,
  ownerRequestsPath: OWNER_REQUESTS,
  // Quiet while a run holds it: `locked` would say so every 10 s of a night.
  locked: (run) => (isLocked() ? Promise.resolve(null) : locked(run)),
  make: (want) => makeCommunicationStyle(want, { sentDrafts: sentDraftsNow }),
  messagingOf: messagingOfSource,
  now: clock,
  people: readStylePeople,
  wantsPath: STYLE_WANTS,
});

interface Due {
  at: number;
  sample: string;
}

/** The maker's state across passes, and its pass. */
export function styleRefresher(deps: StyleRefreshDeps = depsNow()) {
  let cursor: { requestsForOwner?: FileCursor; seq: number } | undefined;
  const due = new Map<string, Due>();
  const refreshed: number[] = [];
  const failed = new Map<string, { at: number; count: number }>();
  let running = false;

  /** The events past the cursors, each due `DEBOUNCE` on; a first pass or cursor reset takes EOF only (no historical re-run). */
  async function readEvents(now: Date) {
    const changes = readChangedChats(deps.changesPath, cursor?.seq);
    const requestsForOwner = readLogSince(
      deps.ownerRequestsPath,
      cursor?.requestsForOwner,
      SubmittedRequestEvent,
      "tail"
    );
    cursor = { requestsForOwner: requestsForOwner.cursor, seq: changes.to };
    if (changes.chats.length === 0 && requestsForOwner.rows.length === 0) {
      return;
    }
    const people = readOnce(deps.people);
    const later = now.getTime() + DEBOUNCE;
    const targetsOf = (named: readonly string[]) =>
      Promise.all(
        named.map(async (n) => {
          const chatRef = readCanonicalChatRef(n, deps.messagingOf);
          return {
            chatRef,
            ref: await styleTargetOfChat(
              chatRef,
              people,
              deps.messagingOf,
              now
            ),
          };
        })
      );
    for (const { chatRef, ref } of await targetsOf(changes.chats)) {
      const style = readStyleOf(ref);
      if (
        style &&
        !due.has(ref) &&
        newSince(chatRef, style.built) >= NEW_MESSAGES
      ) {
        due.set(ref, { at: later, sample: chatRef });
      }
    }
    for (const { chatRef, ref } of await targetsOf(
      hisWritingIn(requestsForOwner.rows, deps.cards)
    )) {
      due.set(ref, { at: later, sample: chatRef });
    }
  }

  /** A chat's messages since `built`, counted on its index, at most `NEW_MESSAGES`. */
  function newSince(chatRef: string, built: string) {
    const { chat, source } = chatOfRef(chatRef);
    return (
      deps
        .messagingOf(source)
        ?.page(chat, { after: { at: built, id: "" } }, NEW_MESSAGES).length ?? 0
    );
  }

  /** The wants to try now (and those past `WANT_KEPT`, to drop), then the event refreshes due now, made within a day's and an hour's limits. */
  function workOf(now: Date) {
    const t = now.getTime();
    const all = readStyleWants(deps.wantsPath);
    const expired = all
      .filter((w) => t - Date.parse(w.at) >= WANT_KEPT)
      .map((w) => w.ref);
    const wants = [
      ...new Map(
        all
          .filter((w) => {
            const f = failed.get(w.ref);
            return !f || (f.count < TRIES && t - f.at >= RETRY_FAILED);
          })
          .map((w) => [w.ref, { ref: w.ref, sample: w.sample, want: true }])
      ).values(),
    ];
    while (refreshed.length > 0 && (refreshed[0] ?? 0) <= t - HOUR) {
      refreshed.shift();
    }
    const events = [...due]
      .filter(([ref, d]) => d.at <= t && !wants.some((w) => w.ref === ref))
      .flatMap(([ref, d]) => {
        const built = readStyleOf(ref)?.built;
        if (
          built !== undefined &&
          built !== "" &&
          t - Date.parse(built) < DAY
        ) {
          due.delete(ref);
          return [];
        }
        return [{ ref, sample: d.sample, want: false }];
      })
      .slice(0, Math.max(0, REFRESHES_AN_HOUR - refreshed.length));
    return { expired, work: [...wants, ...events] };
  }

  /** What a call came to, kept: a failed want counted, an event refresh done with, failed or not. Whether its want is settled. */
  function afterCall(w: { ref: string; want: boolean }, made: StyleMade) {
    const t = deps.now().getTime();
    due.delete(w.ref);
    if (made === "failed") {
      if (w.want) {
        const count = (failed.get(w.ref)?.count ?? 0) + 1;
        failed.set(w.ref, { at: t, count });
      }
      return false;
    }
    if (!w.want && made === "made") {
      refreshed.push(t);
    }
    return true;
  }

  return async function refreshStyles() {
    if (running) {
      return;
    }
    running = true;
    const settled = new Set<string>();
    try {
      const now = deps.now();
      await readEvents(now);
      const { expired, work } = workOf(now);
      for (const ref of expired) {
        settled.add(ref);
      }
      for (const w of work) {
        const made = await deps.locked(() => deps.make(w));
        if (made === null) {
          break;
        }
        if (afterCall(w, made)) {
          settled.add(w.ref);
        }
      }
    } finally {
      if (settled.size > 0) {
        await dropStyleWants(settled, deps.wantsPath);
      }
      running = false;
    }
  };
}

/** The chats with a fact of one of `kinds` past `after` (none on a first read), and the newest `seq`. */
export function readChangedChats(
  path: string,
  after: number | undefined,
  kinds: readonly ChatChange[] = ["message"]
) {
  return withReadOnlyDb(
    path,
    (db) => {
      const to =
        db
          .query<{ seq: number | null }, []>(
            "select max(seq) as seq from changes"
          )
          .get()?.seq ?? 0;
      // A file rebuilt behind the cursor starts again from its end.
      if (after === undefined || after > to) {
        return { chats: [] as string[], to };
      }
      const rows = db
        .query<{ changes: string; chat: string }, [number]>(
          "select chat, changes from changes where seq > ? and chat is not null order by seq"
        )
        .all(after);
      return {
        chats: [
          ...new Set(
            rows
              .filter((r) => {
                const parsed: unknown = JSON.parse(r.changes);
                return (
                  Array.isArray(parsed) &&
                  parsed.some(
                    (c): c is ChatChange =>
                      typeof c === "string" && kinds.some((kind) => kind === c)
                  )
                );
              })
              .map((r) => r.chat)
          ),
        ],
        to,
      };
    },
    { chats: [], to: after ?? 0 },
    CHAT_CHANGES_SCHEMA
  );
}

/** The chats his own writing went into in `parsed`: a typed card of his sent, a hand edit of a card. */
function hisWritingIn(
  parsed: readonly Record<string, unknown>[],
  cards: StyleRefreshDeps["cards"]
) {
  const chatOf = (d: { draft?: { channel?: string; chat?: string } }) =>
    d.draft?.channel !== undefined &&
    d.draft.channel !== "" &&
    d.draft.chat !== undefined &&
    d.draft.chat !== ""
      ? [chatRefOf(d.draft.channel, d.draft.chat)]
      : [];
  const edits = parsed.flatMap((l) => {
    if (l.kind !== "draft-edited") {
      return [];
    }
    const draft =
      typeof l.draft === "object" && l.draft !== null ? l.draft : undefined;
    const channel =
      draft !== undefined &&
      "channel" in draft &&
      typeof draft.channel === "string"
        ? draft.channel
        : undefined;
    const chat =
      draft !== undefined && "chat" in draft && typeof draft.chat === "string"
        ? draft.chat
        : undefined;
    return chatOf({ draft: { channel, chat } });
  });
  const sentIds = new Set(
    parsed.flatMap((l) =>
      l.kind === "sent" && typeof l.id === "string" ? [l.id] : []
    )
  );
  const typed =
    sentIds.size > 0
      ? cards().flatMap((d) =>
          sentIds.has(d.id) && d.origin === "typed" ? chatOf(d) : []
        )
      : [];
  return [...new Set([...edits, ...typed])];
}

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { clock, DAY, HOUR, MIN } from "../core/clock";
import { CHAT_CHANGES } from "../core/paths";
import {
  canonicalChatRefOf,
  chatOfRef,
  dropStyleWants,
  messagingOfSource,
  readOnce,
  readStyleOf,
  readStylePeople,
  readStyleWants,
  STYLE_WANTS,
  type StylePeople,
  type StyleWant,
  styleTargetOfChat,
} from "../memory/communication-style-read";
import {
  makeCommunicationStyle,
  type StyleMade,
} from "../memory/communication-styles";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../memory/decisions/agent-questions";
import { isLocked, locked } from "../memory/memory-lock";
import { chatRefOf } from "../memory/refs";
import { withMissingTablesEmpty, withReadOnlyDb } from "../sources/chat-reads";
import type { MessagingReads } from "../sources/contract";
import { CHAT_CHANGES_SCHEMA } from "./chat-changes";

// The one maker of a wanted communication style (glossary "style want"), and the refresh of a style on events: a
// watcher job (`watch-jobs.ts`). Each pass makes the wants first (no cap), then the event refreshes that came due, each
// under the memory lock (`locked`), model call included, as the night makes them; while a run holds it, nothing is
// made and the next pass (10 s on) tries again. Wants settled are dropped from `style-wants.jsonl` under the appenders'
// own turn (`dropStyleWants`), so no want appended meanwhile is lost. One pass at a time in one process: two wants for
// one ref, from any process, make one call.
//
// Events, read past cursors kept by the pass (a pass reads only what is new, whatever the history's length):
// `chat-changes.sqlite`'s `message` rows past its `seq` (the chats that moved), each counted from its style's `built` on
// the chat's `(chat, at)` index, at most `NEW_MESSAGES` rows; and `decisions.jsonl`'s lines past its byte offset: his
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
/** How long a failed call waits before its want or event refresh is tried again. */
const RETRY_FAILED = 10 * MIN;

/** What a pass reads and does, each injectable for tests. */
export interface StyleRefreshDeps {
  cards: () => readonly Pick<AgentQuestion, "draft" | "id" | "origin">[];
  changesPath: string;
  decisionsPath: string;
  /** Runs `run` under the memory lock, or gives null without running while a run holds it. */
  locked: <T>(run: () => Promise<T>) => Promise<T | null>;
  make: (want: Pick<StyleWant, "ref" | "sample">) => Promise<StyleMade>;
  messagingOf: (source: string) => MessagingReads | undefined;
  now: () => Date;
  people: () => Promise<StylePeople>;
  wantsPath: string;
}

const depsNow = (): StyleRefreshDeps => ({
  cards: () => agentQuestionsNow(clock(), { withTyped: true }),
  changesPath: CHAT_CHANGES,
  decisionsPath: DECISIONS,
  // Quiet while a run holds it: `locked` would say so every 10 s of a night.
  locked: (run) => (isLocked() ? Promise.resolve(null) : locked(run)),
  make: (want) => makeCommunicationStyle(want),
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
  let cursor: { decisions: number; seq: number } | undefined;
  const due = new Map<string, Due>();
  const refreshed: number[] = [];
  const failedAt = new Map<string, number>();
  let running = false;

  /** The events past the cursors, each due `DEBOUNCE` on; a first pass only takes where they end. */
  async function readEvents(now: Date) {
    const changes = readChangedChats(deps.changesPath, cursor?.seq);
    const decisions = readAppendedLines(deps.decisionsPath, cursor?.decisions);
    const isFirst = cursor === undefined;
    cursor = { decisions: decisions.to, seq: changes.to };
    if (
      isFirst ||
      (changes.chats.length === 0 && decisions.lines.length === 0)
    ) {
      return;
    }
    const people = readOnce(deps.people);
    const later = now.getTime() + DEBOUNCE;
    const targetsOf = (named: readonly string[]) =>
      Promise.all(
        named.map(async (n) => {
          const chatRef = canonicalChatRefOf(n, deps.messagingOf);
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
      hisWritingIn(decisions.lines, deps.cards)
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

  /** The wants first, then the event refreshes due now, made within a day's and an hour's limits. */
  function workOf(now: Date) {
    const t = now.getTime();
    const wants = [
      ...new Map(
        readStyleWants(deps.wantsPath)
          .filter((w) => t - (failedAt.get(w.ref) ?? 0) >= RETRY_FAILED)
          .map((w) => [w.ref, { ref: w.ref, sample: w.sample, want: true }])
      ).values(),
    ];
    while (refreshed.length > 0 && (refreshed[0] ?? 0) <= t - HOUR) {
      refreshed.shift();
    }
    const events = [...due]
      .filter(
        ([ref, d]) =>
          d.at <= t &&
          t - (failedAt.get(ref) ?? 0) >= RETRY_FAILED &&
          !wants.some((w) => w.ref === ref)
      )
      .flatMap(([ref, d]) => {
        const built = readStyleOf(ref)?.built;
        if (built && t - Date.parse(built) < DAY) {
          due.delete(ref);
          return [];
        }
        return [{ ref, sample: d.sample, want: false }];
      })
      .slice(0, Math.max(0, REFRESHES_AN_HOUR - refreshed.length));
    return [...wants, ...events];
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
      for (const w of workOf(now)) {
        // biome-ignore lint/performance/noAwaitInLoops: one style at a time, each under the lock
        const made = await deps.locked(() => deps.make(w));
        if (made === null) {
          break;
        }
        if (made === "failed") {
          failedAt.set(w.ref, deps.now().getTime());
          continue;
        }
        settled.add(w.ref);
        due.delete(w.ref);
        if (!w.want && made === "made") {
          refreshed.push(deps.now().getTime());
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

/** The chats with a `message` fact past `after` (none on a first read), and the newest `seq`. */
export function readChangedChats(path: string, after: number | undefined) {
  return withReadOnlyDb(
    path,
    (db) => {
      withMissingTablesEmpty(db, CHAT_CHANGES_SCHEMA);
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
              .filter((r) =>
                (JSON.parse(r.changes) as string[]).includes("message")
              )
              .map((r) => r.chat)
          ),
        ],
        to,
      };
    },
    { chats: [], to: after ?? 0 }
  );
}

/** The whole lines appended to `path` past byte `from` (none on a first read), and where they end. */
export function readAppendedLines(path: string, from: number | undefined) {
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  if (from === undefined || from > size) {
    return { lines: [] as string[], to: size };
  }
  if (from === size) {
    return { lines: [], to: size };
  }
  const fd = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(size - from);
    readSync(fd, bytes, 0, bytes.length, from);
    const end = bytes.lastIndexOf(10) + 1;
    return {
      lines: bytes
        .subarray(0, end)
        .toString("utf8")
        .split("\n")
        .filter(Boolean),
      to: from + end,
    };
  } finally {
    closeSync(fd);
  }
}

/** The chats his own writing went into in `lines`: a typed card of his sent, a hand edit of a card. */
function hisWritingIn(
  lines: readonly string[],
  cards: StyleRefreshDeps["cards"]
) {
  const parsed = lines.flatMap((l) => {
    try {
      return [JSON.parse(l) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  const chatOf = (d: { draft?: { channel?: string; chat?: string } }) =>
    d.draft?.channel && d.draft.chat
      ? [chatRefOf(d.draft.channel, d.draft.chat)]
      : [];
  const edits = parsed.flatMap((l) =>
    l.kind === "asked" &&
    (l.changed as string[] | undefined)?.includes("edit:hand")
      ? chatOf(l as { draft?: { channel?: string; chat?: string } })
      : []
  );
  const sentIds = new Set(
    parsed.flatMap((l) => (l.kind === "sent" ? [l.id as string] : []))
  );
  const typed =
    sentIds.size > 0
      ? cards().flatMap((d) =>
          sentIds.has(d.id) && d.origin === "typed" ? chatOf(d) : []
        )
      : [];
  return [...new Set([...edits, ...typed])];
}

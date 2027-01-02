import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { redact } from "../../core/redact";
import {
  chatMessagesShownOf,
  isChatMessageTouched,
} from "../../memory/corrections/chat-deletions";
import { begin, checkedEntries, chunks, readsOf } from "../../memory/runs/run";
import { isModelPaused } from "../../models/runtime-auth";
import type { FilterReading } from "../../records/chat-filter-reading";
import type { ChatFilter } from "../../records/chat-mark";
import type { ChatMessage } from "../../wire/chat-message";
import { spendGuard } from "../health/spending";
import { chatFiltersOf, filterDigestOf } from "../messaging/chat-filter-change";
import {
  isJudged,
  isNewsTo,
  recordFilterReadings,
  takeFilterCall,
  returnFilterCall,
} from "../messaging/chat-filters";
import type { ChatEntry, ChatFoldNow } from "../messaging/chat-fold";
import { chatFoldReader } from "../messaging/chat-fold";
import { chatRowNameOf, personOfChat } from "../messaging/chat-list";
import type { MessagingOf } from "../messaging/chat-marks";
import { messagingNow, readChatMarks } from "../messaging/chat-marks";

// The one maker of chat filter readings (glossary): a watcher job (`watch-jobs.ts`) that asks a model, for the chats that
// moved, which of his filters each one matches, in his words. The model alone judges; code picks who is asked and when,
// checks that an answer names a chat and a filter of its call, and keeps what comes back (`recordFilterReadings`).
// What leaves the Mac: the last `MESSAGES_A_CHAT` messages of a chat active within 30 days, without what he deleted or hid, through
// `redact`, to his own provider (`SECURITY.md`, "Models"). With no filter on, nothing is read and nothing leaves.

export const CHAT_FILTERS_PROMPT = "messaging-chat-filters.v1";
/** A chat's messages the model is shown, and how many are read before his deleted and hidden ones go. */
const MESSAGES_A_CHAT = 12;
const READ_LIMIT = 30;
const TEXT_MAX = 300;
const WHY_MAX = 160;
/** Chats a call and calls a pass; the hour's are counted in the file (`takeFilterCall`). */
const CHATS_A_CALL = 15;
const CALLS_A_PASS = 4;
/** How long a chat with news waits after its last reading: one kept out, and one listed. */
const REREAD_CAUGHT = 10 * MIN;
const REREAD_LISTED = DAY;
/** How long the job waits after any failure or a spent guard. */
const PAUSE = 10 * MIN;
/** How long a chat waits after its first, second and every later reply that failed for its content. */
const BACK_OFF = [10 * MIN, HOUR, DAY];
const TIMEOUT = 2 * MIN;
/** The failures a call's content may cause (`model-call.ts`), never its provider being away. */
const CONTENT_FAILURES = new Set([
  "ZodError",
  "not_json",
  "refused",
  "stopped",
  "timed_out",
]);

const Reply = z.object({ chats: z.array(z.unknown()) });
const ChatAnswer = z.object({ id: z.string(), matches: z.array(z.unknown()) });
const Match = z.object({ filter: z.string(), why: z.string().trim().min(1) });

/** What a pass reads and does, each injectable for tests. */
export interface ChatFilterDeps {
  ask: (
    input: ReturnType<typeof filterInputOf>,
    reads: Parameters<typeof readsOf>[0]
  ) => Promise<unknown>;
  fold: () => Promise<ChatFoldNow>;
  /** Throws while nothing more may be spent. */
  guard: () => Promise<void>;
  messaging: MessagingOf;
  now: () => Date;
}

async function askModel(
  input: ReturnType<typeof filterInputOf>,
  reads: Parameters<typeof readsOf>[0]
) {
  const run = await begin("messaging-chat-filters", "fast", {
    prompt: CHAT_FILTERS_PROMPT,
  });
  try {
    const reply = await run.ask({
      dir: run.dir,
      input,
      prompt: CHAT_FILTERS_PROMPT,
      reads: readsOf(reads),
      timeoutMs: TIMEOUT,
    });
    run.end({ ok: 1 });
    return reply;
  } catch (e) {
    run.end({ ok: 0 });
    throw e;
  }
}

export const chatFilterDepsNow = (fold = chatFoldReader()): ChatFilterDeps => ({
  ask: askModel,
  fold,
  guard: async () => {
    await spendGuard();
  },
  messaging: messagingNow,
  now: clock,
});

/** A chat as a call shows it: its messages newest first, and the newest one read, shown or not. */
interface AskedChat {
  entry: ChatEntry;
  shown: ChatMessage[];
  through: FilterReading["through"];
}

function readAskedChat(fold: ChatFoldNow, entry: ChatEntry): AskedChat {
  const hidden = new Set(fold.marks[entry.ref]?.hidden);
  const read =
    fold.messagingOf(entry.source)?.page(entry.summary.chat, {}, READ_LIMIT) ??
    [];
  const last = read[0] ?? entry.summary.last;
  return {
    entry,
    shown: chatMessagesShownOf(entry.source, read, fold.deletions)
      .filter((m) => !hidden.has(m.id))
      .slice(0, MESSAGES_A_CHAT),
    through: { at: last.at, id: last.id },
  };
}

/** What the model is shown: the filters that are on, and each chat's name, app, who it is with and its last messages, oldest first. Pure. */
export const filterInputOf = (
  fold: Pick<ChatFoldNow, "people" | "sources">,
  filters: readonly ChatFilter[],
  asked: readonly AskedChat[]
) => ({
  filters: filters.map((f, i) => ({ id: `f${i + 1}`, words: f.words })),
  chats: asked.map(({ entry: e, shown }, i) => {
    const name = redact(chatRowNameOf(e, fold.people));
    const person = personOfChat(e, fold.people);
    return {
      id: `c${i + 1}`,
      name,
      app: fold.sources.find((s) => s.name === e.source)?.label ?? e.source,
      isGroup: e.summary.isGroup,
      people: e.summary.members.length,
      knownAs: person === null ? "unknown" : fold.people.partyOf(person).kind,
      messages: shown.toReversed().map((m) => {
        const other = m.senderName ?? (e.summary.isGroup ? m.sender : name);
        return {
          who: m.fromMe ? "me" : other,
          at: m.at,
          text: sliceWellFormedOf(redact(m.text), TEXT_MAX),
          kind: m.kind === "text" ? undefined : m.kind,
        };
      }),
    };
  }),
});

/** Each chat asked, with its reading: the reply's matches with a filter of the call, each once; a chat it leaves out matches none. Pure. */
export function filterReadingsOf(
  reply: unknown,
  filters: readonly ChatFilter[],
  asked: readonly AskedChat[],
  fold: Pick<ChatFoldNow, "deletions">,
  now: Date
): Record<string, FilterReading> {
  const { entries } = checkedEntries(
    Reply.parse(reply).chats,
    ChatAnswer,
    (a) => a.id,
    (id) => asked.some((_, i) => id === `c${i + 1}`)
  );
  return Object.fromEntries(
    asked.map(({ entry, shown, through }, i) => {
      const said = entries.find((a) => a.id === `c${i + 1}`)?.matches ?? [];
      const matches = filters.flatMap((f, n) => {
        const match = said
          .map((m) => Match.safeParse(m).data)
          .find((m) => m?.filter === `f${n + 1}`);
        return match
          ? [
              {
                filter: f.id,
                why: sliceWellFormedOf(redact(match.why), WHY_MAX),
              },
            ]
          : [];
      });
      return [
        entry.ref,
        {
          asked: Object.fromEntries(
            filters.map((f) => [f.id, filterDigestOf(f)])
          ),
          at: now.toISOString(),
          matches,
          // A message already cut when it was shown says nothing new by being cut.
          ...(matches.length > 0
            ? {
                messages: shown
                  .filter(
                    (m) =>
                      !isChatMessageTouched(entry.source, m.id, fold.deletions)
                  )
                  .map((m) => m.id),
              }
            : {}),
          through,
        },
      ];
    })
  );
}

/** The job's state across passes, and its pass. */
export function chatFilterReader(deps: ChatFilterDeps = chatFilterDepsNow()) {
  const failed = new Map<string, { at: number; count: number }>();
  let isRunning = false;
  let pausedUntil = 0;
  const setRunning = (is: boolean) => {
    isRunning = is;
  };
  const pauseFrom = (t: number) => {
    pausedUntil = t + PAUSE;
  };

  /** The chats to ask about now: those kept out with news first, then newest first. */
  function dueOf(fold: ChatFoldNow, on: readonly ChatFilter[], now: Date) {
    const t = now.getTime();
    const { readings, touched } = fold.filtering;
    const isDue = (e: ChatEntry) => {
      const f = failed.get(e.ref);
      if (f && t - f.at < (BACK_OFF[f.count - 1] ?? DAY)) {
        return false;
      }
      const r = readings[e.ref];
      if (
        !r ||
        r.letGo ||
        touched.has(e.ref) ||
        on.some((x) => r.asked[x.id] !== filterDigestOf(x))
      ) {
        return true;
      }
      const wait = r.matches.length > 0 ? REREAD_CAUGHT : REREAD_LISTED;
      return (
        isNewsTo(r.through, e.summary.last) && t - Date.parse(r.at) >= wait
      );
    };
    const rank = (e: ChatEntry) =>
      (readings[e.ref]?.matches.length ?? 0) > 0
        ? Number.POSITIVE_INFINITY
        : Date.parse(e.summary.last.at);
    return [...fold.entries.values()]
      .filter((e) => isJudged(e, fold.marks[e.ref], now) && isDue(e))
      .sort((a, b) => {
        const [x, y] = [rank(a), rank(b)];
        return x === y ? 0 : y - x;
      });
  }

  /** `due` in calls: whole ones first, then the chats whose reply failed, fewer together each time. */
  const callsOf = (due: ChatEntry[]) => {
    const triesOf = (e: ChatEntry) =>
      Math.min(failed.get(e.ref)?.count ?? 0, BACK_OFF.length);
    return [0, 1, 2, 3].flatMap((n) =>
      chunks(
        due.filter((e) => triesOf(e) === n),
        // 15, 7, 3, 1.
        Math.floor(CHATS_A_CALL / 2 ** n)
      )
    );
  };

  /** Lists again the chats whose reading no longer holds, in the file too, so his phone hears it. */
  async function letGo(fold: ChatFoldNow, now: Date) {
    const { late, readings, touched } = fold.filtering;
    const gone = [...late, ...touched].flatMap((ref) => {
      const r = readings[ref];
      return r ? [[ref, { ...r, letGo: true as const }] as const] : [];
    });
    if (gone.length > 0) {
      await recordFilterReadings(Object.fromEntries(gone), now, deps.messaging);
    }
  }

  /** One call over `entries`; false when the job stops for now. */
  async function askAbout(
    fold: ChatFoldNow,
    on: readonly ChatFilter[],
    entries: readonly ChatEntry[]
  ) {
    const all = entries.map((e) => readAskedChat(fold, e));
    const asked = all.filter((a) => a.shown.length > 0);
    const silent = all.filter((a) => a.shown.length === 0);
    // Nothing left to show: read as matching nothing, with no call.
    const made = filterReadingsOf({ chats: [] }, on, silent, fold, deps.now());
    if (asked.length > 0) {
      const reserved = deps.now();
      if (!(await takeFilterCall(reserved))) {
        return false;
      }
      try {
        const reply = await deps.ask(
          filterInputOf(fold, on, asked),
          asked.flatMap((a) =>
            a.shown.map((m) => ({ source: a.entry.source, unit: m.at }))
          )
        );
        Object.assign(
          made,
          filterReadingsOf(reply, on, asked, fold, deps.now())
        );
      } catch (e) {
        const t = deps.now().getTime();
        pauseFrom(t);
        if (isModelPaused(e)) await returnFilterCall(reserved);
        if (e instanceof Error && CONTENT_FAILURES.has(e.name)) {
          for (const a of asked) {
            const count = (failed.get(a.entry.ref)?.count ?? 0) + 1;
            failed.set(a.entry.ref, { at: t, count });
          }
        }
        // The call's own line says why (`model.run`).
        return false;
      }
    }
    for (const ref of Object.keys(made)) {
      failed.delete(ref);
    }
    await recordFilterReadings(made, deps.now(), deps.messaging);
    return true;
  }

  async function pass() {
    const now = deps.now();
    const isAnyOn = chatFiltersOf(readChatMarks(now, deps.messaging)).some(
      (f) => f.on
    );
    if (!isAnyOn) {
      return;
    }
    const fold = await deps.fold();
    const on = fold.filtering.filters.filter((f) => f.on);
    await letGo(fold, now);
    const due = dueOf(fold, on, now);
    if (due.length === 0 || now.getTime() < pausedUntil) {
      return;
    }
    try {
      await deps.guard();
    } catch {
      pauseFrom(now.getTime());
      return;
    }
    for (const entries of callsOf(due).slice(0, CALLS_A_PASS)) {
      if (!(await askAbout(fold, on, entries))) {
        return;
      }
    }
  }

  return async function readChatFilters() {
    if (isRunning) {
      return;
    }
    setRunning(true);
    try {
      await pass();
    } finally {
      setRunning(false);
    }
  };
}

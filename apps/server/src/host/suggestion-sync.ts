// The `chat-sync` process's quick suggestions (spec §7.2, §5.3): the arrival debounce, the after-block timer, the sweep
// and the pushes file, over `suggestionsFor` (`host/quick-suggestions.ts`). `chat-sync` only starts it and hands it the
// chats that got messages.

import { rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { z } from "zod";
import { clock, DAY, HOUR, MIN } from "../core/clock";
import { fileAt, onFileChange } from "../core/file-trigger";
import { isThere, writeJson } from "../core/files";
import { oneAtATimeAcross } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/names";
import { QUICK_SUGGESTIONS, SUGGESTION_PUSHES } from "../core/paths";
import { readPreferences } from "../core/settings";
import {
  agentWakesSince,
  isChatWatchedByAgent,
} from "../desk-store/agent-reads";
import { type DeskRead, readDesk } from "../desk-store/desk-read";
import type { Matchable } from "../events/event-match";
import type { ArrivalFacts } from "../events/events";
import {
  type AgentQuestion,
  DECISIONS,
  isTypedCard,
} from "../memory/decisions/agent-question-lines";
import { chatRefOf, parseRef } from "../memory/refs";
import { type People, readPeople } from "../memory/who";
import { idPartsOf } from "../sources/chat-reads";
import { chatOf, foldedRefOf, messagingNow, readOnceEach } from "./chat-marks";
import {
  isWatchedByMatter,
  MATTER_WOKE,
  type MatterWake,
} from "./matter-waits";
import {
  REDRAFT_MS,
  readSuggestionPushes,
  SUGGESTION_DAYS,
  type SuggestionChat,
  type SuggestionDeps,
  type SuggestionPush,
  type SuggestionsAnswer,
  suggestionDepsNow,
  suggestionPushIdOf,
  suggestionsFor,
} from "./quick-suggestions";

/** What `chat-sync`'s suggestions read beside `SuggestionDeps`, each injectable for tests. */
export interface SuggestionSyncDeps extends SuggestionDeps {
  /** Runs `fn` in `ms`; returns its cancel. */
  later: (ms: number, fn: () => void) => () => void;
  /** Records a suggestion made on arrival or after a block (`SUGGESTION_PUSHES`; pushed in PR B's push step). */
  made: (
    a: Extract<SuggestionsAnswer, { state: "ready" }>,
    file: string
  ) => Promise<void>;
  /** Runs `fn` on each change of the decisions file; returns its stop. */
  onDecisions: (fn: () => void) => () => void;
  /** The suggestion pushes file (`SUGGESTION_PUSHES`). */
  pushes: string;
  /** How long an agent waits for a chat to settle before it wakes (`wakeSettleSeconds`), in ms. */
  settleMs: () => number;
  /** Whether an agent will wake for chat `ref`'s newest message: a standing wait or an open matter's watch names it. */
  watched: (c: SuggestionChat) => Promise<boolean>;
  /** Whether an agent was woken for chat `ref` since `since` (an arrival confirmed for the asks answerer, a matter's wake). */
  wokenSince: (ref: string, since: Date) => boolean;
}

/** How long after a chat's last incoming message an arrival suggestion waits: past any agent's wake, 45 s at least. */
export const arrivalDelayMsOf = (settleMs: number) =>
  Math.max(45_000, settleMs + 15_000);

/**
 * The suggestions of the `chat-sync` process: `arrived` with the chats that got messages, each debounced to
 * `arrivalDelayMsOf` after its last and skipped when an agent will wake for it or woke since the first; a block of a
 * card's send by a new message (`not sent: … wrote since`) makes one at once for his typed card, or `REDRAFT_MS` after it
 * for an agent's when no revision came (the pre-check tells). Each made one is recorded (`made`); one whose style is still
 * being made is tried again a minute later. Returns `arrived` and its stop.
 */
export function startQuickSuggestions(deps: SuggestionSyncDeps) {
  const timers = new Map<string, { cancel: () => void; firstAt: Date }>();
  const failed = (e: unknown) =>
    log("run.error", { ...errorOf(e), step: "chat-sync.suggestions" });
  const suggest = async (ref: string) => {
    const a = await suggestionsFor(ref, deps);
    if (a.state === "ready" && a.file) {
      await deps.made(a, a.file);
    }
    if (a.state === "being made") {
      arm(ref, MIN, deps.now());
    }
  };
  const arm = (ref: string, ms: number, firstAt: Date) => {
    timers.get(ref)?.cancel();
    const cancel = deps.later(ms, () => {
      timers.delete(ref);
      if (!deps.wokenSince(ref, new Date(firstAt.getTime() - REDRAFT_MS))) {
        suggest(ref).catch(failed);
      }
    });
    timers.set(ref, { cancel, firstAt });
  };
  const arrive = async (ref: string) => {
    const found = await deps.chat(ref);
    if (
      !found ||
      found.chat.notify === "off" ||
      found.chat.messages[0]?.fromMe
    ) {
      return;
    }
    if (await deps.watched(found.chat)) {
      timers.get(ref)?.cancel();
      timers.delete(ref);
      return;
    }
    arm(
      ref,
      arrivalDelayMsOf(deps.settleMs()),
      timers.get(ref)?.firstAt ?? deps.now()
    );
  };
  // Blocks already written when it started are history: only new ones count.
  const seen = new Set(deps.cards().flatMap((d) => blockKeyOf(d) ?? []));
  const blocked = () => {
    for (const d of deps.cards()) {
      const key = blockKeyOf(d);
      const chat = d.draft?.chat;
      const ref = chat ? chatRefOf(d.draft?.channel ?? "", chat) : undefined;
      if (!(key && ref) || seen.has(key)) {
        continue;
      }
      seen.add(key);
      const wait = isTypedCard(d)
        ? 0
        : Date.parse(d.notSent?.at ?? "") + REDRAFT_MS - deps.now().getTime();
      deps.later(Math.max(0, wait), () => {
        suggest(ref).catch(failed);
      });
    }
  };
  const stopDecisions = deps.onDecisions(blocked);
  let stopSweep: () => void = () => undefined;
  const sweep = () => {
    sweepSuggestions(deps.now(), deps.dir, deps.pushes).catch(failed);
    stopSweep = deps.later(HOUR, sweep);
  };
  sweep();
  return {
    arrived: (refs: readonly string[]) => {
      for (const ref of refs) {
        arrive(ref).catch(failed);
      }
    },
    stop: () => {
      stopDecisions();
      stopSweep();
      for (const t of timers.values()) {
        t.cancel();
      }
    },
  };
}

/** A card's block by a new message, once per block: its id and the instant of its `not sent:` line; none when unblocked. */
const blockKeyOf = (d: AgentQuestion) =>
  d.notSent?.wrote ? `${d.id} ${d.notSent.at}` : undefined;

/** Drops the stored suggestions and pushes older than `SUGGESTION_DAYS` (the pre-check's limit): `chat-sync`'s sweep. */
export async function sweepSuggestions(
  now: Date,
  dir = QUICK_SUGGESTIONS,
  pushes = SUGGESTION_PUSHES
) {
  const before = now.getTime() - SUGGESTION_DAYS * DAY;
  // None is written yet on a fresh install: the folder comes with the first.
  const files = isThere(dir) ? new Bun.Glob("*.json").scanSync(dir) : [];
  for (const f of files) {
    const path = join(dir, f);
    if (statSync(path).mtimeMs < before) {
      rmSync(path, { force: true });
    }
  }
  await writingPushes(pushes, (all) =>
    Object.fromEntries(
      Object.entries(all).filter(([, p]) => Date.parse(p.at) >= before)
    )
  );
}

const pushesLocks = new Map<string, ReturnType<typeof oneAtATimeAcross>>();
/** Rewrites the pushes file whole with `change`, one writer at a time across processes (a restart can overlap two passes). */
export function writingPushes(
  path: string,
  change: (
    all: ReturnType<typeof readSuggestionPushes>
  ) => Record<string, z.infer<typeof SuggestionPush>>
) {
  const lock = pushesLocks.get(path) ?? oneAtATimeAcross(`${path}.lock`);
  pushesLocks.set(path, lock);
  return lock(() => {
    writeJson(path, change(readSuggestionPushes(path)));
    return Promise.resolve();
  });
}

/** A suggestion made on arrival or after a block, kept by its `pushId` so a tap on its notification finds it. */
export const recordSuggestionPush = (
  a: Extract<SuggestionsAnswer, { state: "ready" }>,
  file: string,
  now: Date,
  pushes = SUGGESTION_PUSHES
) =>
  writingPushes(pushes, (all) => ({
    ...all,
    [suggestionPushIdOf(a.chat.ref, a.forMessage)]: {
      at: now.toISOString(),
      chat: a.chat.ref,
      file: basename(file),
      forMessage: a.forMessage,
    },
  }));

/**
 * A chat's newest message as a wait's filter sees it, as `messageMatchableOf` makes the real arrival: its stored chat key
 * (`key`, the folded one, when its id names none) and its writer (`people.resolve`), so a filter on one person in a
 * group matches here as it will there.
 */
export const probeOf = (
  c: SuggestionChat,
  key: string,
  people: Pick<People, "resolve">
): Matchable => {
  const [m] = c.messages;
  const writer =
    m && !m.fromMe ? people.resolve(m.sender, c.source as SourceName) : null;
  return {
    at: m?.at,
    channel: c.source,
    chat: (m && idPartsOf(c.source, m.id)?.chat) ?? key,
    fromMe: m?.fromMe ?? false,
    isGroup: c.isGroup,
    people: [writer ?? c.person].filter((x): x is string => Boolean(x)),
    text: m?.text,
  };
};

/**
 * Whether a desk wake (`agentWakesSince`) was for chat `ref` (folded): an arrival confirmed or a standing wait's message
 * in it, or a matter's wake by one of its messages; the wake's chat folded as its source names it now (`foldRef`), so a
 * WhatsApp `@lid` meets its phone JID.
 */
export function isWakeFor(
  ref: string,
  w: { name: string; payload: string },
  foldRef: (ref: string) => string
) {
  const at = wakeChatOf(w);
  return Boolean(at && foldRef(chatRefOf(at.source, at.chat)) === ref);
}

/** The chat a desk wake was in: its payload's `{source, chat}`, or a matter wake's message `sourceRef`; none for another. */
function wakeChatOf(w: { name: string; payload: string }) {
  const p = JSON.parse(w.payload) as Partial<ArrivalFacts & MatterWake>;
  if (w.name !== MATTER_WOKE) {
    return typeof p.source === "string" && p.chat
      ? { chat: p.chat, source: p.source }
      : undefined;
  }
  const r = p.source?.sourceRef ? parseRef(p.source.sourceRef) : undefined;
  if (!r || "error" in r || r.kind !== "message") {
    return;
  }
  const chat = idPartsOf(r.source, r.message)?.chat;
  return chat ? { chat, source: r.source } : undefined;
}

const deskValueOf = <T>(read: DeskRead<T>, empty: T) =>
  read.state === "ok" ? read.value : empty;

/** `chat-sync`'s suggestions: timers, the decisions file, the desk's waits and wakes, the matters' watches. */
export const suggestionSyncDepsNow = (): SuggestionSyncDeps => ({
  ...suggestionDepsNow,
  later: (ms, fn) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  made: (a, file) => recordSuggestionPush(a, file, clock()),
  onDecisions: (fn) =>
    onFileChange({
      ...fileAt(DECISIONS),
      debounceMs: 200,
      fallbackMs: MIN,
      job: "chat-sync.suggestions",
      run: fn,
    }),
  pushes: SUGGESTION_PUSHES,
  settleMs: () => readPreferences().wakeSettleSeconds * 1000,
  watched: async (c) => {
    const people = await readPeople();
    const probe = probeOf(c, chatOf(c.ref).chat, people);
    return (
      isWatchedByMatter(probe, people) ||
      deskValueOf(
        readDesk((db) => isChatWatchedByAgent(db, probe, people), false),
        false
      )
    );
  },
  wokenSince: (ref, since) => {
    const messagingOf = readOnceEach(messagingNow);
    const foldRef = (r: string) => foldedRefOf(r, messagingOf);
    const chat = foldRef(ref);
    return deskValueOf(
      readDesk((db) => agentWakesSince(db, since.toISOString()), []),
      []
    ).some((w) => isWakeFor(chat, w, foldRef));
  },
});

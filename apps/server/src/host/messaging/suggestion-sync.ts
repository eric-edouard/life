// The `chat-sync` process's quick suggestions (spec §7.2, §5.3): the arrival debounce, the after-block timer, the sweep
// and the pushes file, over `suggestionsFor` (`host/messaging/quick-suggestions.ts`). `chat-sync` only starts it and hands it the
// chats that got messages.

import { rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Push } from "@life/push-relay/push";
import type { z } from "zod";
import {
  agentWakesSince,
  isChatWatchedByAgent,
} from "../../agent-service-reads/agent-reads";
import type { AgentServiceRead } from "../../agent-service-reads/agent-service-read";
import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { DAY, HOUR, MIN } from "../../core/clock";
import { fileAt, onFileChange } from "../../core/file-trigger";
import { isThere, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { QUICK_SUGGESTIONS, SUGGESTION_PUSHES } from "../../core/paths";
import { readPreferences } from "../../core/settings";
import type { ArrivalFacts } from "../../events/events";
import { messageRefOf } from "../../memory/corrections/deletions";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  DECISIONS,
  isOwnerComposedMessage,
} from "../../memory/owner-requests/submitted-request-events";
import { readPeople } from "../../memory/people/read-people";
import { chatRefOf, parseRef } from "../../memory/refs/refs";
import { idPartsOfSource } from "../../memory/units/sources";
import type { ChatNotify } from "../../records/chat-mark";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
import type { MatterWake } from "../matters/matter-waits";
import { isWatchedByMatter, MATTER_WOKE } from "../matters/matter-waits";
import { ownerMomentNow } from "../owner-requests/owner-state";
import type { MessagingOf } from "./chat-marks";
import { chatOf, foldedRefOf, messagingNow, readOnceEach } from "./chat-marks";
import type {
  SuggestionChat,
  SuggestionDeps,
  SuggestionPush,
  SuggestionsAnswer,
} from "./quick-suggestions";
import {
  probeOf,
  REDRAFT_MS,
  readSuggestionPushes,
  SUGGESTION_DAYS,
  suggestionDepsNow,
  suggestionPushIdOf,
  suggestionsFor,
} from "./quick-suggestions";

/** What `chat-sync`'s suggestions read beside `SuggestionDeps`, each injectable for tests. */
export interface SuggestionSyncDeps extends SuggestionDeps {
  /** Whether now is a bad moment for him (`ownerMomentNow`'s `badUntil`): a suggestion's push is held until it ends. */
  isBadMoment: () => Promise<boolean>;
  /** Runs `fn` in `ms`; returns its cancel. */
  later: (ms: number, fn: () => void) => () => void;
  /** Runs `fn` on each change of the decisions file; returns its stop. */
  onDecisions: (fn: () => void) => () => void;
  /** Sends one push to his phone (`notifyPhone`); whether the voice server took it. */
  push: (p: Push) => Promise<boolean>;
  /** The suggestion pushes file (`SUGGESTION_PUSHES`). */
  pushes: string;
  /** How long an agent waits for a chat to settle before it wakes (`wakeSettleSeconds`), in ms. */
  settleMs: () => number;
  /** Whether an agent will wake for chat `ref`'s newest message: a standing wait or an open matter's watch names it. */
  watched: (c: SuggestionChat) => Promise<boolean>;
  /** Whether an agent was woken for chat `ref` since `since` (a standing wait's message, a matter's wake). */
  wokenSince: (ref: string, since: Date) => boolean;
}

/** How long after a chat's last incoming message an arrival suggestion waits: past any agent's wake, 45 s at least. */
export const arrivalDelayMsOf = (settleMs: number) =>
  Math.max(45_000, settleMs + 15_000);

/** How often held suggestion pushes look whether the bad moment ended. */
const HELD_LOOK_MS = 5 * MIN;

/**
 * The suggestions of the `chat-sync` process: `arrived` with the chats that got messages, each debounced to
 * `arrivalDelayMsOf` after its last and skipped when an agent will wake for it or woke since the first; a block of a
 * card's send by a new message (`not sent: … wrote since`) makes one at once for his typed card, or `REDRAFT_MS` after it
 * for an agent's when no revision came (the pre-check tells). Each made one is recorded and pushed
 * (`chat.suggestions_ready`, passive for a `quiet` chat), or held in a bad moment and pushed once it ends if its chat has
 * not moved; one whose style is still being made is tried again a minute later. A chat whose newest message moves past
 * its suggestion (someone wrote, or he replied) takes its shown push back (`decisions.removed`). Returns `arrived` and its
 * stop.
 */
export function startQuickSuggestions(deps: SuggestionSyncDeps) {
  const timers = new Map<string, { cancel: () => void; firstAt: Date }>();
  const failed = (e: unknown) =>
    log("run.error", { ...errorOf(e), step: "chat-sync.suggestions" });
  const pushSuggestion = (pushId: string, notify: ChatNotify) =>
    deps.push({
      kind: "chat.suggestions_ready",
      level: notify === "quiet" ? "passive" : "active",
      pushId,
    });
  // Whether chat `ref`'s newest message is still `forMessage` and the chat still notifies: its suggestion may push.
  const notifyIfLive = async (ref: string, forMessage: string) => {
    const found = await deps.chat(ref);
    const newest = found?.chat.messages[0];
    return found &&
      newest &&
      messageRefOf(found.chat.source, newest.id) === forMessage &&
      found.chat.notify !== "off"
      ? found.chat.notify
      : undefined;
  };
  const suggest = async (ref: string) => {
    const a = await suggestionsFor(ref, deps, true);
    // The style wait and the model call take a while: a message landing meanwhile (its arrival found nothing to take
    // back yet) makes this one stale before it is recorded, so the chat is read again first.
    const notify =
      a.state === "ready" && a.file
        ? await notifyIfLive(a.chat.ref, a.forMessage)
        : undefined;
    if (a.state === "ready" && a.file && notify) {
      const held = await deps.isBadMoment();
      await recordSuggestionPush(a, a.file, deps.now(), deps.pushes, held);
      if (!held) {
        await pushSuggestion(
          suggestionPushIdOf(a.chat.ref, a.forMessage),
          notify
        );
      }
    }
    if (a.state === "being made") {
      arm(ref, MIN, deps.now());
    }
  };
  // A suggestion whose chat moved on is stale: a shown one leaves his phone, a held one is dropped unshown.
  const removeStale = async (chat: SuggestionChat) => {
    const [m] = chat.messages;
    const newest = m ? messageRefOf(chat.source, m.id) : undefined;
    const removed: string[] = [];
    await writingPushes(deps.pushes, (all) =>
      Object.fromEntries(
        Object.entries(all).filter(([id, p]) => {
          const isStale = p.chat === chat.ref && p.forMessage !== newest;
          if (isStale && !p.held) {
            removed.push(id);
          }
          return !isStale;
        })
      )
    );
    if (removed.length > 0) {
      await deps.push({
        kind: "decisions.removed",
        removed: removed.slice(0, 100),
      });
    }
  };
  // Held pushes go once the bad moment ends, each only while its chat's newest is still the one it answers.
  let stopHeld: () => void = () => undefined;
  const releaseHeld = async () => {
    const held = Object.entries(readSuggestionPushes(deps.pushes)).filter(
      ([, p]) => p.held
    );
    if (held.length === 0 || (await deps.isBadMoment())) {
      return;
    }
    for (const [id, p] of held) {
      // biome-ignore lint/performance/noAwaitInLoops: one chat read at a time, in the order they were made
      const notify = await notifyIfLive(p.chat, p.forMessage);
      await writingPushes(deps.pushes, (all) => {
        const { [id]: was, ...rest } = all;
        if (!(notify && was)) {
          return rest;
        }
        const { held: _pushed, ...shown } = was;
        return { ...rest, [id]: shown };
      });
      if (notify) {
        await pushSuggestion(id, notify);
      }
    }
  };
  const lookHeld = () => {
    releaseHeld().catch(failed);
    stopHeld = deps.later(HELD_LOOK_MS, lookHeld);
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
    if (found) {
      await removeStale(found.chat);
    }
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
      const wait = isOwnerComposedMessage(d)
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
  lookHeld();
  return {
    arrived: (refs: readonly string[]) => {
      for (const ref of refs) {
        arrive(ref).catch(failed);
      }
    },
    stop: () => {
      stopDecisions();
      stopSweep();
      stopHeld();
      for (const t of timers.values()) {
        t.cancel();
      }
    },
  };
}

/** A card's block by a new message, once per block: its id and the instant of its `not sent:` line; none when unblocked. */
const blockKeyOf = (d: SubmittedRequestForOwner) =>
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
  pushes = SUGGESTION_PUSHES,
  held = false
) =>
  writingPushes(pushes, (all) => ({
    ...all,
    [suggestionPushIdOf(a.chat.ref, a.forMessage)]: {
      at: now.toISOString(),
      chat: a.chat.ref,
      file: basename(file),
      forMessage: a.forMessage,
      ...(held ? { held: true as const } : {}),
    },
  }));

/**
 * Whether an agent service wake (`agentWakesSince`) was for chat `ref` (folded): a standing wait's message in it, or a matter's
 * wake by one of its messages; the wake's chat folded as its source names it now (`foldedRefOf`), so a WhatsApp `@lid`
 * meets its phone JID.
 */
export function isWakeFor(
  ref: string,
  w: { name: string; payload: string },
  messagingOf: MessagingOf
) {
  const at = wakeChatOf(w, messagingOf);
  return Boolean(
    at && foldedRefOf(chatRefOf(at.source, at.chat), messagingOf) === ref
  );
}

/**
 * The chat an agent service wake was in: its payload's `{source, chat}`, or a matter wake's message `sourceRef` (its id's chat
 * part, else its source's `chatOfMessage`, as iMessage ids carry none); none for another.
 */
function wakeChatOf(
  w: { name: string; payload: string },
  messagingOf: MessagingOf
) {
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
  const chat =
    idPartsOfSource(r.source, r.message)?.chat ??
    messagingOf(r.source)?.chatOfMessage?.(r.message);
  return chat ? { chat, source: r.source } : undefined;
}

const agentServiceValueOf = <T>(read: AgentServiceRead<T>, empty: T) =>
  read.state === "ok" ? read.value : empty;

/** `chat-sync`'s suggestions: timers, the decisions file, the agent service's waits and wakes, the matters' watches. */
export const suggestionSyncDepsNow = (): SuggestionSyncDeps => ({
  ...suggestionDepsNow,
  isBadMoment: async () => (await ownerMomentNow()).badUntil !== undefined,
  later: (ms, fn) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  onDecisions: (fn) =>
    onFileChange({
      ...fileAt(DECISIONS),
      debounceMs: 200,
      fallbackMs: MIN,
      job: "chat-sync.suggestions",
      run: fn,
    }),
  push: notifyPhone,
  pushes: SUGGESTION_PUSHES,
  settleMs: () => readPreferences().wakeSettleSeconds * 1000,
  watched: async (c) => {
    const people = await readPeople();
    const probe = probeOf(c, chatOf(c.ref).chat, people);
    return (
      isWatchedByMatter(probe, people) ||
      agentServiceValueOf(
        readAgentServiceStore(
          (db) => isChatWatchedByAgent(db, probe, people),
          false
        ),
        false
      )
    );
  },
  wokenSince: (ref, since) => {
    const messagingOf = readOnceEach(messagingNow);
    const chat = foldedRefOf(ref, messagingOf);
    return agentServiceValueOf(
      readAgentServiceStore(
        (db) => agentWakesSince(db, since.toISOString()),
        []
      ),
      []
    ).some((w) => isWakeFor(chat, w, messagingOf));
  },
});

import { join } from "node:path";

import type { Push, PushLevel } from "@life/push-relay/push";
import { z } from "zod";

import { byInstant, clock, DAY, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { oneAtATime } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pushIdOf } from "../../core/push-id";
import {
  readGroupNotifications,
  readMessageNotifications,
} from "../../core/settings";
import type { GroupNotifications } from "../../core/settings-schema";
import type { SourceName } from "../../core/source-name";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import type {
  effectOf,
  InstructionSubject,
} from "../../memory/matters/instructions";
import { instructionsFor } from "../../memory/matters/instructions";
import { readPeople } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { notifyPhone } from "../../phone-push/voice-server-push";
import type { ChatMarksFile } from "../../records/chat-mark";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import { WATCH } from "../../voice-server/voice-store";
import type {
  ChatCursor,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import { readFilterReadings } from "./chat-filters";
import type { ChatPeople } from "./chat-fold";
import { unreadOf } from "./chat-fold";
import { personOfChat } from "./chat-list";
import {
  chatOf,
  isPast,
  readChatMarks,
  readChatReadThrough,
} from "./chat-marks";
import {
  hiddenSubjectsOf,
  isChatHidden,
  isGroupSenderHidden,
} from "./hidden-in-life";
import {
  candidateCursorOf,
  isNetworkMutedAt,
  isNewerThan,
  messageNotifyDecisionOf,
  newestReactionAfter,
} from "./message-notify-decision";
import type { MessageNotifyDecision } from "./message-notify-decision";
import {
  buildNotifyFilterCaught,
  checkNotifyDismissals,
} from "./message-notify-dismiss";

export { messageNotifyDecisionOf } from "./message-notify-decision";

// Deterministic incoming-message notification engine (zero AI in the hot path):
// - Pure `messageNotifyDecisionOf` applies the exact precedence from Plan rev 3 & UI/UX spec §0:
//   network switch (`messaging.messageNotifications[source]`) -> hidden -> archived / filtered ->
//   mute (Life or network unless explicit chat `notify: "on"`) -> `messageNotifyOf` (chat > 1:1 person >
//   `messaging.groupNotifications` > "on"; draft-only `sources[source].notify` never silences messages) ->
//   standing `quiet`/`interrupt` instructions.
// - Crash-safe state (`WATCH/seen-chat-messages.json`): first run seeds without flooding history; persists each
//   chat's last notified cursor ONLY after a push is accepted (never before the 3s burst-coalescing timer fires);
//   runs one bounded 5-minute startup catch-up pass so restarts never silently drop coalesced messages.
// - Cross-device dismissal: tracks active notified chat pushIds and sends `chat.messages.removed` when read in
//   Life, read on the network, hidden, muted, archived, filtered, or disabled.

export const SEEN_CHAT_MESSAGES = join(WATCH, "seen-chat-messages.json");
/** Follow-up messages in the same chat within this window coalesce into one trailing push. */
export const COALESCE_MS = 3_000;
/** Startup catch-up scans only chats active within this bounded window (never floods history). */
export const CATCH_UP_WINDOW_MS = 5 * MIN;
/** First-run seed reads recent chats (30 days) so startup never scans from epoch. */
const RECENT_SEED_MS = 30 * DAY;

const CursorRecord = z.object({
  at: z.string(),
  id: z.string(),
});
const ActiveEntry = z.object({
  at: z.string(),
  pushId: z.string(),
});
const SeenChatMessagesSchema = z.object({
  active: z.record(z.string(), ActiveEntry).default({}),
  notified: z.record(z.string(), CursorRecord).default({}),
  seeded: z.boolean().default(false),
});
export type SeenChatMessages = z.infer<typeof SeenChatMessagesSchema>;

/** Canonical opaque 16-hex pushId for a chat ref (identical across server, iOS, Mac, Android). */
export const chatPushIdOf = (chatRef: string): string => pushIdOf(chatRef);

export interface MessageNotifySource {
  messaging: MessagingReads;
  name: SourceName;
}

export interface MessageNotifyDeps {
  coalesceMs?: number;
  deletions: () => Deletions;
  groupDefault: () => GroupNotifications;
  instructions: (
    subject: InstructionSubject,
    now: Date
  ) => Parameters<typeof effectOf>[0];
  isNetworkEnabled: (source: SourceName) => boolean;
  marks: (now: Date) => ChatMarksFile;
  now: () => Date;
  people: () => Promise<ChatPeople>;
  push: (push: Push) => Promise<boolean>;
  readFilterReadings: () => ReturnType<typeof readFilterReadings>;
  readThrough: () => Record<string, ChatCursor>;
  seenPath: string;
  sources: () => readonly MessageNotifySource[];
}

export const messageNotifyDepsNow = (
  sources: () => readonly MessageNotifySource[]
): MessageNotifyDeps => ({
  deletions: deletionsNow,
  groupDefault: readGroupNotifications,
  instructions: (subject, now) => instructionsFor(subject, now),
  isNetworkEnabled: readMessageNotifications,
  marks: (now) => readChatMarks(now),
  now: clock,
  people: readPeople,
  push: (p) => notifyPhone(p),
  readFilterReadings,
  readThrough: () => readChatReadThrough().chats,
  seenPath: SEEN_CHAT_MESSAGES,
  sources,
});

function readSeenState(path: string): SeenChatMessages {
  const parsed = SeenChatMessagesSchema.safeParse(readJson(path));
  return parsed.success
    ? parsed.data
    : { active: {}, notified: {}, seeded: false };
}

function writeSeenState(path: string, state: SeenChatMessages): void {
  writeJson(path, state);
}

export interface EvaluatedChatNotification {
  chatRef: string;
  cursor: ChatCursor;
  decision: MessageNotifyDecision;
  pushId: string;
}

/**
 * Stateful, non-blocking controller wired into `chat-sync`:
 * - Evaluates changed chats deterministically
 * - Coalesces bursts per chat (first immediate, follow-ups within 3s trailing)
 * - Persists `notified` cursor only after `push` succeeds (crash-safe)
 * - Performs bounded 5-minute startup catch-up (zero historical flood on first seed)
 * - Emits `chat.messages.removed` when active chats are read, muted, archived, hidden, filtered, or disabled
 */
export function messageNotifyControllerOf(deps: MessageNotifyDeps) {
  const coalesceMs = deps.coalesceMs ?? COALESCE_MS;
  const inTurn = oneAtATime();
  const lastSentAt = new Map<string, number>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingPush = new Map<
    string,
    { cursor: ChatCursor; level: PushLevel; pushId: string }
  >();
  let state = readSeenState(deps.seenPath);
  let stopped = false;

  const clearPending = (chatRef: string): void => {
    const timer = pendingTimers.get(chatRef);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingTimers.delete(chatRef);
    }
    pendingPush.delete(chatRef);
  };

  const persist = (): void => {
    try {
      writeSeenState(deps.seenPath, state);
    } catch (error: unknown) {
      log("run.error", { ...errorOf(error), step: "message-notify.persist" });
    }
  };

  const evaluateChat = (
    source: MessageNotifySource,
    summary: ChatSummary,
    through: ReadThrough | undefined,
    now: Date,
    marks: ChatMarksFile,
    lifeReadThrough: Record<string, ChatCursor>,
    deletions: Deletions,
    people: ChatPeople,
    caught: ReadonlySet<string>
  ): EvaluatedChatNotification | null => {
    const chatRef = chatRefOf(source.name, summary.chat);
    const pushId = chatPushIdOf(chatRef);
    const seen = state.notified[chatRef];
    const canon = people.canon ?? ((ref: string) => ref);
    const hidden = hiddenSubjectsOf(marks, canon);
    const person = personOfChat({ source: source.name, summary }, people);

    // Skip non-notifying events (system, non-missed calls, hidden messages/senders) so they never shadow a real message.
    const recent = chatMessagesShownOf(
      source.name,
      source.messaging.page(summary.chat, {}, 10),
      deletions
    );
    const hiddenIds = new Set(marks.chats[chatRef]?.hidden);
    const newestIncoming =
      recent.find(
        (m) =>
          !m.fromMe &&
          m.deleted === null &&
          !hiddenIds.has(m.id) &&
          m.kind !== "system" &&
          (m.kind !== "call" || m.call?.missed === true) &&
          (!summary.isGroup ||
            !isGroupSenderHidden(
              hidden,
              canon,
              people.resolve(m.sender, source.name)
            ))
      ) ?? null;
    const messageCandidate =
      newestIncoming &&
      isNewerThan({ at: newestIncoming.at, id: newestIncoming.id }, seen)
        ? newestIncoming
        : null;

    // Inspect newest reaction to owner's message (caught on both `changedPass` and `inPlacePass`).
    const reactionCandidate = newestReactionAfter(
      summary,
      source.name,
      deletions,
      seen?.at,
      hidden,
      people
    );
    const cursor = candidateCursorOf(messageCandidate, reactionCandidate);
    if (!cursor || !isNewerThan(cursor, seen)) {
      return null;
    }

    const lifeCursor = lifeReadThrough[chatRef];
    const { mine, unread } = unreadOf(
      source.name,
      summary.chat,
      source.messaging,
      through,
      lifeCursor,
      deletions
    );
    const isAlreadyRead =
      unread === 0 &&
      (mine !== null ? !isPast(cursor, mine) : Boolean(through));

    let isHidden = isChatHidden(
      hidden,
      canon,
      chatRef,
      summary.isGroup ? null : person
    );
    if (!isHidden && summary.isGroup && messageCandidate !== null) {
      const senderRef = people.resolve(messageCandidate.sender, source.name);
      isHidden = isGroupSenderHidden(hidden, canon, senderRef);
    }

    const instructions = deps.instructions(
      {
        channels: [source.name, summary.chat],
        ...(person !== null ? { people: [person] } : {}),
      },
      now
    );

    const decision = messageNotifyDecisionOf({
      chatRef,
      groupDefault: deps.groupDefault(),
      instructions,
      isAlreadyRead,
      isFilterCaught: caught.has(chatRef),
      isGroup: summary.isGroup,
      isHidden,
      isNetworkArchived: through?.network.archived === true,
      isNetworkMuted: isNetworkMutedAt(through?.network.mutedUntil, now),
      marks,
      message: messageCandidate,
      networkEnabled: deps.isNetworkEnabled(source.name),
      now,
      person,
      reaction: reactionCandidate,
    });

    return { chatRef, cursor, decision, pushId };
  };

  const sendNow = async (
    chatRef: string,
    payload: { cursor: ChatCursor; level: PushLevel; pushId: string }
  ): Promise<boolean> => {
    if (stopped) {
      return false;
    }
    const nowMs = deps.now().getTime();
    lastSentAt.set(chatRef, nowMs);
    const accepted = await deps
      .push({
        kind: "chat.message",
        level: payload.level,
        pushId: payload.pushId,
      })
      .catch((error: unknown) => {
        log("run.error", {
          ...errorOf(error),
          chatRef,
          step: "message-notify.push",
        });
        return false;
      });
    // Crash-safety invariant: only advance persisted cursor after push is accepted.
    if (accepted) {
      state.notified[chatRef] = payload.cursor;
      state.active[chatRef] = {
        at: new Date(nowMs).toISOString(),
        pushId: payload.pushId,
      };
      persist();
    }
    return accepted;
  };

  const scheduleOrSend = async (
    evaluated: EvaluatedChatNotification
  ): Promise<void> => {
    if (!evaluated.decision.notify || stopped) {
      return;
    }
    const { chatRef, cursor, pushId } = evaluated;
    const { level } = evaluated.decision;
    const nowMs = deps.now().getTime();
    const prevMs = lastSentAt.get(chatRef);
    const elapsed = prevMs === undefined ? coalesceMs : nowMs - prevMs;

    if (elapsed >= coalesceMs && !pendingTimers.has(chatRef)) {
      await sendNow(chatRef, { cursor, level, pushId });
      return;
    }

    // Coalesce burst into a single trailing push; keep highest loudness level in window.
    const existing = pendingPush.get(chatRef);
    const mergedLevel: PushLevel =
      existing?.level === "time-sensitive" || level === "time-sensitive"
        ? "time-sensitive"
        : existing?.level === "active" || level === "active"
          ? "active"
          : "passive";
    pendingPush.set(chatRef, { cursor, level: mergedLevel, pushId });

    if (!pendingTimers.has(chatRef)) {
      const delay = Math.max(0, coalesceMs - elapsed);
      const timer = setTimeout(() => {
        pendingTimers.delete(chatRef);
        void inTurn(async () => {
          const queued = pendingPush.get(chatRef);
          pendingPush.delete(chatRef);
          if (
            !queued ||
            stopped ||
            !isNewerThan(queued.cursor, state.notified[chatRef])
          ) {
            return;
          }
          // Re-evaluate live state before flushing so a chat read/muted/hidden during the coalesce window never fires.
          const fresh = (await evaluateRefs([chatRef]))[0];
          if (fresh?.decision.notify === true) {
            const finalLevel: PushLevel =
              queued.level === "time-sensitive" ||
              fresh.decision.level === "time-sensitive"
                ? "time-sensitive"
                : fresh.decision.level;
            await sendNow(chatRef, {
              cursor: fresh.cursor,
              level: finalLevel,
              pushId: fresh.pushId,
            });
          }
        });
      }, delay);
      pendingTimers.set(chatRef, timer);
    }
  };

  /** First run: seed cursors for all recent chats without sending historical pushes. */
  const seedIfNeeded = (): boolean => {
    if (state.seeded) {
      return false;
    }
    const sources = deps.sources();
    const seedSince = new Date(deps.now().getTime() - RECENT_SEED_MS);
    for (const s of sources) {
      const summaries = s.messaging.chatList(seedSince);
      for (const summary of summaries) {
        const chatRef = chatRefOf(s.name, summary.chat);
        const topReaction = summary.reactionsToHim.toSorted((a, b) =>
          byInstant(b.at, a.at)
        )[0];
        const msgCursor = summary.lastIncoming ?? {
          at: summary.last.at,
          id: summary.last.id,
        };
        const cursor =
          topReaction && byInstant(topReaction.at, msgCursor.at) > 0
            ? {
                at: topReaction.at,
                id: `rx:${topReaction.on}:${topReaction.sender}:${topReaction.key}`,
              }
            : msgCursor;
        state.notified[chatRef] = cursor;
      }
    }
    state.seeded = true;
    persist();
    return true;
  };

  const evaluateRefs = async (
    chatRefs: readonly string[]
  ): Promise<EvaluatedChatNotification[]> => {
    const sources = deps.sources();
    const bySource = new Map<SourceName, Set<string>>();
    for (const ref of chatRefs) {
      try {
        const parsed = chatOf(ref);
        const set = bySource.get(parsed.source) ?? new Set<string>();
        set.add(parsed.chat);
        bySource.set(parsed.source, set);
      } catch {
        // Ignore malformed ref.
      }
    }
    if (bySource.size === 0) {
      return [];
    }
    const now = deps.now();
    const marks = deps.marks(now);
    const lifeReadThrough = deps.readThrough();
    const deletions = deps.deletions();
    const people = await deps.people();
    const summariesBySource = new Map<SourceName, ChatSummary[]>();
    const lookupSince = new Date(now.getTime() - CATCH_UP_WINDOW_MS);
    for (const s of sources) {
      const wanted = bySource.get(s.name);
      if (!wanted || wanted.size === 0) {
        continue;
      }
      const list = s.messaging.chatList(lookupSince, undefined, {
        chats: [...wanted],
        only: true,
      });
      if (list.length > 0) {
        summariesBySource.set(s.name, list);
      }
    }
    if (summariesBySource.size === 0) {
      return [];
    }
    const caught = buildNotifyFilterCaught(
      deps,
      sources,
      summariesBySource,
      marks,
      deletions,
      now
    );
    const results: EvaluatedChatNotification[] = [];
    for (const s of sources) {
      const list = summariesBySource.get(s.name);
      if (!list || list.length === 0) {
        continue;
      }
      const throughs = s.messaging.readThrough(list.map((c) => c.chat));
      for (const summary of list) {
        const evaluated = evaluateChat(
          s,
          summary,
          throughs.get(summary.chat),
          now,
          marks,
          lifeReadThrough,
          deletions,
          people,
          caught
        );
        if (evaluated) {
          results.push(evaluated);
        }
      }
    }
    return results;
  };

  /**
   * Process a set of moved chat refs (from `changedPass` or `inPlacePass`).
   * Returns a map of `chatRef -> PushLevel` for every chat approved to notify (so `chat.changed` can
   * stamp `notify?: PushLevel` for Mac Catalyst without duplicating filter logic in Swift).
   */
  const onChatsMovedUnlocked = async (
    chatRefs: readonly string[]
  ): Promise<Map<string, PushLevel>> => {
    const approved = new Map<string, PushLevel>();
    if (stopped || chatRefs.length === 0 || seedIfNeeded()) {
      return approved;
    }
    for (const evaluated of await evaluateRefs(chatRefs)) {
      if (evaluated.decision.notify) {
        approved.set(evaluated.chatRef, evaluated.decision.level);
        await scheduleOrSend(evaluated);
      }
    }
    return approved;
  };

  const onChatsMoved = (
    chatRefs: readonly string[]
  ): Promise<Map<string, PushLevel>> =>
    inTurn(() => onChatsMovedUnlocked(chatRefs));

  /**
   * Bounded startup catch-up: on first run seeds without flooding; on restarts scans only chats
   * active in the last 5 minutes so messages interrupted during a 3s coalesce window are never lost.
   */
  const startupCatchUp = (): Promise<void> =>
    inTurn(async () => {
      if (stopped || seedIfNeeded()) {
        return;
      }
      const since = new Date(deps.now().getTime() - CATCH_UP_WINDOW_MS);
      const recentRefs = deps
        .sources()
        .flatMap((s) =>
          s.messaging.chatList(since).map((c) => chatRefOf(s.name, c.chat))
        );
      if (recentRefs.length > 0) {
        await onChatsMovedUnlocked(recentRefs);
      }
    });

  const checkDismissals = (): Promise<string[]> =>
    inTurn(async () => {
      if (stopped) {
        return [];
      }
      return await checkNotifyDismissals({
        clearPending,
        deps,
        pendingPush,
        persist,
        state,
      });
    });

  const stop = (): void => {
    stopped = true;
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    pendingPush.clear();
  };

  return {
    checkDismissals,
    onChatsMoved,
    seedIfNeeded,
    startupCatchUp,
    stateNow: () => state,
    stop,
  };
}

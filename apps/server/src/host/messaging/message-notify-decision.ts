import type { PushLevel } from "@life/push-relay/push";

import { byInstant } from "../../core/clock";
import type { GroupNotifications } from "../../core/settings-schema";
import type { SourceName } from "../../core/source-name";
import { isChatMessageGone } from "../../memory/corrections/chat-deletions";
import type { Deletions } from "../../memory/corrections/deletions";
import { effectOf } from "../../memory/matters/instructions";
import type { ChatMarksFile } from "../../records/chat-mark";
import type {
  ChatCursor,
  ChatMessage,
  ChatSummary,
} from "../../wire/chat-message";
import type { ChatPeople } from "./chat-fold";
import { isPast, messageNotifyOf } from "./chat-marks";
import type { HiddenSubjects } from "./hidden-in-life";
import { hasAnyHidden, isGroupSenderHidden } from "./hidden-in-life";

// Pure deterministic incoming-message notification decision (zero AI, zero I/O).
// Precedence (Plan rev 3 & UI/UX spec §0):
// network switch (`messaging.messageNotifications[source]`) -> valid incoming event -> hidden ->
// archived / filtered -> mute (Life or network unless explicit chat `notify: "on"`) ->
// `messageNotifyOf` (chat > 1:1 person > `messaging.groupNotifications` > "on"; draft-only
// `sources[source].notify` never silences messages) -> standing `quiet`/`interrupt` instructions.

export interface MessageNotifyInput {
  chatRef: string;
  groupDefault: GroupNotifications;
  instructions: Parameters<typeof effectOf>[0];
  isAlreadyRead: boolean;
  isFilterCaught: boolean;
  isGroup: boolean;
  isHidden: boolean;
  isNetworkArchived: boolean;
  isNetworkMuted: boolean;
  marks: Pick<ChatMarksFile, "chats" | "people">;
  message?: Pick<
    ChatMessage,
    "at" | "call" | "deleted" | "fromMe" | "id" | "kind"
  > | null;
  networkEnabled: boolean;
  now: Date;
  person: string | null;
  reaction?: { at: string; emoji: string; on: string; sender: string } | null;
}

export type MessageNotifyDecision =
  | { notify: false; why: string }
  | { level: PushLevel; notify: true };

/** Whether a network-level mute is active at `now`. */
export function isNetworkMutedAt(
  mutedUntil: string | null | undefined,
  now: Date
): boolean {
  if (mutedUntil === "always") {
    return true;
  }
  if (typeof mutedUntil === "string" && mutedUntil !== "") {
    const ms = Date.parse(mutedUntil);
    return Number.isFinite(ms) && ms > now.getTime();
  }
  return false;
}

/**
 * Pure deterministic decision for whether one incoming chat message or reaction notifies the owner,
 * and at which `PushLevel`. Draft-only `sources[source].notify` is intentionally excluded.
 */
export function messageNotifyDecisionOf(
  input: MessageNotifyInput
): MessageNotifyDecision {
  if (!input.networkEnabled) {
    return { notify: false, why: "network-off" };
  }

  const hasMessage = input.message !== null && input.message !== undefined;
  const hasReaction = input.reaction !== null && input.reaction !== undefined;
  if (!hasMessage && !hasReaction) {
    return { notify: false, why: "nothing-new" };
  }

  if (
    hasMessage &&
    !hasReaction &&
    input.message !== null &&
    input.message !== undefined
  ) {
    const m = input.message;
    if (m.fromMe) {
      return { notify: false, why: "from-me" };
    }
    if (m.deleted !== null) {
      return { notify: false, why: "deleted" };
    }
    if (m.kind === "system") {
      return { notify: false, why: "system" };
    }
    if (m.kind === "call" && m.call?.missed !== true) {
      return { notify: false, why: "non-missed-call" };
    }
    if (input.isAlreadyRead) {
      return { notify: false, why: "already-read" };
    }
  }

  if (input.isHidden) {
    return { notify: false, why: "hidden" };
  }

  const chatMark = input.marks.chats[input.chatRef];
  const explicitChatNotify = chatMark?.notify;

  if (chatMark?.archived === true) {
    return { notify: false, why: "archived" };
  }
  if (
    input.isNetworkArchived &&
    chatMark?.archived !== false &&
    explicitChatNotify !== "on"
  ) {
    return { notify: false, why: "network-archived" };
  }
  if (
    input.isFilterCaught &&
    chatMark?.archived !== false &&
    explicitChatNotify !== "on"
  ) {
    return { notify: false, why: "filtered" };
  }
  if (input.isNetworkMuted && explicitChatNotify !== "on") {
    return { notify: false, why: "network-muted" };
  }

  const effective = messageNotifyOf(
    input.marks,
    input.chatRef,
    input.person,
    input.isGroup,
    input.groupDefault
  );
  if (effective === "off") {
    return { notify: false, why: "notify-off" };
  }

  const interrupt = effectOf(input.instructions, "interrupt", "quiet");
  if (interrupt === false) {
    return { level: "passive", notify: true };
  }
  if (effective === "quiet") {
    return { level: "passive", notify: true };
  }
  if (interrupt === true) {
    return { level: "time-sensitive", notify: true };
  }
  return { level: "active", notify: true };
}

/** Newest incoming reaction to owner's non-deleted message after `afterAt`. */
export function newestReactionAfter(
  summary: ChatSummary,
  source: SourceName,
  deletions: Deletions,
  afterAt: string | undefined,
  hidden: HiddenSubjects,
  people: ChatPeople
): { at: string; emoji: string; on: string; sender: string } | null {
  const canon = people.canon ?? ((ref: string) => ref);
  const candidates = summary.reactionsToHim
    .filter((r) => {
      if (isChatMessageGone(source, r.on, deletions)) {
        return false;
      }
      if (afterAt !== undefined && byInstant(r.at, afterAt) <= 0) {
        return false;
      }
      if (summary.isGroup && hasAnyHidden(hidden)) {
        const senderRef = people.resolve(r.sender, source);
        if (isGroupSenderHidden(hidden, canon, senderRef)) {
          return false;
        }
      }
      return true;
    })
    .toSorted((a, b) => byInstant(b.at, a.at));
  const top = candidates[0];
  return top
    ? { at: top.at, emoji: top.key, on: top.on, sender: top.sender }
    : null;
}

/** Cursor key for either an incoming message or a reaction. */
export function candidateCursorOf(
  message: ChatMessage | null,
  reaction: { at: string; emoji: string; on: string; sender: string } | null
): ChatCursor | null {
  if (message && reaction) {
    return byInstant(reaction.at, message.at) > 0
      ? {
          at: reaction.at,
          id: `rx:${reaction.on}:${reaction.sender}:${reaction.emoji}`,
        }
      : { at: message.at, id: message.id };
  }
  if (message) {
    return { at: message.at, id: message.id };
  }
  if (reaction) {
    return {
      at: reaction.at,
      id: `rx:${reaction.on}:${reaction.sender}:${reaction.emoji}`,
    };
  }
  return null;
}

export const isNewerThan = (
  candidate: ChatCursor,
  seen: ChatCursor | undefined
): boolean => {
  if (!seen) {
    return true;
  }
  if (candidate.id === seen.id) {
    return false;
  }
  return isPast(candidate, seen);
};

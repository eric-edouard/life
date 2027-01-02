import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { isAgentRepliesOn } from "../../core/settings";
import { messagingNow } from "../../host/messaging/chat-marks";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import type { MatterNow } from "../../records/matter-event";

/**
 * Whether reply matter `m`'s chat exists on an enabled messaging source: fails closed when no chat channel, no
 * messaging reads for it, or no such chat is listed. Groups, strangers, mute, archive, and silence are observer
 * judgment (and read-only agent power for unknown senders), not routing code gates.
 */
const isReplyChatDraftableOf = (m: MatterNow): boolean => {
  const source = m.primary.channel;
  const messaging =
    typeof source === "string" && source !== ""
      ? messagingNow(source)
      : undefined;
  if (typeof source !== "string" || source === "" || messaging === undefined) {
    return false;
  }
  const key = messaging.readChatKeyOf()(
    (m.matterKey ?? "").slice("reply:".length)
  );
  const [summary] = messaging.chatList(clock(), undefined, {
    chats: [key],
    // This chat alone: without it, a source also walks its whole index for the chats active since now.
    only: true,
  });
  return summary !== undefined;
};

/**
 * Whether a reply matter is his standing ask (his "Draft my replies", `isAgentRepliesOn`): claimable under his
 * requests-only mode too (`requestedWakeOf` admits its first wake). Off, or when its chat cannot be checked, a reply
 * matter gets no worker and wakes none.
 */
export const isAskedReplyOf = (matter: MatterNow): boolean =>
  isReplyMatterKeyOf(matter.matterKey) &&
  isAgentRepliesOn() &&
  isReplyChatDraftableOf(matter);

/** A reply matter he has not asked to be drafted (`isAskedReplyOf`). */
export const isUnaskedReplyOf = (matter: MatterNow): boolean =>
  isReplyMatterKeyOf(matter.matterKey) && !isAskedReplyOf(matter);

/**
 * Whether assignment `s` works a reply matter he has not asked to be drafted (`isUnaskedReplyOf`), read now: what
 * dispatch and steering never hand it. His own assignments are never refused here.
 */
export const isUnaskedReplyAssignmentOf = (
  s: Pick<AssignmentRow, "matter_id" | "opened_by">
): boolean => {
  if (s.matter_id === null || s.matter_id === "" || s.opened_by === "owner") {
    return false;
  }
  const matter = readMatterById(readMergedInto()(s.matter_id));
  return Boolean(matter && isUnaskedReplyOf(matter));
};

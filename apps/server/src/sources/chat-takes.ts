import type { ChatTakes, Outgoing } from "./contract";

// What a chat takes besides text (files, mentions, a reaction, a reply), as its send path knows it: a bridge's room
// features (`chatTakesOf`, matrix-content.ts), else the app's own limits. One rule refuses a draft by it
// (`takesProblemOf`, in every send path's `refusal`) and `read_chats` shows it to the agent drafting: they never disagree.

/** A chat that takes no act on a message once sent: no edit, no unsend, neither typing nor read receipts. */
export const NO_MESSAGE_ACTS = {
  edit: false,
  readReceipts: false,
  typing: false,
  unsend: false,
} as const;

/** What of a draft the chat can't take, in words for the asking agent; none when it takes all of it. */
export function takesProblemOf(d: Outgoing, t: ChatTakes) {
  if (d.reaction) {
    if (!t.reaction) {
      return "this chat takes no reactions";
    }
    if (Array.isArray(t.reaction) && !t.reaction.includes(d.reaction)) {
      return `this chat takes only these reactions: ${t.reaction.join(" ")}`;
    }
  } else if (d.onMessage && !t.reply) {
    return "this chat takes no replies";
  }
  if (d.mentions && !t.mentions) {
    return "this chat takes no mentions";
  }
  return d.files && !t.file ? "this chat takes no files" : undefined;
}

/** What a chat takes, in words for the agent drafting into it (`read_chats` with its chat). */
export const takesWordsOf = (t: ChatTakes) =>
  `a draft into this chat takes text${t.file ? ", files" : ""}${t.reply ? ", a reply (`onMessage`)" : ""}${t.reaction ? `, a reaction (an emoji on \`onMessage\`${Array.isArray(t.reaction) ? `: only ${t.reaction.join(" ")}` : ""})` : ""}${t.mentions ? ", mentions" : ""}; nothing else`;

/** A window in seconds as he reads it: "15 minutes", "48 hours", "2 days". */
function durationOf(seconds: number) {
  const [size, unit] =
    [[86_400, "day"] as const, [3600, "hour"] as const].find(
      ([s]) => seconds >= 2 * s
    ) ?? ([60, "minute"] as const);
  const whole = Math.round(seconds / size);
  return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
}

/**
 * Why his `edit` or `unsend` of his own message sent at `sentAt` can't be done now, by the chat's takes (`edits`: how many
 * times it was edited already); none when it can. The one window rule: the send path's own check before it acts and
 * the check at ask both read it.
 */
export function windowProblemOf(
  t: ChatTakes,
  act: "edit" | "unsend",
  sentAt: string,
  now: Date,
  edits = 0
) {
  const w = t[act];
  const doing = act === "edit" ? "editing" : "unsending";
  if (!w) {
    return `this chat allows no ${doing}`;
  }
  if (
    w.maxAgeS !== undefined &&
    now.getTime() - Date.parse(sentAt) > w.maxAgeS * 1000
  ) {
    return `this chat allows ${doing} for ${durationOf(w.maxAgeS)} after it was sent`;
  }
  if (act === "edit" && t.edit && t.edit.maxCount !== undefined) {
    return edits >= t.edit.maxCount
      ? `this chat allows ${t.edit.maxCount} edits of a message`
      : undefined;
  }
}

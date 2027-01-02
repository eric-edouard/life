import { mayHaveGone, refusalKindOf, refusalWordsOf } from "../../core/refused";
import { FORMATTING_FEATURES } from "./chat-contract";
import type { ChatTakes, FormattingFeature, Outgoing } from "./chat-contract";

// What a chat takes besides text (files, mentions, a reaction, a reply), as its send path knows it: a bridge's room
// features (`chatTakesOf`, matrix-content.ts), else the app's own limits. One rule refuses a draft by it
// (`takesProblemOf`, in every send path's `refusal`) and `read_chat_history` shows it to the agent drafting: they never disagree.

/** A chat that takes no act on a message once sent: no edit, no unsend, neither typing nor read receipts. */
export const NO_MESSAGE_ACTS = {
  edit: false,
  readReceipts: false,
  typing: false,
  unsend: false,
} as const;

/** What of a draft the chat can't take, in words for the asking agent; none when it takes all of it. */
export function takesProblemOf(d: Outgoing, t: ChatTakes) {
  if (d.reaction !== undefined && d.reaction !== "") {
    if (t.reaction === false) {
      return "this chat takes no reactions";
    }
    if (Array.isArray(t.reaction) && !t.reaction.includes(d.reaction)) {
      return `this chat takes only these reactions: ${t.reaction.join(" ")}`;
    }
  } else if (d.onMessage !== undefined && d.onMessage !== "" && !t.reply) {
    return "this chat takes no replies";
  }
  if (d.mentions && !t.mentions) {
    return "this chat takes no mentions";
  }
  return d.files && !t.file ? "this chat takes no files" : undefined;
}

const FORMATTING_LABELS: Record<FormattingFeature, string> = {
  blockquote: "quotes",
  bold: "bold",
  code_block: "code blocks",
  headers: "headings",
  inline_code: "inline code",
  inline_link: "links",
  italic: "italic",
  ordered_list: "numbered lists",
  spoiler: "spoilers",
  strikethrough: "strikethrough",
  underline: "underline",
  unordered_list: "bullet lists",
};

/** Human-readable formatting list for `takesWordsOf`; empty when none supported. */
export const formattingWordsOf = (
  features?: readonly FormattingFeature[]
): string => {
  if (!features || features.length === 0) {
    return "";
  }
  const seen = new Set(features);
  const labels: string[] = [];
  for (const key of FORMATTING_FEATURES) {
    if (seen.has(key)) {
      labels.push(FORMATTING_LABELS[key]);
    }
  }
  return labels.length > 0 ? `, formatting (${labels.join(", ")})` : "";
};

/** What a chat takes, in words for the agent drafting into it (`read_chat_history` with its chat). */
export const takesWordsOf = (t: ChatTakes) =>
  `a draft into this chat takes text${formattingWordsOf(t.formatting)}${t.file ? ", files" : ""}${t.reply ? ", a reply (`onMessage`)" : ""}${t.reaction !== false ? `, a reaction (an emoji on \`onMessage\`${Array.isArray(t.reaction) ? `: only ${t.reaction.join(" ")}` : ""})` : ""}${t.mentions ? ", mentions" : ""}${t.edit !== false ? `, an edit of his text (replacesMessage, phone approval required${t.edit.maxAgeS !== undefined ? `, within ${windowDurationOf(t.edit.maxAgeS)}` : ""}${t.edit.maxCount !== undefined ? `, at most ${t.edit.maxCount} edits` : ""})` : ""}; nothing else`;

/** A window in seconds as he reads it: "15 minutes", "48 hours", "2 days". */
function windowDurationOf(seconds: number) {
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
): string | undefined {
  const w = t[act];
  const doing = act === "edit" ? "editing" : "unsending";
  if (w === false) {
    return `this chat allows no ${doing}`;
  }
  if (
    w.maxAgeS !== undefined &&
    now.getTime() - Date.parse(sentAt) > w.maxAgeS * 1000
  ) {
    return `this chat allows ${doing} for ${windowDurationOf(w.maxAgeS)} after it was sent`;
  }
  if (act === "edit" && t.edit !== false && t.edit.maxCount !== undefined) {
    return edits >= t.edit.maxCount
      ? `this chat allows ${t.edit.maxCount} edits of a message`
      : undefined;
  }
  return undefined;
}

const MENTION_WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Where each mention's `@name` stands in `text`, in order: each searched after the one before, and a name only whole
 * (`@Ann` isn't in `@Anna`). A mention with none is missing from the end of the list. The one place that finds them:
 * the rules and the message sent both use it, so they never disagree.
 */
export function mentionsAt(text: string, mentions: { name: string }[]) {
  const found: { at: number; length: number }[] = [];
  let from = 0;
  for (const m of mentions) {
    const tag = `@${m.name}`;
    let at = text.indexOf(tag, from);
    while (at >= 0 && MENTION_WORD_CHAR.test(text[at + tag.length] ?? "")) {
      at = text.indexOf(tag, at + 1);
    }
    if (at < 0) {
      break;
    }
    found.push({ at, length: tag.length });
    from = at + tag.length;
  }
  return found;
}

/**
 * The one error of a draft whose part after the first failed with `e` (each send path's): the draft as a whole may
 * have gone, saying how far it got (`sent` of `parts`: a draft's bubbles, each maybe several messages). `sentIds`, the parts that went, only when the next was surely not sent: then they
 * are all that reached the chat, and his Undo may delete them; else the failed part may be there too.
 */
export const laterPartFailed = (
  e: Error,
  sentIds: string[],
  parts: number,
  sent = sentIds.length
) => {
  const isNextNotSent = refusalKindOf(e) === "not_sent";
  return Object.assign(
    mayHaveGone(
      `${sent} of its ${parts} parts were sent, the next ${isNextNotSent ? "was not sent" : "may have gone"} (${refusalWordsOf(e, "not_sent", "may_have_gone")})`,
      { cause: e }
    ),
    isNextNotSent ? { sentIds } : {}
  );
};

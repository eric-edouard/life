import { z } from "zod";

import { digest } from "../../core/hash";
import { sizeWords } from "../../core/size-words";
import { isoDateTime } from "../../records/fields";
import type { SourceEvent } from "../../records/source";
import { shownChatNameOf } from "../../sources/archive/archived";
import { FORMATTING_FEATURES } from "../../sources/shared/chat-contract";
import {
  syntaxOfChannel,
  visibleMentionsAt,
} from "../../sources/shared/format-message";
import { Party } from "../identity/party";

// A card's draft (.claude/rules/acts-and-sends.md, "Life sends only…"): what an agent gives (`MessageDraft`), what Life stores beside it when
// the card is asked (`StoredDraft`), and the rules both go by. Resolving it is `draft-ask.ts`; sending it is `draft-send.ts`.

const ONE_LINE = /^[^\n]*$/;
const EMOJI = /^\p{RGI_Emoji}$/v;
/** Whether a reaction is one emoji (a joined one counts as one): the rule for a new draft, and for any send. */
export const isOneEmoji = (s: string) => EMOJI.test(s);
/** One line of at most `max` characters, shown whole on his card. */
export const oneLine = (max: number) =>
  z.string().min(1).max(max).regex(ONE_LINE, "one line");

const SHA256 = /^[0-9a-f]{64}$/;
/** JSON-Schema-safe absolute path pattern: Unix `/…`, Windows drive `C:\…` / `C:/…`, or UNC `\\…`. Callers still check native `isAbsolute` before filesystem access. */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * The exact message he approves, shown in full on his card (`resolveDraft`). Chat: `to`, then `text` (or `bubbles`),
 * `files`, or a `reaction` (an emoji on `onMessage`, nothing else); `onMessage` alone is a reply; each `mentions` name
 * is an `@name` of the first bubble, in its order, and a name of its `sender` (`mentionProblemOf`); `forwards` is his typed card's alone
 * (`request-submission.ts`). Mail only: `from`, `subject`, `cc` (`to` then holds addresses).
 */
export const MessageDraft = z
  .object({
    /** Draft bubbles: 2 to 6 messages sent in order into the one chat, in place of `text`; `files`, `onMessage` and `mentions` go with the first. Chat only. */
    bubbles: z.array(z.string().min(1).max(4000)).min(2).max(6).optional(),
    cc: oneLine(400).optional(),
    /** The source it goes through (`whatsapp`, `instagram`…). */
    channel: z.string().min(1).max(40).optional(),
    /** Absolute paths, sent in this order: Life sends the bytes it hashed when the card was asked (`StoredDraft.files`). */
    files: z
      .array(z.string().regex(ABSOLUTE_PATH, "an absolute path").max(1000))
      .min(1)
      .optional(),
    /** A forward: the message `msg:<source>|<id>` whose words and files Life copies when the card is asked, only while their digest (`forwardDigestOf`) is still the one his preview showed. Nothing else of words goes with it. */
    forwards: z
      .object({
        digest: z.string().regex(SHA256),
        message: oneLine(400),
      })
      .strict()
      .optional(),
    from: oneLine(200).optional(),
    mentions: z
      .array(
        z
          .object({
            name: oneLine(80),
            /** A message's sender in the chat, as `read_chat_history` gives it. */
            sender: oneLine(200),
          })
          .strict()
      )
      .max(10)
      .optional(),
    /** A message of the chat, by its id in `read_chat_history`: replied to, or reacted to. */
    onMessage: oneLine(300).optional(),
    /** One emoji (a joined one counts as one): Life sends only it. A refine, not a pattern: a tool's JSON schema can't carry the `v` flag. */
    reaction: z.string().refine(isOneEmoji, "one emoji").optional(),
    /** An edit: the id of one of his own sent messages of the chat whose text `text` replaces. Not the card's `edits` (quick changes). */
    replacesMessage: oneLine(300).optional(),
    /** The `styleDigest` of the communication style it is written in, as `read_chat_history` (a chat) or `read_people_and_organizations` (a mail's first `to`) gives it: an agent's draft must name the current one (`draftStyleRefusalOf`); his typed card has none. */
    styleDigest: z.string().min(1).max(40).optional(),
    subject: oneLine(200).optional(),
    text: z.string().min(1).max(4000).optional(),
    /** A chat key on `channel`, or a person with one 1:1 chat there; stored as the chat's name. */
    to: oneLine(400).describe(
      "A chat's key as `read_chat_history` gives it (never a `chat:` ref), a person with one 1:1 chat on `channel`, or mail addresses"
    ),
    /** Plain translation of `text` into the owner's memory language when `text` is in another language he reads with effort; shown beneath the draft, never sent. */
    translation: z.string().min(1).max(4000).optional(),
    /** `translation` for `bubbles`: one per bubble, in its order. */
    translations: z.array(z.string().min(1).max(4000)).min(2).max(6).optional(),
  })
  .strict();

export type MessageDraft = z.infer<typeof MessageDraft>;

/** One of the chat's last messages before a card was asked, as his card shows it above the draft: a mail's is its first line. */
export const RecentMessage = z
  .object({
    at: isoDateTime,
    /** Its first file; `size` when the file is on this Mac. */
    file: z
      .object({
        /** `fileKindOf`: photo, video, audio, pdf or document. */
        kind: z.string(),
        name: z.string(),
        size: z.int().min(0).optional(),
      })
      .strict()
      .optional(),
    /** The source message id, for minting a chat file token when the card is read. */
    id: z.string().optional(),
    sender: Party,
    text: z.string().optional(),
  })
  .strict();
export type RecentMessage = z.infer<typeof RecentMessage>;

/** A draft's file as Life read it when the card was asked. */
const StampedFile = z
  .object({
    mime: z.string().min(1),
    name: z.string().min(1),
    /** Its real path (links followed). */
    path: z.string().regex(ABSOLUTE_PATH, "an absolute path"),
    sha256: z.string().regex(SHA256),
    size: z.int().min(0),
  })
  .strict();

/** What Life stamps on an `asked` line: the chat it resolved, the files as it read them, the message quoted, the chat's last messages. A card asked before has none and sends nothing. */
export const StoredDraft = MessageDraft.extend({
  chat: z.string().optional(),
  files: z.array(StampedFile).min(1).optional(),
  /** Resolved chat/mail formatting features stamped when the card was asked (omitted when plain or unknown). */
  formatting: z.array(z.enum(FORMATTING_FEATURES)).min(1).optional(),
  /** How many people the chat holds, him included, when it is a group, however few are left in it (the head's "N people"); absent for a 1:1 chat, one its network can't count, and cards asked before 21 Nov 2026. */
  people: z.int().min(1).optional(),
  /** The original of an edit (whole) or the message `onMessage` names: its sender, its first 300 characters (a reaction's whole), a chat's first file and, for mail, its subject. */
  quoted: z
    .object({
      file: RecentMessage.shape.file,
      sender: z.string(),
      subject: z.string().optional(),
      text: z.string(),
    })
    .strict()
    .optional(),
  /** As asked: a card asked before reactions had to be one emoji still reads. */
  reaction: oneLine(16).optional(),
  /** The chat's last 3 messages within 90 days before the card was asked, oldest first (a mail's: the replied thread's last); empty for a new chat. Cards asked before 21 Nov 2026 have none. */
  recent: z.array(RecentMessage).max(3).optional(),
  /** Why Life couldn't send into the chat when the card was asked (its bridge isn't on this Mac): the draft is his to copy and send himself, never sent by Life. */
  sendBlocked: z.string().optional(),
}).strict();
export type StoredDraft = z.infer<typeof StoredDraft>;

/** Who a draft goes to as he reads it, on its card, a push, an answer's result and the action log: a chat's by its name (`shownChatNameOf`), never a bridge tag or an account id a draft asked before stored; a mail's addresses as written. Pure. */
export const shownRecipientOf = (d: Pick<StoredDraft, "chat" | "to">) => {
  const shown =
    d.chat !== undefined && d.chat !== "" ? shownChatNameOf(d.to) : undefined;
  return typeof shown === "string" && shown !== "" ? shown : d.to;
};

const RECENT_FILE_LABELS: Record<string, string> = {
  audio: "Audio",
  document: "File",
  pdf: "PDF",
  photo: "Photo",
  video: "Video",
};
const OPAQUE_FILE_NAME =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[0-9]*[a-f])[0-9a-f]{16,})(?:\.[a-z0-9]{1,8})?$/i;
// Life's refs are lowercase before the colon; a filename like "Re:Budget.pdf" is not one.
const SOURCE_REF_FILE_NAME = /^[a-z]+:[^/\s]+/;

/** The kinds shown as what they are, never by a file's name. */
const MEDIA_KINDS = new Set(["audio", "photo", "video"]);

/**
 * A chat file's readable name as his card and file page show it: a document's real filename when present, else its kind
 * ("Photo", "Video", "Audio", "PDF", "File") rather than a media file's name, a UUID, hash, or raw internal source ref. Pure.
 */
export const shownRecentFileNameOf = (
  name: string | null | undefined,
  kind: string
): string => {
  const trimmed = name?.trim();
  if (
    typeof trimmed === "string" &&
    trimmed !== "" &&
    !MEDIA_KINDS.has(kind) &&
    !OPAQUE_FILE_NAME.test(trimmed) &&
    !SOURCE_REF_FILE_NAME.test(trimmed)
  ) {
    return trimmed;
  }
  return RECENT_FILE_LABELS[kind] ?? "File";
};

/** Whether a stored draft is one Life can send: it resolved a source and a chat (or, for mail, a sender), and its send path wasn't blocked. */
export const isSendable = (d?: StoredDraft): d is StoredDraft =>
  Boolean(
    d &&
    typeof d.channel === "string" &&
    d.channel !== "" &&
    (d.chat ?? d.from ?? "") !== "" &&
    (typeof d.sendBlocked !== "string" || d.sendBlocked === "")
  );

/** A draft's words, one per message it sends: its `bubbles`, else its `text` alone, else none. The only reader of a draft's words. */
export const bubblesOf = (d: Pick<MessageDraft, "bubbles" | "text">) =>
  d.bubbles ?? (typeof d.text === "string" && d.text !== "" ? [d.text] : []);

/** Whether a draft puts words or files into its chat as a new message: not a `reaction` nor an edit (`replacesMessage`), which act on a message. */
export const isNewMessageDraft = (
  d: Pick<MessageDraft, "reaction" | "replacesMessage"> | undefined
) =>
  (d?.reaction === undefined || d.reaction === "") &&
  (d?.replacesMessage === undefined || d.replacesMessage === "");

/** Where his paired phone sent an answer from: a draft on its own chat's page, or anywhere else in the app. */
export type SentFrom = "chat" | "phone";

/**
 * Whether a card's send checks "someone wrote since" (the owner's ruling, 27 Dec 2026): Life's own words, sent where the
 * chat isn't on his screen. Never his own words (typed, or a draft whose bubbles he rewrote, sent from his phone), a
 * draft sent from its chat's page, or an edit of a sent message, which checks its target instead.
 */
export const isChatCheckedOf = (
  d: {
    bubblesByOwner?: readonly number[];
    draft?: Pick<MessageDraft, "replacesMessage">;
  },
  {
    isScheduled = false,
    isTyped,
    sentFrom,
  }: {
    isScheduled?: boolean;
    isTyped: boolean;
    sentFrom: SentFrom | undefined;
  }
) =>
  isScheduled ||
  !(
    d.draft?.replacesMessage !== undefined ||
    isTyped ||
    sentFrom === "chat" ||
    (sentFrom === "phone" && (d.bubblesByOwner?.length ?? 0) > 0)
  );

/**
 * Where "someone wrote since" counts from (glossary "send cursor"): a second, and the messages seen stamped in it, `id`
 * and `sameSecond` (read ids). A message counts when written in a later second, or in that second and not seen: ids
 * are random, so order inside one second means nothing (WhatsApp keeps seconds).
 */
export const Cursor = z
  .object({
    at: isoDateTime,
    id: z.string().min(1).nullable(),
    sameSecond: z.array(z.string().min(1)).max(100),
  })
  .strict();
export type Cursor = z.infer<typeof Cursor>;

/** The cursor of an instant: every message in its second counts. */
export const cursorAt = (at: Date | string): Cursor => ({
  at: new Date(at).toISOString(),
  id: null,
  sameSecond: [],
});

/** The start of the second `at` falls in, in ms: where a read for a cursor begins. */
export const secondOf = (at: string) =>
  Math.floor(Date.parse(at) / 1000) * 1000;

/** Whether message `e` counts past cursor `c` (`Cursor`). */
export const isPastCursor = (e: { at: string; id: string }, c: Cursor) => {
  const [s, cs] = [secondOf(e.at), secondOf(c.at)];
  return s > cs || (s === cs && e.id !== c.id && !c.sameSecond.includes(e.id));
};

/** The latest of `cursors`: the latest second, every message seen in it by any of them counted as seen. */
export function latestCursorOf(cursors: readonly Cursor[]): Cursor {
  const last = Math.max(...cursors.map((c) => secondOf(c.at)));
  const inIt = cursors.filter((c) => secondOf(c.at) === last);
  const [first] = inIt;
  if (first === undefined) {
    throw new Error("latestCursorOf requires at least one cursor");
  }
  if (inIt.length === 1) {
    return first;
  }
  const seen = new Set(
    inIt.flatMap((c) => [
      ...(typeof c.id === "string" && c.id !== "" ? [c.id] : []),
      ...c.sameSecond,
    ])
  );
  return { at: first.at, id: null, sameSecond: [...seen] };
}

/** The digest a forward names (`forwards.digest`):of the message's words and its files' sha256, in order, as his preview showed them. */
export const forwardDigestOf = (text: string, fileDigests: readonly string[]) =>
  digest("sha256", JSON.stringify([text, ...fileDigests]), 64);

/** What breaks a draft's rules for chat or mail only. */
function kindProblemOf(d: MessageDraft, mail: boolean) {
  if (!mail) {
    if (
      (typeof d.from === "string" && d.from !== "") ||
      (typeof d.cc === "string" && d.cc !== "") ||
      (typeof d.subject === "string" && d.subject !== "")
    ) {
      return "`from`, `subject` and `cc` are for mail: a chat takes none";
    }
    return undefined;
  }
  if (
    d.bubbles ||
    d.forwards ||
    (typeof d.replacesMessage === "string" && d.replacesMessage !== "")
  ) {
    return "`bubbles`, `forwards` and `replacesMessage` are for a chat: a mail takes none";
  }
  return typeof d.from === "string" &&
    d.from !== "" &&
    typeof d.subject === "string" &&
    d.subject !== ""
    ? undefined
    : "a mail draft needs `from` and `subject`";
}

/** What breaks a draft's words: it needs some, `bubbles` or `text` (an edit its new `text`), a `translation` beside `text`, `translations` one per bubble. */
function wordsProblemOf(d: MessageDraft): string | undefined {
  if (
    typeof d.replacesMessage === "string" &&
    d.replacesMessage !== "" &&
    (typeof d.text !== "string" || d.text === "")
  ) {
    return "a `replacesMessage` draft needs its new `text`";
  }
  if (
    !(
      (typeof d.text === "string" && d.text !== "") ||
      d.bubbles ||
      d.files ||
      (typeof d.reaction === "string" && d.reaction !== "") ||
      d.forwards
    )
  ) {
    return "a draft needs `text`, `bubbles`, `files`, a `reaction` or `forwards`";
  }
  if (typeof d.text === "string" && d.text !== "" && d.bubbles) {
    return "`bubbles` replaces `text`: give one or the other";
  }
  if (
    typeof d.translation === "string" &&
    d.translation !== "" &&
    (typeof d.text !== "string" || d.text === "")
  ) {
    return "`translation` goes with `text` only";
  }
  return d.translations && d.translations.length !== d.bubbles?.length
    ? "`translations` goes with `bubbles`, one per bubble"
    : undefined;
}

/** What breaks an act's rules: a reaction, a forward or an edit carries only its own part (the edit its new `text`). */
function actProblemOf(d: MessageDraft): string | undefined {
  const { channel: _c, to: _t, ...parts } = d;
  const given = Object.keys(parts);
  if (
    typeof d.reaction === "string" &&
    d.reaction !== "" &&
    !(
      typeof d.onMessage === "string" &&
      d.onMessage !== "" &&
      (typeof d.text !== "string" || d.text === "") &&
      !d.bubbles &&
      !d.files &&
      !d.mentions
    )
  ) {
    return "a `reaction` is an emoji on `onMessage` and nothing else";
  }
  if (d.forwards && given.length > 1) {
    return "a `forwards` draft carries nothing else: Life copies that message's words and files";
  }
  return typeof d.replacesMessage === "string" &&
    d.replacesMessage !== "" &&
    given.some((k) => !["replacesMessage", "text", "translation"].includes(k))
    ? "a `replacesMessage` draft is its new `text` alone"
    : undefined;
}

/** What breaks the draft's rules beyond its shape, in words the agent can fix; none when nothing does. */
export function draftProblemOf(d: MessageDraft, kind: "chat" | "mail") {
  const matched = visibleMentionsAt(
    bubblesOf(d)[0] ?? "",
    d.mentions ?? [],
    syntaxOfChannel(d.channel)
  );
  const missing = d.mentions?.find((_, i) => !matched.includes(i));
  return (
    wordsProblemOf(d) ??
    actProblemOf(d) ??
    (missing
      ? `\`mentions\` names ${missing.name}: \`text\` needs \`@${missing.name}\` (whole, as a word, outside code and links), after the mentions before it`
      : kindProblemOf(d, kind === "mail"))
  );
}

/** The draft as lines of words, for the nightly report: to and text first, then each other part it holds. */
/** A quoted message's words, or its file's name when it is a file alone. */
export const quotedWordsOf = (q: NonNullable<StoredDraft["quoted"]>) =>
  q.text !== "" ? q.text : (q.file?.name ?? "");

export const draftWords = (d: StoredDraft) => [
  `Draft to ${shownRecipientOf(d)}${
    (typeof d.text === "string" && d.text !== "") || d.bubbles
      ? `: ${bubblesOf(d)
          .map((b) => `"${b}"`)
          .join(", ")}`
      : ""
  }`,
  ...(typeof d.translation === "string" && d.translation !== ""
    ? [`Translation: "${d.translation}"`]
    : []),
  ...(d.translations
    ? [`Translations: ${d.translations.map((t) => `"${t}"`).join(", ")}`]
    : []),
  ...(d.files ?? []).map((f) => `File ${f.name} (${sizeWords(f.size)})`),
  ...(d.quoted
    ? [
        `${d.replacesMessage !== undefined ? "Original by" : typeof d.reaction === "string" && d.reaction !== "" ? `Reaction ${d.reaction} to` : "Reply to"} ${d.quoted.sender}: "${quotedWordsOf(d.quoted)}"`,
      ]
    : []),
  ...(d.mentions
    ? [`Mentions ${d.mentions.map((m) => m.name).join(", ")}`]
    : []),
  ...(typeof d.from === "string" && d.from !== "" ? [`From ${d.from}`] : []),
  ...(typeof d.cc === "string" && d.cc !== "" ? [`Cc ${d.cc}`] : []),
  ...(typeof d.subject === "string" && d.subject !== ""
    ? [`Subject ${d.subject}`]
    : []),
];

/** His card can't stand on a message its sender took back, nor one dated after it is asked (#807). */
export function refuseGoneTarget(
  found: SourceEvent | undefined,
  name: string,
  now: Date
) {
  if (found && (found.deleted === true || found.at > now.toISOString())) {
    throw new Error(
      `Not done: \`onMessage\` ${found.id} was ${found.deleted === true ? "deleted for everyone" : "sent after this card"}: pick a message still in ${name}.`
    );
  }
}

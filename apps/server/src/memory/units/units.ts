import { sliceWellFormedOf } from "../../core/clip-words";
import { digest } from "../../core/hash";
import { readImessageAutomation } from "../../core/imessage-automation";
import { redact } from "../../core/redact";
import { settings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import { OWNER } from "../identity/read-truth";
import { time } from "../time/zone-store";
import { callLine } from "./call-line";
import { LIFE_MAIL } from "./life-mail";
import { isDirect, kindOf, sourceOf } from "./sources";
import { dayUnitId } from "./unit-ids";

export const PERSON = /^person:/;

export const UNKNOWN = "unknown:";

export const AGENT = "agent:";

export interface Message {
  at: string;
  bulk?: boolean;
  fromMe: boolean;
  /** Original call line for incremental unit hashes when native evidence changes its rendering. */
  hashText?: string;
  id: string;
  reaction?: SourceEvent["reaction"];
  sender: string;
  text: string;
  /** Mail only: see `SourceEvent.transaction`. */
  transaction?: boolean;
}

/** Where a name or handle was read: a source (its senders' kind, `Descriptor.hasPhoneHandles`) or `"contacts"` (a Contacts field). */
export type HandleFrom = SourceName;

/** A conversation, chat or mail thread across sources: its source and its unit `key` (`source|key`). His `this-is` may be said in one (`inConversation`). */
export const conversationKeyOf = (u: { key: string; source: string }): string =>
  `${u.source}|${u.key}`;

/** Who a name, handle or address is (`foldsOf`, who.ts: the one resolver), or null; `from` where it was read and `inConversation` (`conversationKeyOf`) the conversation, when known. */
export type Resolve = (
  nameOrHandle: string,
  from?: HandleFrom,
  inConversation?: string
) => string | null;

export interface Built {
  messages: Message[];
  /** The whole text, as the models read it. Never stored in memory/: it may hold message text. */
  text: string;
  unit: Unit;
}

export const contentHash = (s: string): string => digest("sha256", s, 16);

type Hashed = Pick<Message, "fromMe" | "id" | "text" | "hashText">;

export const messagesHash = (messages: Hashed[], marked: string[]): string =>
  contentHash(
    messages
      .map(
        (e) =>
          `${e.fromMe ? 1 : 0}${marked.includes(e.id) ? "|kept" : ""}|${e.hashText ?? e.text}`
      )
      .join("\n")
  );

/** The hash (content only, a mark added to a marked line) a message unit had when it held only its first `n` messages: what an earlier reading of it stored. */
export const linesHashOf = ({ messages, unit }: Built, n: number): string =>
  messagesHash(messages.slice(0, n), unit.marked ?? []);

const SUMMARY_MAX = 300;

/** `s` cut at a word within `max` characters, with an ellipsis. */
export const clip = (s: string, max = SUMMARY_MAX) => {
  if (s.length <= max) {
    return s.toWellFormed();
  }
  const space = s.lastIndexOf(" ", max - 1);
  return `${sliceWellFormedOf(s, space > 0 ? space : max - 1)}…`;
};

/** `s` on one line (its whitespace runs flattened), cut at a word within `max` characters. */
export const oneLineOf = (s: string, max: number) =>
  clip(s.replaceAll(/\s+/g, " ").trim(), max);

/** A mail's first body line (its text opens with its subject line when it has one), as `shown` gives it, whole before any cut. */
export const mailLineOf = (
  words: string,
  subject?: string,
  shown = (line: string) => line
) => {
  const [first = "", ...rest] = words.split("\n");
  const lines =
    subject !== undefined && subject !== "" && first.includes(subject)
      ? rest
      : [first, ...rest];
  return oneLineOf(shown(lines.find((l) => l.trim()) ?? ""), 200);
};

/** A reaction target quote, absent after every word was cut. */
export const reactionQuoteOf = (onText?: string) =>
  typeof onText === "string" && onText !== ""
    ? oneLineOf(redact(onText), 120)
    : "";

/** What a unit holding his marks adds to its text (`voiceText`, words.ts): kept, not weighed. */
export const MARKED = "[He asked Life to keep what he says here.]";

/** A recording's label, made by code: "Conversation at 14:05 with Sam, Mai" (his local time; just the time when he was alone). */
export function conversationLabel(start: string, names: string[]) {
  const who = [...new Set(names)].sort();
  return `Conversation at ${time(start)}${who.length > 0 ? ` with ${who.join(", ")}` : ""}`;
}

/** A chat's title when only one other person writes in it that day (a 1:1 chat names its other member). */
export function oneToOne(b: Built) {
  const others = new Set(
    b.messages.filter((m) => !m.fromMe).map((m) => m.sender)
  );
  const chat = kindOf(b.unit.source) === "chat";
  return chat && others.size === 1 && b.unit.title !== b.unit.key
    ? redact(b.unit.title)
    : undefined;
}

/** One list per chat-day, thread-day, note-day, repo-day, device-day, measurement-day or photo-day, by source and local day. */
export const byDay = (events: SourceEvent[]) => [
  ...Map.groupBy(events, dayUnitId).values(),
];

/** A chat-day's or thread-day's title: its chat's name, else for mail "(no subject)", else the chat id. */
export const unitTitle = (first: SourceEvent) =>
  first.chatName ??
  (kindOf(first.source) === "mail" ? "(no subject)" : first.chat);

/**
 * Who wrote a message, as the memory steps read it: him, an agent (its own line, never a person), else whom `resolve`
 * names now, else `unknown:<sender>`.
 */
export function speakerOf(
  source: SourceName,
  m: { fromMe: boolean; sender: string },
  resolve: Resolve,
  inConversation?: string
) {
  if (m.fromMe) {
    return OWNER;
  }
  if (kindOf(source) === "agent") {
    return `${AGENT}${m.sender}`;
  }
  return resolve(m.sender, source, inConversation) ?? `${UNKNOWN}${m.sender}`;
}

/** A line of a unit's text, `HH:MM who: text`: `who` the speaker without `person:`, or `unknownAs` when unresolved. */
export const lineOf = (
  at: string,
  speaker: string,
  unknownAs: string,
  text: string
) =>
  `${time(at)} ${speaker.startsWith(UNKNOWN) ? unknownAs : speaker.replace(PERSON, "")}: ${text}`;

/** A message's text as every reader shows it: a phone call is its call line. */
export function textOf(
  e: SourceEvent,
  showCallWindow = true,
  resolve: Resolve = () => null
) {
  if (e.reaction) {
    const sender = e.reaction.onSender;
    const speaker =
      typeof sender === "string" && sender !== ""
        ? speakerOf(e.source, { fromMe: sender === "me", sender }, resolve)
        : "unknown sender";
    const who = speaker.startsWith(UNKNOWN)
      ? sender
      : speaker.replace(PERSON, "");
    const quoteText = reactionQuoteOf(e.reaction.onText);
    const quote = quoteText ? ` to ${who}: “${quoteText}”` : "";
    return `Reacted ${e.reaction.key}${quote}`;
  }
  return e.phoneCall ? callLine(e, showCallWindow) : e.text;
}

/**
 * A 1:1 chat's person: its other senders, else its key, else its name (never a mail subject or a call-only display name).
 * `isDirect` uses the source's group predicate, else more than one other sender means a group.
 */
export function chatPerson(list: SourceEvent[], resolve: Resolve) {
  const [first] = list;
  return first
    ? oneToOnePersonOf(
        {
          chat: first.chat,
          chatName: list.every((e) => e.phoneCall) ? null : first.chatName,
          others: new Set(
            list
              .filter((e) => !e.fromMe)
              .map((e) => resolve(e.sender, e.source) ?? e.sender)
          ),
          source: first.source,
        },
        resolve
      )
    : null;
}

/** `chatPerson`'s rule over what a reader holds: the chat, its name, and its other writers as resolved (else as written). */
export function oneToOnePersonOf(
  o: {
    chat: string;
    chatName?: string | null;
    others: ReadonlySet<string>;
    source: SourceName;
  },
  resolve: Resolve
) {
  if (!isDirect(o.source, o.chat, o.others.size)) {
    return null;
  }
  const named =
    typeof o.chatName === "string" &&
    o.chatName !== "" &&
    kindOf(o.source) !== "mail"
      ? resolve(o.chatName)
      : null;
  const person = [...o.others].find((x) => x.startsWith("person:"));
  // A chat only he wrote in is with whoever its key names (its source's `handleOf`: a WhatsApp id holds a phone).
  const keyed = sourceOf(o.source).handleOf?.(o.chat) ?? o.chat;
  return (
    person ?? (o.others.size === 0 ? resolve(keyed, o.source) : null) ?? named
  );
}

/** Whether a sender is one of his agents mailing him a report: Life's own sender or the `reports` setting. */
export const isAgentReport = (sender: string) =>
  sender === LIFE_MAIL.from || settings().agentReportSenders.includes(sender);

/** A no-reply address: mail no one answers. */
const NO_REPLY =
  /(^|[-_.+])(no[-_.]?repl(y|ay)|do[-_.]?not[-_.]?reply|ne[-_.]?pas[-_.]?repondre|mailer-daemon|notifications?|failed-payments)([-_.+]|$)/i;

export const isNoReply = (handle: string) =>
  NO_REPLY.test(handle.split("@")[0] ?? "");

/** Whether a mail handle is a sender no one answers or owes: a no-reply address, or his agents' reports. */
export const isMailerHandle = (handle: string) =>
  isAgentReport(handle) || isNoReply(handle);

/**
 * A stored voice unit that is one of the voice server's chapters (it carries the voice server's summary): kept as stored while its
 * conversation is live (`frozenUnits`), never built again, as the facts, his fact-check answers and corrections cite it (.claude/rules/memory.md);
 * its conversation gets no conversation-days.
 * ponytail: a conversation that had chapters when conversation-days came stays chapter-only, even if it grows after;
 * build days for its later turns if that matters.
 */
export const isFrozen = (u: Pick<Unit, "source" | "summary">) =>
  kindOf(u.source) === "voice" && Boolean(u.summary);

/**
 * The chat with Life's retired Telegram bot (its chat id, the `lifeChat` setting): its briefs and answers were
 * Life's output, so neither memory nor the raw chat reads open it. Unset, no chat is Life's.
 */
export const lifeChat = () => settings().lifeChat;

/**
 * Life's own mail, its nightly report and alerts, by sender and subject: reading it back would turn its own output into
 * facts. An agent's report, sent from the same address, is not.
 */
export const isLifeMail = (sender: string, subject: string) =>
  sender === LIFE_MAIL.from && subject.startsWith(LIFE_MAIL.subject);

/** A row iMessage automation's live test made (`testRows`), by its id: never his words, whatever it says. */
const isAutomationTestRow = (id: string) =>
  readImessageAutomation().testRows.includes(id);

/** A message Life wrote: in its own chat, its own mail, or a row of iMessage automation's live test (by id, never by its text). */
export const isLifeOutput = (
  m: Pick<SourceEvent, "chat" | "chatName" | "id" | "sender" | "source">
) =>
  m.chat === lifeChat() ||
  (kindOf(m.source) === "mail" && isLifeMail(m.sender, m.chatName ?? "")) ||
  isAutomationTestRow(m.id);

export { LIFE_MAIL } from "./life-mail";
export {
  SaveOwnerWordsToMemoryInput,
  isSavedLineRef,
  savedLineRefOf,
} from "./told-life";
export { dayUnitId } from "./unit-ids";

export { readUnitDays } from "./read-units";

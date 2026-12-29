import { DAY } from "../../core/clock";
import { AGENT_WORD } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatMessage } from "../../wire/chat-message";
import { deletionsNow } from "../corrections/corrections";
import { deletedEventsOf } from "../corrections/deletions";
import { pagedNow } from "../people/closeness";
import { readPeople } from "../people/read-people";
import { enabledSources, kindOf } from "../units/sources";
import { dayUnitId } from "../units/unit-ids";
import { clip, isLifeOutput, textOf } from "../units/units";

// Reading a communication style (glossary): which one a draft takes (`styleTargetOfChat`, `styleTargetOfMail`), the
// style as stored (`styleForChat`, a pure read), its samples (`styleSampleOf`, `readChatStyleSample`, `readMailStyleSample`),
// and the style want a read leaves when there is writing and no style yet (`styleOrWant`). Nothing here writes memory/:
// a style is made only by `memory/communication-styles/communication-styles.ts`, under the lock (`host/watcher/style-refresh.ts`, the night).

/** The newest messages a style reads, per kind: enough to hear how each writes, whatever the years behind them. */
export const SAMPLE = { chat: 120, mail: 30 } as const;

/** The most of one message shown: a mail's text can run on into quoted history. */
export const MESSAGE_CHARS = { chat: 500, mail: 800 } as const;

/** How old a style gets before new messages rebuild it at night. */
export const REBUILD_AFTER = 7 * DAY;

/** The fewest of his own messages a sample holds for a style to be made: fewer, and `"none"` is the truthful style. */
export const MIN_HIS_MESSAGES = 5;

/** How far back his mails to an address count as writing with it. */
const MAIL_SINCE = 3 * 365 * DAY;

/**
 * The drafts Life sent for him that are not his words (`sentDraftsOf` over the cards now), read only when a gate needs
 * them: given by the caller, since the cards' reader imports this file.
 */
export type ReadSentDrafts = (now?: Date) => ReadonlySet<string>;

/** One message of a sample as the call is shown it. */
export interface StyleSampleMessage {
  at: string;
  fromMe: boolean;
  source: SourceEvent["source"];
  text: string;
  /** Its chat-day (`dayUnitId`): what the call read, as its `reads` count. */
  unit: string;
}

export interface StyleSample {
  chat: StyleSampleMessage[];
  mail: StyleSampleMessage[];
}

/** A message as a sent draft is keyed: its source, its chat and its text. */
export const draftKeyOf = (source: string, chat: string, text: string) =>
  `${source}|${chat}|${text.trim()}`;

/** A sent draft keyed by its network send id (e.g. `gmail:<id>`). */
export const sendIdKeyOf = (id: string) => `id:${id.trim()}`;

/** An email's body without its leading subject line (`mail.ts` / `gmail-archive.ts` prepend `${subject}\n`). */
export const mailBodyOf = (text: string): string => {
  const nl = text.indexOf("\n");
  return (nl === -1 ? text : text.slice(nl + 1)).trim();
};

/**
 * Memoized canonical chat-key resolver per source (`readChatKeyOf`, e.g. folding WhatsApp `@lid` to its phone JID).
 * Safe against unreadable stores: falls back to the raw chat key.
 */
export function canonicalChatResolver(
  messagingOf: (
    source: string
  ) => MessagingReads | undefined = messagingOfSource
): (source: string, chat: string) => string {
  const rules = new Map<string, (key: string) => string>();
  return (source, chat) => {
    let rule = rules.get(source);
    if (!rule) {
      try {
        rule = messagingOf(source)?.readChatKeyOf() ?? ((k: string) => k);
      } catch {
        rule = (k: string) => k;
      }
      rules.set(source, rule);
    }
    return rule(chat);
  };
}

/** Whether a message matches a Life-sent draft in `sent`, under its sendId, raw/canonical chat key, or mail recipient+body. */
export function isSentDraft(
  sent: ReadonlySet<string>,
  source: string,
  chat: string,
  text: string,
  canonicalChatOf?: (source: string, chat: string) => string,
  mail?: { recipients?: readonly string[]; sendId?: string }
): boolean {
  if (sent.size === 0) {
    return false;
  }
  if (
    mail?.sendId !== undefined &&
    mail.sendId !== "" &&
    sent.has(sendIdKeyOf(mail.sendId))
  ) {
    return true;
  }
  if (sent.has(draftKeyOf(source, chat, text))) {
    return true;
  }
  const canonical = canonicalChatOf?.(source, chat);
  if (
    canonical !== undefined &&
    canonical !== chat &&
    sent.has(draftKeyOf(source, canonical, text))
  ) {
    return true;
  }
  if (kindOf(source) === "mail" && (mail?.recipients?.length ?? 0) > 0) {
    const body = mailBodyOf(text);
    for (const recipient of mail?.recipients ?? []) {
      const addr = recipient.trim().toLowerCase();
      if (
        addr !== "" &&
        (sent.has(draftKeyOf("mail", addr, text)) ||
          sent.has(draftKeyOf("mail", addr, body)))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Messages a style reads: both ways, the newest `SAMPLE` of each kind, oldest first. Life's own output, the drafts Life
 * sent for him that are not his words (`sent`, `sentDraftsOf`) and the agent's reports are never writing (drafts must
 * not learn from drafts), nor is a call.
 */
export const styleSampleOf = (
  events: SourceEvent[],
  sent: ReadonlySet<string> = new Set(),
  canonicalChatOf = canonicalChatResolver()
): StyleSample =>
  newestSampleOf(sampleMessagesOf(events, sent, canonicalChatOf));

/** Every message of `events` a style may read (`styleSampleOf`'s rule), as a sample shows it, not yet cut to the newest. */
export const sampleMessagesOf = (
  events: SourceEvent[],
  sent: ReadonlySet<string> = new Set(),
  canonicalChatOf = canonicalChatResolver()
): StyleSampleMessage[] =>
  events
    .filter(
      (e) =>
        !(
          e.phoneCall !== undefined ||
          e.isReaction === true ||
          e.bulk === true ||
          isLifeOutput(e) ||
          e.source === AGENT_WORD ||
          (e.fromMe &&
            isSentDraft(sent, e.source, e.chat, e.text, canonicalChatOf, {
              recipients: e.recipients,
              sendId: e.sendId,
            }))
        ) && e.text.trim() !== ""
    )
    .map((e) => ({
      at: e.at,
      fromMe: e.fromMe,
      source: e.source,
      text: clip(
        textOf(e),
        MESSAGE_CHARS[kindOf(e.source) === "mail" ? "mail" : "chat"]
      ),
      unit: dayUnitId(e),
    }));

/** The newest `SAMPLE` of each kind among `messages`, oldest first. */
export function newestSampleOf(messages: StyleSampleMessage[]): StyleSample {
  const newest = (kind: "chat" | "mail") =>
    messages
      .filter((m) => kindOf(m.source) === kind)
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-SAMPLE[kind]);
  return { chat: newest("chat"), mail: newest("mail") };
}

/** Whether a sample holds writing a style can be made from: at least `MIN_HIS_MESSAGES` of his. */
export const hasWritingOf = (sample: StyleSample) =>
  [...sample.chat, ...sample.mail].filter((m) => m.fromMe).length >=
  MIN_HIS_MESSAGES;

/** A chat page's message as a source's `read` gives it, for the sample. */
const eventOf = (source: string, m: ChatMessage): SourceEvent => ({
  at: m.at,
  chat: m.chat,
  fromMe: m.fromMe,
  id: m.id,
  sender: m.sender,
  source,
  text: m.call ? "" : m.text,
});

/** A source's Messaging reads, when it has them and is on. */
export const messagingOfSource = (source: string) =>
  enabledSources().find((d) => d.name === source)?.messaging;

/**
 * One chat's sample (a chat style's, or the gate of a paged person's wanted from that chat): its newest `SAMPLE.chat`
 * messages, his and others', read on the chat's `(chat, at)` index, what he deleted applied.
 */
export function readChatStyleSample(
  chatRef: string,
  sent: ReadonlySet<string> = new Set(),
  messagingOf: (
    source: string
  ) => MessagingReads | undefined = messagingOfSource
): StyleSample {
  const { chat, source } = chatOfRef(chatRef);
  const m = messagingOf(source);
  if (!m) {
    return { chat: [], mail: [] };
  }
  const rows = m.page(chat, {}, SAMPLE.chat).map((x) => eventOf(source, x));
  return styleSampleOf(deletedEventsOf(source, rows, deletionsNow()), sent);
}

/** A chat ref's source and chat key. */
export function chatOfRef(ref: string) {
  const [source = "", chat = ""] = ref.slice("chat:".length).split("|");
  return { chat, source };
}

/** His mails to `address` within `MAIL_SINCE`, newest last, from every mail source on; one it can't read now gives none. */
const sentMailTo = (address: string, now: Date) =>
  enabledSources()
    .flatMap((s) => {
      try {
        return s.kind === "mail" && s.readSentTo
          ? s.readSentTo([address], new Date(now.getTime() - MAIL_SINCE))
          : [];
      } catch {
        return [];
      }
    })
    .toSorted((a, b) => a.at.localeCompare(b.at));

/** The sample a want names (its `sample`): a chat's (`chat:…`) or an address's (`mail:…`), the drafts in `sent` left out. */
export const styleSampleFor = (
  sample: string,
  now: Date,
  sent: ReadonlySet<string>
) =>
  sample.startsWith("chat:")
    ? readChatStyleSample(sample, sent)
    : readMailStyleSample(sample.slice("mail:".length), now, sent);

/**
 * Whether writing exists to make a style from, by the chat or address it samples: at least `MIN_HIS_MESSAGES` of his in
 * the very sample the maker reads, the drafts Life sent for him left out (a reader and the maker agree). The one gate:
 * below it, `"none"` is the truthful style and no call is made.
 */
export const hasWritingFor = (
  sample: string,
  now: Date,
  sent: ReadonlySet<string>
) => hasWritingOf(styleSampleFor(sample, now, sent));

/**
 * An address's sample: the mails both ways with it since his oldest of the newest `SAMPLE.mail` he sent it, read
 * through each mail source's `read`, what he deleted applied.
 */
export function readMailStyleSample(
  address: string,
  now: Date,
  sent: ReadonlySet<string> = new Set()
): StyleSample {
  const mine = sentMailTo(address, now).slice(-SAMPLE.mail);
  const [oldest] = mine;
  if (!oldest) {
    return { chat: [], mail: [] };
  }
  const ids = new Set(mine.map((m) => m.id));
  const at = address.toLowerCase();
  const events = enabledSources().flatMap((s) => {
    try {
      return s.kind === "mail" && s.read
        ? deletedEventsOf(
            s.name,
            s.read(new Date(oldest.at), now),
            deletionsNow()
          ).filter((e) =>
            e.fromMe ? ids.has(e.id) : e.sender.toLowerCase() === at
          )
        : [];
    } catch {
      return [];
    }
  });
  return styleSampleOf(events, sent);
}

/** People as a style target reads them: who a handle is, and who has a page now. */
export interface StylePeople {
  paged: ReadonlySet<string>;
  resolve: (handle: string, source: string) => string | null | undefined;
}

export async function readStylePeople(): Promise<StylePeople> {
  const people = await readPeople();
  return {
    paged: await pagedNow(people),
    resolve: (h, s) => people.resolve(h, s),
  };
}

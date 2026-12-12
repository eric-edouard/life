import { DAY } from "../../core/clock";
import { AGENT_WORD } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import type { MessagingReads } from "../../sources/shared/contract";
import type { ChatMessage } from "../../wire/chat-message";
import type { StoredDraft } from "../asks/draft";
import { bubbleDigestsOf, bubblesOf } from "../asks/draft";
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
const MESSAGE_CHARS = { chat: 500, mail: 800 } as const;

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

/** A card as `sentDraftsOf` reads it (the decisions' `SubmittedRequestForOwner`): its draft, how it was sent and edited. */
export interface SentCard {
  changed?: readonly string[];
  draft?: StoredDraft;
  fromSuggestion?: { digest: string };
  id: string;
  origin?: string;
  send?: unknown;
  withdrawn?: { replacedBy?: string };
}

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
const draftKeyOf = (source: string, chat: string, text: string) =>
  `${source}|${chat}|${text.trim()}`;

/**
 * The bubbles Life sent for him that are not his words, each keyed as his message coming back from the chat is: every
 * bubble of an agent's card; of his hand edit's copy, the bubbles left as the card he edited had them; of his typed
 * card, all of a translated one (Apple's or the model's words) and any bubble kept unchanged from a quick suggestion
 * (`fromSuggestion`). His typed and hand-edited bubbles teach his style.
 */
export function sentDraftsOf(list: readonly SentCard[]) {
  const editedFrom = new Map(
    list.flatMap((d) =>
      d.withdrawn?.replacedBy ? [[d.withdrawn.replacedBy, d] as const] : []
    )
  );
  return new Set(
    list.flatMap((d) => {
      const x = d.draft;
      if (!(d.send && x?.chat && x.channel)) {
        return [];
      }
      const notHis = notHisBubblesOf(d, x, editedFrom.get(d.id)?.draft);
      return notHis.map((b) =>
        draftKeyOf(x.channel as string, x.chat as string, b)
      );
    })
  );
}

function notHisBubblesOf(
  d: SentCard,
  x: StoredDraft,
  before: StoredDraft | undefined
) {
  const bubbles = bubblesOf(x);
  if (d.origin === "typed") {
    if (x.translation || x.translations) {
      return bubbles;
    }
    if (!d.fromSuggestion) {
      return [];
    }
    const suggested = new Set(d.fromSuggestion.digest.split(" "));
    return bubbles.filter((b) => suggested.has(bubbleDigestsOf([b.trim()])));
  }
  if (d.changed?.includes("edit:hand")) {
    const kept = new Set(
      (before ? bubblesOf(before) : []).map((b) => b.trim())
    );
    return bubbles.filter((b) => kept.has(b.trim()));
  }
  return bubbles;
}

/**
 * Messages a style reads: both ways, the newest `SAMPLE` of each kind, oldest first. Life's own output, the drafts Life
 * sent for him that are not his words (`sent`, `sentDraftsOf`) and the agent's reports are never writing (drafts must
 * not learn from drafts), nor is a call.
 */
export const styleSampleOf = (
  events: SourceEvent[],
  sent: ReadonlySet<string> = new Set()
): StyleSample => newestSampleOf(sampleMessagesOf(events, sent));

/** Every message of `events` a style may read (`styleSampleOf`'s rule), as a sample shows it, not yet cut to the newest. */
export const sampleMessagesOf = (
  events: SourceEvent[],
  sent: ReadonlySet<string> = new Set()
): StyleSampleMessage[] =>
  events
    .filter(
      (e) =>
        !(
          e.phoneCall ||
          e.isReaction ||
          e.bulk ||
          isLifeOutput(e) ||
          e.source === AGENT_WORD ||
          (e.fromMe && sent.has(draftKeyOf(e.source, e.chat, e.text)))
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
  source: source as SourceEvent["source"],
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

/** The first address of a mail draft's `to`, bare and lower case. */
export const firstAddressOf = (to: string) => {
  const first = to.split(ADDRESS_SEPARATOR)[0] ?? "";
  return (first.match(BRACKETED)?.[1] ?? first).trim().toLowerCase();
};

const ADDRESS_SEPARATOR = /[,;]/;

const BRACKETED = /<([^>]+)>/;

/** People as a style target reads them: who a handle is, and who has a page now. */
export interface StylePeople {
  paged: ReadonlySet<string>;
  resolve: (handle: string, source: string) => string | null | undefined;
}

export async function readStylePeople(): Promise<StylePeople> {
  const people = await readPeople();
  return {
    paged: await pagedNow(people),
    resolve: (h, s) => people.resolve(h, s as SourceEvent["source"]),
  };
}

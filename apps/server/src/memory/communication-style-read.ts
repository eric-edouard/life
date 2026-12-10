import { join } from "node:path";
import { z } from "zod";
import { clock, DAY, MIN } from "../core/clock";
import { appendJsonl, linesOf, readJson, writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { oneAtATimeAcross } from "../core/lock";
import { AGENT_WORD } from "../core/names";
import { LIFE_STATE_DIR } from "../core/paths";
import type { ChatMessage } from "../records/chat-message";
import {
  CommunicationStyle,
  type CommunicationStyleLine,
} from "../records/communication-style";
import { isoDateTime } from "../records/fields";
import type { SourceEvent } from "../records/source";
import type { MessagingReads } from "../sources/contract";
import { pagedNow } from "./closeness";
import {
  type AgentQuestion,
  bubbleDigestsOf,
} from "./decisions/agent-question-lines";
import { deletedEventsOf } from "./deletions";
import { bubblesOf, type StoredDraft } from "./draft";
import { COMMUNICATION_STYLES, deletionsNow } from "./memory-files";
import { chatRefOf } from "./refs";
import { enabledSources, kindOf } from "./sources";
import { dayUnitId } from "./unit-ids";
import { clip, isLifeOutput, textOf } from "./units";
import { readPeople } from "./who";

// Reading a communication style (glossary): which one a draft takes (`styleTargetOfChat`, `styleTargetOfMail`), the
// style as stored (`styleForChat`, a pure read), its samples (`styleSampleOf`, `chatStyleSampleOf`, `mailStyleSampleOf`),
// and the style want a read leaves when there is writing and no style yet (`styleOrWant`). Nothing here writes memory/:
// a style is made only by `memory/communication-styles.ts`, under the lock (`host/style-refresh.ts`, the night).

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
 * Whose style a draft takes, as a ref: a person with a page (`person:<id>`), a chat with none (`chat:<source>|<key>`: a
 * group, or a 1:1 with no paged person), or a mail address with no page (`mail:<address>`).
 */
export type StyleRef = string;
/** A mail address's style ref: the address, lower case. */
export const mailStyleRefOf = (address: string): StyleRef =>
  `mail:${address.trim().toLowerCase()}`;

/** A style's file: a person's by their id, a chat's (`chat:…`) and an address's (`mail:…`) by the digest of their ref. */
export const communicationStylePath = (ref: StyleRef) =>
  ref.startsWith("person:")
    ? join(COMMUNICATION_STYLES, `${ref.slice("person:".length)}.json`)
    : join(
        COMMUNICATION_STYLES,
        `${ref.startsWith("chat:") ? "chat" : "mail"}-${digest("sha256", ref, 8)}.json`
      );

/** A stored style, or null when there is none (or it is in the 6 Nov shape). */
export const readStyleOf = (ref: StyleRef) => {
  const p = CommunicationStyle.safeParse(readJson(communicationStylePath(ref)));
  return p.success ? p.data : null;
};

/** A style's digest: what an agent's draft names (`styleDigest`), changed whenever its lines change. */
export const styleDigestOf = (lines: readonly CommunicationStyleLine[]) =>
  digest("sha256", JSON.stringify(lines), 12);

/** A style as a draft takes it: its digest and lines; `"none"` with no lines where no writing exists yet. */
export interface ChatStyleRead {
  digest: string;
  lines: CommunicationStyleLine[];
}
export const NO_STYLE: ChatStyleRead = { digest: "none", lines: [] };
/** A style as a reader shows it: read, or wanted and being made by `host/style-refresh.ts`. */
export type StyleNow = ChatStyleRead | { state: "being made" };
export const isBeingMade = (s: StyleNow): s is { state: "being made" } =>
  "state" in s;

/** The style wants: one line per read that found writing and no style, drained by `host/style-refresh.ts`. State, not memory. */
export const STYLE_WANTS = join(LIFE_STATE_DIR, "style-wants.jsonl");
/** One want: the style's ref, when, and the chat or address whose writing gates it (a person's: the chat that wanted it). */
export const StyleWant = z
  .object({
    at: isoDateTime,
    ref: z.string().min(1),
    sample: z.string().min(1),
  })
  .strict();
export type StyleWant = z.infer<typeof StyleWant>;
/** The wants file's one turn, across processes: every append and the maker's rewrite take it, so no append is lost. */
export const inWantsTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "style-wants.lock")
);
/** The wants as written, a torn line skipped. */
export const readStyleWants = (path = STYLE_WANTS) =>
  linesOf(path).flatMap((l) => {
    try {
      const w = StyleWant.safeParse(JSON.parse(l));
      return w.success ? [w.data] : [];
    } catch {
      return [];
    }
  });
/** The wants file without `made` (refs the maker settled), under the appenders' turn. */
export const dropStyleWants = (made: ReadonlySet<string>, path = STYLE_WANTS) =>
  inWantsTurn(() => {
    const kept = readStyleWants(path).filter((w) => !made.has(w.ref));
    writeWhole(path, kept.map((w) => `${JSON.stringify(w)}\n`).join(""));
    return Promise.resolve();
  });

/**
 * How long drafts wait on a want (`being made`). Past it, a want not made yet (its calls failed, or a run held the lock)
 * no longer holds them: they take the stored style or `"none"`, and no other want for its ref is appended while it is
 * kept (`WANT_KEPT`).
 */
const DRAFTS_WAIT = 30 * MIN;
/** How long a want stays in the wants file at most, made or not. */
export const WANT_KEPT = DAY;

/** A style as stored now, a pure read: its digest and lines, `being made` while wanted (`DRAFTS_WAIT`), else `"none"`. */
export function styleForChat(
  ref: StyleRef,
  wants = readStyleWants,
  now = clock()
): StyleNow {
  const lines = readStyleOf(ref)?.lines ?? [];
  if (lines.length > 0) {
    return { digest: styleDigestOf(lines), lines };
  }
  return wants().some(
    (w) => w.ref === ref && now.getTime() - Date.parse(w.at) < DRAFTS_WAIT
  )
    ? { state: "being made" }
    : NO_STYLE;
}

/**
 * The drafts Life sent for him that are not his words (`sentDraftsOf` over the cards now), read only when a gate needs
 * them: given by the caller, since the cards' reader imports this file.
 */
export type ReadSentDrafts = () => ReadonlySet<string>;

/**
 * A style for a draft: as stored, else, where writing exists (`hasWriting`) and no want is kept for it, one want
 * appended and `being made`; else `"none"`. Writes only the wants file (state), never memory/.
 */
export async function styleOrWant(
  ref: StyleRef,
  sample: string,
  now: Date,
  readSent: ReadSentDrafts,
  {
    hasWriting = () => hasWritingFor(sample, now, readSent()),
    path = STYLE_WANTS,
  }: { hasWriting?: () => boolean; path?: string } = {}
): Promise<StyleNow> {
  const wants = readStyleWants(path);
  const style = styleForChat(ref, () => wants, now);
  if (
    isBeingMade(style) ||
    style.digest !== "none" ||
    wants.some((w) => w.ref === ref) ||
    !hasWriting()
  ) {
    return style;
  }
  await inWantsTurn(async () =>
    appendJsonl(path, StyleWant, [{ at: now.toISOString(), ref, sample }])
  );
  return { state: "being made" };
}

/** Style lines as `now` shows them: each writer's, with its first quote. Nothing when there is none. */
export const communicationStyleBlock = (lines: CommunicationStyleLine[]) =>
  lines.length > 0
    ? [
        `How you write to them and how they write to you (read every ${REBUILD_AFTER / DAY} days from your latest messages; follow yours when drafting):`,
        ...lines.map((l) => {
          const [q] = l.quotes;
          return `- ${l.writer === "owner" ? "you" : "they"}${l.kind ? `, ${l.kind}` : ""}${l.source ? ` (${l.source})` : ""}: ${l.text}${q ? ` E.g. "${q.text}"` : ""}`;
        }),
        "",
      ]
    : [];

/** A style's head as a reader shows it: its digest, which a draft's `styleDigest` names, or that it is being made. */
export const styleHeadOf = (s: StyleNow) =>
  isBeingMade(s)
    ? "(its communication style is being made: read again in a minute before drafting)"
    : `(styleDigest: ${s.digest}: a draft here carries it)`;

/** One named style's state head and, when ready, its writing lines. */
function communicationStyleLinesOf(subject: string, style: StyleNow) {
  return [
    `${subject} ${styleHeadOf(style)}:`,
    ...(isBeingMade(style) ? [] : communicationStyleBlock(style.lines)),
  ];
}

/** The communication styles of people `refs`, each headed by the person's name and its digest (`none` with no writing), or that it is being made. */
export const communicationStylesOf = (
  refs: readonly string[],
  nameOf: (ref: string) => string
) =>
  refs.flatMap((ref) =>
    communicationStyleLinesOf(`With ${nameOf(ref)}`, styleForChat(ref))
  );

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
export function sentDraftsOf(list: readonly AgentQuestion[]) {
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
  d: AgentQuestion,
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
export function styleSampleOf(
  events: SourceEvent[],
  sent: ReadonlySet<string> = new Set()
): StyleSample {
  const writing = events.filter(
    (e) =>
      !(
        e.phoneCall ||
        e.isReaction ||
        e.bulk ||
        isLifeOutput(e) ||
        e.source === AGENT_WORD ||
        (e.fromMe && sent.has(draftKeyOf(e.source, e.chat, e.text)))
      ) && e.text.trim() !== ""
  );
  const newest = (kind: "chat" | "mail"): StyleSampleMessage[] =>
    writing
      .filter((e) => kindOf(e.source) === kind)
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-SAMPLE[kind])
      .map((e) => ({
        at: e.at,
        fromMe: e.fromMe,
        source: e.source,
        text: clip(textOf(e), MESSAGE_CHARS[kind]),
        unit: dayUnitId(e),
      }));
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
export function chatStyleSampleOf(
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
    ? chatStyleSampleOf(sample, sent)
    : mailStyleSampleOf(sample.slice("mail:".length), now, sent);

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
export function mailStyleSampleOf(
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

/** One chat, one key: a chat ref by its canonical key (`readChatKeyOf`), however a reader or a draft named it. */
export function canonicalChatRefOf(
  chatRef: string,
  messagingOf: (
    source: string
  ) => MessagingReads | undefined = messagingOfSource
) {
  const { chat, source } = chatOfRef(chatRef);
  return chatRefOf(source, messagingOf(source)?.readChatKeyOf()(chat) ?? chat);
}

/**
 * The style a chat's draft takes (`chat:` by its canonical key): a 1:1 whose handle is a person with a page, theirs; a
 * group or any other 1:1, the chat's. People are read only for a 1:1 (`people`, read once by the caller).
 */
export async function styleTargetOfChat(
  chatRef: string,
  people: () => Promise<StylePeople>,
  messagingOf: (
    source: string
  ) => MessagingReads | undefined = messagingOfSource,
  now = clock()
): Promise<StyleRef> {
  const ref = canonicalChatRefOf(chatRef, messagingOf);
  const { chat: key, source } = chatOfRef(ref);
  const [summary] =
    messagingOf(source)?.chatList(now, undefined, { chats: [key] }) ?? [];
  const [handle] = summary?.members ?? [];
  if (
    !(summary && !summary.isGroup && summary.members.length === 1 && handle)
  ) {
    return ref;
  }
  const known = await people();
  const person = known.resolve(handle, source);
  return person && known.paged.has(person) ? person : ref;
}

/** `read` once, on its first call: people read for a pass, only when a 1:1 needs them. */
export function readOnce<T>(read: () => Promise<T>) {
  let kept: Promise<T> | undefined;
  return () => {
    kept ??= read();
    return kept;
  };
}

/** The style a mail draft takes: its first recipient's, a person with a page, else the address's. */
export function styleTargetOfMail(
  address: string,
  source: string,
  people: StylePeople
): StyleRef {
  const person = people.resolve(address, source);
  return person && people.paged.has(person) ? person : mailStyleRefOf(address);
}

/** The words a draft's style refusals say: they name the tool to read it with, never the digest. */
const BEING_MADE = (tool: string) =>
  `Not asked: this chat's communication style is being made: read it with \`${tool}\` again in a minute.`;
const NOT_READ = (tool: string, by: string) =>
  `Not asked: the chat's communication style changed or was not read: read it with \`${tool}\` (\`${by}\`) and draft with it, its \`styleDigest\` on the draft.`;

/**
 * Why an agent's draft (anyone's but his typed card) is refused for its communication style: it must name the style's
 * current digest (`"none"` where no writing exists yet); being made, it waits. None for a draft with no words or no chat.
 */
export async function draftStyleRefusalOf(
  draft: StoredDraft,
  given: string | undefined,
  now: Date,
  readSent: ReadSentDrafts,
  people: () => Promise<StylePeople> = readStylePeople
) {
  if (bubblesOf(draft).length === 0 || !draft.channel) {
    return;
  }
  if (kindOf(draft.channel as SourceEvent["source"]) === "mail") {
    const address = firstAddressOf(draft.to);
    const ref = styleTargetOfMail(address, draft.channel, await people());
    const style = await styleOrWant(
      ref,
      mailStyleRefOf(address),
      now,
      readSent
    );
    return refusalOf(style, given, "read_people_and_organizations", "name");
  }
  if (!draft.chat) {
    return;
  }
  const chatRef = canonicalChatRefOf(chatRefOf(draft.channel, draft.chat));
  const ref = await styleTargetOfChat(chatRef, people, undefined, now);
  const style = await styleOrWant(ref, chatRef, now, readSent);
  return refusalOf(style, given, "read_chats", "chat");
}

const refusalOf = (
  style: StyleNow,
  given: string | undefined,
  tool: string,
  by: string
) => {
  if (isBeingMade(style)) {
    return BEING_MADE(tool);
  }
  return given === style.digest ? undefined : NOT_READ(tool, by);
};

/**
 * The styles drafts into `chatRefs` take, each under its chat ref and digest, or that it is being made (a want appended
 * where writing exists and none is made yet): `read_chats` with a `chat`. Only a source with Messaging reads has chats with a style: a mail thread's draft takes its recipient's
 * (`read_people_and_organizations`), never a chat's. Writes only the wants file.
 */
export async function chatStylesOf(
  named: readonly string[],
  readSent: ReadSentDrafts,
  now = clock(),
  people: () => Promise<StylePeople> = readStylePeople
) {
  const chatRefs = named.filter((r) => messagingOfSource(chatOfRef(r).source));
  if (chatRefs.length === 0) {
    return [];
  }
  const known = readOnce(people);
  const lines = await Promise.all(
    chatRefs.map(async (one) => {
      const chatRef = canonicalChatRefOf(one);
      const style = await styleOrWant(
        await styleTargetOfChat(chatRef, known, undefined, now),
        chatRef,
        now,
        readSent
      );
      return communicationStyleLinesOf(
        `The communication style of ${chatRef}`,
        style
      );
    })
  );
  return lines.flat();
}

/** The chat refs a chat key names: one per source on that holds it, by its canonical key. */
const chatRefsOfKey = (chat: string, now: Date) =>
  enabledSources().flatMap((s) => {
    const key = s.messaging?.readChatKeyOf()(chat);
    return key && s.messaging?.chatList(now, undefined, { chats: [key] }).length
      ? [chatRefOf(s.name, key)]
      : [];
  });

/** `read_chats`' style lines: with one `who`, that person's style; else the chat's (`chatStylesOf`). */
export const readChatsStyleLinesOf = async (
  { chat }: { chat?: string },
  person: string | undefined,
  { nameOf }: { nameOf: (ref: string) => string },
  readSent: ReadSentDrafts
) =>
  person
    ? communicationStylesOf([person], nameOf)
    : await chatStylesOf(chat ? chatRefsOfKey(chat, clock()) : [], readSent);

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/;
/**
 * `read_people_and_organizations` with a mail address no paged person has: the style a mail draft to it takes (a want
 * appended where his mails to it are writing); none for anything else, which reads as a person.
 */
export async function mailStyleNowOf(
  name: string,
  readSent: ReadSentDrafts,
  now = clock(),
  people: () => Promise<StylePeople> = readStylePeople
) {
  const address = name.trim().toLowerCase();
  if (!ADDRESS.test(address)) {
    return;
  }
  const ref = styleTargetOfMail(address, "mail", await people());
  if (ref.startsWith("person:")) {
    return;
  }
  const style = await styleOrWant(ref, ref, now, readSent);
  return {
    address,
    communicationStyle: isBeingMade(style) ? [] : style.lines,
    communicationStyleState: isBeingMade(style)
      ? style
      : { digest: style.digest },
  };
}

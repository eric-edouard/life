import { join } from "node:path";
import { clock, DAY, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import {
  CommunicationStyle,
  type CommunicationStyleLine,
} from "../../records/communication-style";
import type { SourceEvent } from "../../records/source";
import { bubblesOf, type StoredDraft } from "../asks/draft";
import { chatRefOf } from "../refs/refs";
import { COMMUNICATION_STYLES } from "../store/memory-paths";
import { enabledSources, kindOf } from "../units/sources";
import {
  chatOfRef,
  firstAddressOf,
  hasWritingFor,
  messagingOfSource,
  REBUILD_AFTER,
  type ReadSentDrafts,
  readStylePeople,
  type StylePeople,
} from "./style-samples";
import {
  canonicalChatRefOf,
  mailStyleRefOf,
  readOnce,
  type StyleRef,
  styleTargetOfChat,
  styleTargetOfMail,
} from "./style-targets";
import {
  inWantsTurn,
  readStyleWants,
  STYLE_WANTS,
  StyleWant,
} from "./style-wants";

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

/** A style as a reader shows it: read, or wanted and being made by `host/watcher/style-refresh.ts`. */
export type StyleNow = ChatStyleRead | { state: "being made" };

export const isBeingMade = (s: StyleNow): s is { state: "being made" } =>
  "state" in s;

/**
 * How long drafts wait on a want (`being made`). Past it, a want not made yet (its calls failed, or a run held the lock)
 * no longer holds them: they take the stored style or `"none"`, and no other want for its ref is appended while it is
 * kept (`WANT_KEPT`).
 */
const DRAFTS_WAIT = 30 * MIN;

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

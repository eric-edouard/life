import { clock } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import type { SourceEvent } from "../../records/source";
import type { StoredDraft } from "../asks/draft";
import { bubblesOf } from "../asks/draft";
import { chatRefOf } from "../refs/refs";
import { enabledSources, kindOf } from "../units/sources";
import type { StyleNow } from "./communication-style-read";
import {
  communicationStyleLinesOf,
  communicationStylesOf,
  isBeingMade,
  styleForChat,
} from "./communication-style-read";
import type { ReadSentDrafts, StylePeople } from "./style-samples";
import {
  chatOfRef,
  firstAddressOf,
  hasWritingFor,
  messagingOfSource,
  readStylePeople,
} from "./style-samples";
import type { StyleRef } from "./style-targets";
import {
  mailStyleRefOf,
  readCanonicalChatRef,
  readOnce,
  styleTargetOfChat,
  styleTargetOfMail,
} from "./style-targets";
import {
  inWantsTurn,
  readStyleWants,
  STYLE_WANTS,
  StyleWant,
} from "./style-wants";

// The style wants' writers (LIFE_STATE_DIR/style-wants.jsonl, state, never memory/): the maker's drain (`dropStyleWants`)
// and the reads that may leave a want where writing exists and no style is made yet (`styleOrWant` and its callers).

/** The wants file without `made` (refs the maker settled), under the appenders' turn. */
export const dropStyleWants = (made: ReadonlySet<string>, path = STYLE_WANTS) =>
  inWantsTurn(() => {
    const kept = readStyleWants(path).filter((w) => !made.has(w.ref));
    writeWhole(path, kept.map((w) => `${JSON.stringify(w)}\n`).join(""));
    return Promise.resolve();
  });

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
  const chatRef = readCanonicalChatRef(chatRefOf(draft.channel, draft.chat));
  const ref = await styleTargetOfChat(chatRef, people, undefined, now);
  const style = await styleOrWant(ref, chatRef, now, readSent);
  return refusalOf(style, given, "read_chat_history", "chat");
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
 * where writing exists and none is made yet): `read_chat_history` with a `chat`. Only a source with Messaging reads has chats with a style: a mail thread's draft takes its recipient's
 * (`read_people_and_organizations`), never a chat's. Writes only the wants file.
 */
export async function readChatStyles(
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
      const chatRef = readCanonicalChatRef(one);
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

/** `read_chat_history`' style lines: with one `who`, that person's style; else the chat's (`readChatStyles`). */
export const readChatsStyleLines = async (
  { chat }: { chat?: string },
  person: string | undefined,
  { nameOf }: { nameOf: (ref: string) => string },
  readSent: ReadSentDrafts
) =>
  person
    ? communicationStylesOf([person], nameOf)
    : await readChatStyles(chat ? chatRefsOfKey(chat, clock()) : [], readSent);

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/;

/**
 * `read_people_and_organizations` with a mail address no paged person has: the style a mail draft to it takes (a want
 * appended where his mails to it are writing); none for anything else, which reads as a person.
 */
export async function readMailStyleNow(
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

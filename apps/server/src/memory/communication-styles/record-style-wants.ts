import { clock } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import type { Descriptor } from "../../sources/shared/contract";
import { chatRefOf } from "../refs/refs";
import { enabledSources } from "../units/sources";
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
  hasWritingFor,
  messagingOfSource,
  readStylePeople,
} from "./style-samples";
import type { StyleRef } from "./style-targets";
import {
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
  await inWantsTurn(() => {
    appendJsonl(path, StyleWant, [{ at: now.toISOString(), ref, sample }]);
    return Promise.resolve();
  });
  return { state: "being made" };
}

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
      try {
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
      } catch {
        // A messaging store that cannot be read now: skip this chat's style rather than aborting chat history.
        return [];
      }
    })
  );
  return lines.flat();
}

/** The chat refs a chat key names: one per source on that holds it (narrowed to `source` when given), by its canonical key. */
const chatRefsOfKey = (
  chat: string,
  now: Date,
  o?: { source?: string; sources?: readonly Descriptor[] }
): string[] => {
  const list = (o?.sources ?? enabledSources()).filter(
    (s) => o?.source === undefined || s.name === o.source
  );
  return list.flatMap((s) => {
    try {
      const key = s.messaging?.readChatKeyOf()(chat);
      return key !== undefined &&
        key !== "" &&
        (s.messaging?.chatList(now, undefined, { chats: [key], only: true })
          .length ?? 0) > 0
        ? [chatRefOf(s.name, key)]
        : [];
    } catch {
      // A messaging store that cannot be read now: isolate per source so readable chat history is preserved.
      return [];
    }
  });
};

/** `read_chat_history`' style lines: with one `who`, that person's style; else the chat's (`readChatStyles`). */
export const readChatsStyleLines = async (
  {
    chat,
    source,
    sources,
  }: { chat?: string; source?: string; sources?: readonly Descriptor[] },
  person: string | undefined,
  { nameOf }: { nameOf: (ref: string) => string },
  readSent: ReadSentDrafts
) =>
  typeof person === "string" && person !== ""
    ? communicationStylesOf([person], nameOf)
    : await readChatStyles(
        typeof chat === "string" && chat !== ""
          ? chatRefsOfKey(chat, clock(), { source, sources })
          : [],
        readSent
      );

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
    return undefined;
  }
  const ref = styleTargetOfMail(address, "mail", await people());
  if (ref.startsWith("person:")) {
    return undefined;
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

export type { StyleWant } from "./style-wants";
export { STYLE_WANTS, WANT_KEPT, readStyleWants } from "./style-wants";

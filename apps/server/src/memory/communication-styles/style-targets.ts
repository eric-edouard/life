import { clock } from "../../core/clock";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import { chatRefOf } from "../refs/refs";
import type { StylePeople } from "./style-samples";
import { chatOfRef, messagingOfSource } from "./style-samples";

/**
 * Whose style a draft takes, as a ref: a person with a page (`person:<id>`), a chat with none (`chat:<source>|<key>`: a
 * group, or a 1:1 with no paged person), or a mail address with no page (`mail:<address>`).
 */
export type StyleRef = string;

/** A mail address's style ref: the address, lower case. */
export const mailStyleRefOf = (address: string): StyleRef =>
  `mail:${address.trim().toLowerCase()}`;

/** One chat, one key: a chat ref by its canonical key (`readChatKeyOf`), however a reader or a draft named it. */
export function readCanonicalChatRef(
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
  const ref = readCanonicalChatRef(chatRef, messagingOf);
  const { chat: key, source } = chatOfRef(ref);
  const [summary] =
    messagingOf(source)?.chatList(now, undefined, {
      chats: [key],
      only: true,
    }) ?? [];
  const [handle] = summary?.members ?? [];
  if (
    !(
      summary &&
      !summary.isGroup &&
      summary.members.length === 1 &&
      typeof handle === "string" &&
      handle !== ""
    )
  ) {
    return ref;
  }
  const known = await people();
  const person = known.resolve(handle, source);
  return typeof person === "string" && person !== "" && known.paged.has(person)
    ? person
    : ref;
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
  return typeof person === "string" && person !== "" && people.paged.has(person)
    ? person
    : mailStyleRefOf(address);
}

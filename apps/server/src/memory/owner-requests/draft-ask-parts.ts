import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import { clock, DAY } from "../../core/clock";
import { sha256Of } from "../../core/hash";
import { notAsked, notDone } from "../../core/refused";
import { parseSourcedRef, SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import { isPhoneNumber, shownChatNameOf } from "../../sources/archive/archived";
import type {
  FormattingFeature,
  SendPath,
} from "../../sources/shared/chat-contract";
import { takesWordsOf } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import {
  normalizeDraftText,
  syntaxOfChannel,
} from "../../sources/shared/format-message";
import { isMailAddress } from "../../sources/shared/normalize";
import type { StoredDraft } from "../asks/draft";
import { bubblesOf, forwardDigestOf, MessageDraft } from "../asks/draft";
import { readOwnerLanguages } from "../identity/languages";
import {
  isForeignChat,
  loadReadability,
} from "../identity/message-readability";
import { holdsName, nameKey } from "../identity/unit-names";
import { directOf } from "../people/closeness";
import type { People } from "../people/read-people";
import { nameable, readPeople } from "../people/read-people";
import { namedLike } from "../people/who";
import { parseRef } from "../refs/refs";
import { findMessageIn } from "../units/message-by-id";
import { messageWordsOf } from "../units/read-files";
import { enabledSources, sourceOf } from "../units/sources";
import { speakerOf, UNKNOWN } from "../units/units";
import type { Sending } from "./draft-send-parts";
import { isSending, readRaw } from "./draft-send-parts";

/** How far back a draft's chat is looked for. ponytail: a chat silent for a year is unknown; widen it if one bites. */
export const KNOWN_FOR = 365 * DAY;

/** A draft's file of any size as the card stamps it, hashed as it is read, never held whole. Throws `Not done: …` for one it can't carry. */
export async function stampFile(path: string) {
  if (!isAbsolute(path)) {
    throw notDone(`no file at ${path}.`);
  }
  const real = await realpath(path).catch(() => {
    throw notDone(`no file at ${path}.`);
  });
  const info = await stat(real);
  if (!info.isFile()) {
    throw notDone(`${path} isn't a file Life can send (regular files only).`);
  }
  const sha256 = await sha256Of(real);
  if ((await stat(real)).size !== info.size) {
    throw notDone(`${path} is still being written: ask again once it is done.`);
  }
  return {
    mime: Bun.file(real).type.split(";")[0] ?? "application/octet-stream",
    name: basename(real),
    path: real,
    sha256,
    size: info.size,
  };
}

/** Whether a chat is a group by its own id (WhatsApp, iMessage) or its bridge's record, however few are left in it. */
export const isRecordedGroup = (s: Descriptor, chat: string) =>
  s.group?.(chat) ?? s.isPortalGroup?.(chat) === true;

/** A 1:1 chat with no real stored name (absent, or only a phone number / handle) by the known person there, never its key; none for a group or a chat he alone wrote in. */
function oneToOneNameOf(
  chat: string | undefined,
  s: Sending,
  events: SourceEvent[],
  send: SendPath,
  people: People,
  requireKnown: boolean
): string | undefined {
  if (chat === undefined || chat === "") {
    return undefined;
  }
  const handle = s.handleOf?.(chat);
  const byHandle =
    handle !== undefined && handle !== ""
      ? people.resolve(handle, s.name)
      : null;
  if (byHandle !== null) {
    const party = people.partyOf(byHandle);
    if (!party.ref.startsWith(UNKNOWN)) {
      return party.name;
    }
  }
  if (isRecordedGroup(s, chat) || send.people?.(chat) !== 2) {
    return undefined;
  }
  const parties = events
    .filter((e) => e.chat === chat && !e.fromMe)
    .map((e) => people.partyOf(speakerOf(e.source, e, people.resolve)));
  const names = new Set(
    parties
      .filter((p) => !requireKnown || !p.ref.startsWith(UNKNOWN))
      .map((p) => p.name)
  );
  return names.size === 1 ? [...names][0] : undefined;
}

function resolvedChatNameOf(
  chat: string,
  s: Sending,
  events: ReturnType<typeof readRaw>,
  send: SendPath,
  people: People,
  fallback: string
): string {
  const storedName = shownChatNameOf(
    events.findLast((e) => e.chat === chat)?.chatName
  );
  const handle = chat === "" ? undefined : s.handleOf?.(chat);
  const isHandleLike =
    storedName !== null &&
    (isPhoneNumber(storedName) ||
      storedName === chat ||
      (handle !== undefined &&
        storedName.toLowerCase() === handle.toLowerCase()));
  return (
    (storedName !== null && !isHandleLike ? storedName : undefined) ??
    oneToOneNameOf(chat, s, events, send, people, isHandleLike) ??
    storedName ??
    fallback
  );
}

function ambiguousChatErrorOf(
  to: string,
  sourceName: string,
  chats: readonly string[],
  opensHint?: string
): Error {
  return new Error(
    chats.length > 0
      ? `Not done: ${to} has ${chats.length} chats on ${sourceName}: give one as \`to\` (${chats.join(", ")}).`
      : `Not done: no chat of ${to} on ${sourceName} that it can send into: give a chat key from \`read_chat_history\` or a person's name${typeof opensHint === "string" && opensHint !== "" ? `, or ${opensHint}` : ""}.`
  );
}

/** A chat he has that Life can't send into now: its text draft is his to copy (`readStoredDraftCopy`). */
export class UnsendableChat extends Error {}

/**
 * The one chat a draft names on source `s`, by the key it goes by now (`readChatKeyOf`), and the events read to find it,
 * under that key. Throws `Not done: …`, or `UnsendableChat` for a chat named by its key that no send path holds.
 */
export async function resolveDraftChat(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  now: Date,
  people: People
) {
  // The chat's own ref, as an ask from its page or a read names it: that chat of this source or none, never a person's name.
  const ref = parseSourcedRef(draft.to);
  const named = "chat" in ref ? ref : undefined;
  if (named && named.source !== s.name) {
    throw notDone(`${draft.to} is no chat of ${s.name}.`);
  }
  const keyNow = s.messaging?.readChatKeyOf() ?? ((key: string) => key);
  const to = keyNow(named?.chat ?? draft.to);
  const events = readRaw(s, new Date(now.getTime() - KNOWN_FOR)).map((e) => ({
    ...e,
    chat: keyNow(e.chat),
  }));
  const byKey = events.filter((e) => e.chat === to);
  const [person] = named || byKey.length ? [] : directOf([to], events, people);
  const chats = send.holds([
    ...new Set((person?.messages ?? byKey).map((e) => e.chat)),
  ]);
  let chat = chats[0] ?? "";
  let name = resolvedChatNameOf(chat, s, events, send, people, to);
  const opened = chats.length
    ? undefined
    : await send.opens?.(to).catch((error: unknown) => {
        throw notDone(
          `${s.name} couldn't say whether ${to} exists: ${error instanceof Error ? error.message : String(error)}.`
        );
      });
  if (typeof opened === "string" && opened !== "") {
    // The name its owner gave himself, never the account's id: the draft's `chat` keeps the id.
    chat = to;
    name = shownChatNameOf(opened) ?? opened;
  } else if (!chats.length && byKey.length) {
    throw new UnsendableChat(`${s.label} doesn't hold this chat now`);
  } else if (chats.length !== 1) {
    throw ambiguousChatErrorOf(to, s.name, chats, send.opensHint);
  }
  return { chat, events, name };
}

/**
 * Resolves the single chat a `send-on-schedule` standing grant names (`{ channel, chat }`) to its canonical key and
 * human-readable name. Refuses unless the channel can send now and exactly one chat (or one email address) fits.
 */
export async function resolveStandingChatTarget(
  into: { channel: string; chat: string },
  now = clock(),
  sources = enabledSources()
): Promise<{ channel: string; chat: string; name: string }> {
  const sending = sources.filter(
    (x): x is Sending => Boolean(x.send) && isSending(x)
  );
  const s = sending.find((x) => x.name === into.channel);
  if (!s?.send) {
    throw notDone(
      `\`into.channel\` must name a sending source: one of ${sending.map((x) => x.name).join(", ") || "none on this Mac"}.`
    );
  }
  const block = await s.send.block();
  if (block !== undefined && block !== "") {
    throw notDone(`${s.label} can't send now: ${block}.`);
  }
  const target = into.chat.trim();
  const people = await readPeople();
  if (s.kind === "mail") {
    if (target.includes(",") || !isMailAddress(target)) {
      throw notDone(
        `\`into.chat\` for ${s.label} must name one email address, not "${into.chat}".`
      );
    }
    const resolved = people.resolve(target, s.name);
    return {
      channel: s.name,
      chat: target,
      name:
        resolved !== null && resolved !== "" ? people.nameOf(resolved) : target,
    };
  }
  try {
    const { chat, name } = await resolveDraftChat(
      { channel: s.name, text: "x", to: target },
      s,
      s.send,
      now,
      people
    );
    return { channel: s.name, chat, name };
  } catch (error) {
    if (error instanceof UnsendableChat) {
      throw notDone(`${error.message}.`);
    }
    throw error;
  }
}

/**
 * Why a draft's mention may not go. Its `@name` is all his card shows of who the network notifies (its `sender`), so it
 * must be how that writer's own name starts ("Marie maman de Paul" is no @Paul) or another name of theirs, as his word,
 * his directory or his Contacts give it (never a guess), and no part of another writer's of the chat (`there`).
 * shortcut: a member who never wrote there, or whom Life can't place, has no name here, so a namesake among them goes
 * unsaid; read the network's member list if one bites.
 */
export function mentionProblemOf(
  { name, sender }: NonNullable<MessageDraft["mentions"]>[number],
  there: SourceEvent[],
  chatName: string,
  people: People
): string | undefined {
  const theirs = there.filter((e) => !e.fromMe);
  const who = people.readingNow(
    sender,
    theirs.find((e) => e.sender === sender)?.source
  );
  if (!who || who.by === "guess") {
    return `Life doesn't know for sure who ${sender} is, so his card can't show who @${name} notifies: write the name without the mention.`;
  }
  const named = people.readingNow(name);
  /** Everyone it is a whole name or an alias of: a nickname two people share reads as no one (`readingNow`). */
  const called = new Set(
    namedLike(name, nameable(people)).map((p) => people.refOf(`person:${p.id}`))
  );
  if (named && named.by !== "guess") {
    called.add(named.ref);
  }
  const own = people.nameOf(who.ref);
  // An emoji alone has no key: only the very same name is theirs.
  const isOwn =
    own === name ||
    (nameKey(name) !== "" &&
      `${nameKey(own)} `.startsWith(`${nameKey(name)} `));
  if (!(isOwn || called.has(who.ref))) {
    return `@${name} isn't how ${own}'s name starts, nor another name of theirs (${sender} is whom that mention notifies): his card could show the wrong person.`;
  }
  const isShared = [
    ...new Map(theirs.map((e) => [`${e.source}|${e.sender}`, e])).values(),
  ]
    .map((e) => speakerOf(e.source, e, people.resolve))
    .some(
      (ref) =>
        ref !== who.ref &&
        (called.has(ref) ||
          people.nameOf(ref) === name ||
          holdsName(people.nameOf(ref), [name]))
    );
  return isShared
    ? `someone else who writes in ${chatName} goes by ${name} too: mention ${own} by a fuller name, or without the mention.`
    : undefined;
}

/**
 * A blocked send path as `resolveDraftChat` reads it for a draft he copies: every chat the archive read holds, the last one
 * first seen when it holds several (ponytail: first-seen order, not latest written; it only picks the chat his card
 * opens, never one Life sends into), and no chat opened.
 */
export const archiveOnlyOf = (send: SendPath): SendPath => ({
  ...send,
  holds: (chats) => chats.slice(-1),
  opens: undefined,
  opensHint: undefined,
});

/** Normalizes an agent-authored proposal's text/bubbles against the resolved formatting contract; never alters typed/forwarded text. */
export function normalizedProposalWords<
  T extends Pick<MessageDraft, "bubbles" | "mentions" | "text">,
>(
  fields: T,
  formatting: readonly FormattingFeature[] | undefined,
  channel: string
): T {
  const syntax = syntaxOfChannel(channel);
  return {
    ...fields,
    ...(fields.text !== undefined
      ? {
          text: normalizeDraftText(
            fields.text,
            formatting,
            syntax,
            fields.mentions
          ),
        }
      : {}),
    ...(fields.bubbles !== undefined
      ? {
          bubbles: fields.bubbles.map((b, idx) =>
            normalizeDraftText(
              b,
              formatting,
              syntax,
              idx === 0 ? fields.mentions : undefined
            )
          ),
        }
      : {}),
  };
}

/**
 * A draft without the translation its agent gave one written in a language he reads (`readOwnerLanguages`): only what he
 * can't read is translated for him, whatever the agent judged. One too short to tell is read as its chat's last messages are.
 */
export async function withoutNeedlessTranslation(
  draft: MessageDraft,
  recent: StoredDraft["recent"],
  languages = readOwnerLanguages()
): Promise<MessageDraft> {
  const isTranslated =
    draft.translation !== undefined || draft.translations !== undefined;
  if (!(isTranslated && languages)) {
    return draft;
  }
  const readabilityOf = await loadReadability();
  const text = bubblesOf(draft).join("\n");
  const told = readabilityOf(text, languages);
  const isForeign =
    told === "foreign" ||
    (told === "unsure" &&
      isForeignChat(
        (recent ?? []).map((m) => ({ text: m.text ?? "" })),
        languages,
        readabilityOf
      ));
  if (isForeign) {
    return draft;
  }
  const { translation: _one, translations: _each, ...rest } = draft;
  return rest;
}

/**
 * A forward's draft as its card is asked: the message `forwards` names, copied as it is now (its words, its files'
 * paths on this Mac), what he deleted applied. Refused when it is gone (deleted, by him or for everyone, or no reader
 * finds it), when a file of it isn't on this Mac, when it holds nothing to send, or more than a draft holds.
 */
export function forwardedOf(
  draft: MessageDraft & { forwards: NonNullable<MessageDraft["forwards"]> },
  sources: Descriptor[]
): MessageDraft {
  const ref = parseRef(draft.forwards.message);
  const message = "error" in ref || ref.kind !== "message" ? undefined : ref;
  const s = sources.find(
    (x) => x.name === message?.source && x.kind === "chat"
  );
  const found = s && message && findMessageIn(s, message.message);
  if (!s || found?.found !== true || found.event.deleted === true) {
    throw notAsked("that message was deleted.");
  }
  const files = found.event.files ?? [];
  const away = files.find((f) => typeof f.path !== "string" || f.path === "");
  if (away) {
    throw notAsked(
      `that message's file ${away.name ?? away.ref} isn't on this Mac.`
    );
  }
  // As the chat page shows it: the preview's digest is of those words.
  const text = messageWordsOf(
    s.shownTextOf?.(found.event.text) ?? found.event.text
  );
  if (!(text || files.length)) {
    throw notAsked("that message has no words or files to forward.");
  }
  const copied = MessageDraft.safeParse({
    ...draft,
    ...(text ? { text } : {}),
    ...(files.length
      ? {
          files: files.flatMap((f) =>
            typeof f.path === "string" && f.path !== "" ? [f.path] : []
          ),
        }
      : {}),
  });
  if (!copied.success) {
    throw notAsked("that message holds more words than a draft can send.");
  }
  return copied.data;
}

export function checkForwardDigest(
  draft: MessageDraft,
  hashes: string[]
): void {
  if (
    draft.forwards &&
    forwardDigestOf(draft.text ?? "", hashes) !== draft.forwards.digest
  ) {
    throw notAsked("that message changed since you previewed it.");
  }
}

/**
 * What a draft into `chat` takes, by the send path of each source that holds it (`holds`, `takes`), whatever messages
 * were read; none when no source can send into it, or one can't tell now.
 */
export function chatTakesLinesOf(chat?: string, sources = enabledSources()) {
  const lines = sources.flatMap((s) => {
    try {
      return typeof chat === "string" &&
        chat !== "" &&
        s.send !== undefined &&
        s.send.holds([chat]).length > 0
        ? [`${s.label}: ${takesWordsOf(s.send.takes(chat))}`]
        : [];
    } catch {
      // A send path that can't read its store now (Messages without access): it says nothing.
      return [];
    }
  });
  return lines.length > 0 ? [`(${lines.join("; ")})`] : [];
}

/** Who a handle on a source is: `People.resolve`, or the chat page's kept copy of it. */
interface ResolvesHandle {
  resolve: (handle: string, from: SourceName) => string | null;
}

/**
 * Who a request's draft goes to, as a person ref: its stored chat's handle (its source's `handleOf`), or a mail's `to`,
 * read through `resolve`. Null for a source whose chat keys hold no handle, a draft not yet resolved to a chat, or a
 * handle no one has.
 */
export function draftPersonOf(people: ResolvesHandle, d: StoredDraft) {
  const channel = SourceName.safeParse(d.channel);
  const source = channel.success ? sourceOf(channel.data) : undefined;
  const handle =
    source?.kind === "mail"
      ? d.to
      : typeof d.chat === "string" && d.chat !== ""
        ? source?.handleOf?.(d.chat)
        : undefined;
  return typeof handle === "string" && handle !== "" && channel.success
    ? people.resolve(handle, channel.data)
    : null;
}

/**
 * Whether Life only guesses who a draft goes to: its recipient (`draftPersonOf`) is a guess (`isGuess`: not settled, not
 * his word). The chat page draws its "~ " by this; a card's `confirm` asks such a guess beside it (`withDraftConfirms`).
 */
export const isDraftRecipientGuessOf = (
  people: ResolvesHandle & { isGuess: (ref: string) => boolean },
  d: StoredDraft
): boolean => {
  const person = draftPersonOf(people, d);
  return typeof person === "string" && person !== "" && people.isGuess(person);
};

/** Each card with its `confirm`: on a request whose draft goes to someone Life only guesses (`draftPersonOf`), that guess's card, one check asked beside it; none on every other card. */
export function withDraftConfirms<
  C extends { draft?: StoredDraft | null; group: string; ref: string },
>(cards: C[], people: Pick<People, "refOf" | "resolve">) {
  const guessed = new Map(
    cards
      .filter((x) => x.group === "guessed person")
      .map((x) => [people.refOf(x.ref), { ...x, confirm: [] }])
  );
  return cards.map((x) => {
    const person = x.draft && draftPersonOf(people, x.draft);
    const guess =
      typeof person === "string" && person !== ""
        ? guessed.get(people.refOf(person))
        : undefined;
    return { ...x, confirm: guess ? [guess] : [] };
  });
}

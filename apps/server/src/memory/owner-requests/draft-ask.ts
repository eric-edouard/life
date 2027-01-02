import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import { clock, DAY, readEndOf } from "../../core/clock";
import { sha256Of } from "../../core/hash";
import { redact } from "../../core/redact";
import { notAsked, notDone } from "../../core/refused";
import { parseSourcedRef, SourceName } from "../../core/source-name";
import { ME } from "../../records/people-file";
import type { SourceEvent, SourceFile } from "../../records/source";
import { isPhoneNumber, shownChatNameOf } from "../../sources/archive/archived";
import type {
  FormattingFeature,
  SendPath,
} from "../../sources/shared/chat-contract";
import { takesWordsOf } from "../../sources/shared/chat-takes";
import type { Descriptor, SentMail } from "../../sources/shared/contract";
import {
  normalizeDraftText,
  syntaxOfChannel,
} from "../../sources/shared/format-message";
import { isMailAddress, messageIdOfMail } from "../../sources/shared/normalize";
import type { Cursor, RecentMessage, StoredDraft } from "../asks/draft";
import {
  bubblesOf,
  cursorAt,
  draftProblemOf,
  forwardDigestOf,
  MessageDraft,
  refuseGoneTarget,
  secondOf,
  shownRecentFileNameOf,
} from "../asks/draft";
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
import { fileKindOf, messageWordsOf } from "../units/read-files";
import { enabledSources, sourceOf } from "../units/sources";
import { oneLineOf, speakerOf, UNKNOWN } from "../units/units";
import type { Sending } from "./draft-send-parts";
import { isSending, readPathRefusal, readRaw } from "./draft-send-parts";
import { readEditOriginal } from "./edit-original";

// A card's draft as it is asked (.claude/rules/acts-and-sends.md, "Life sends only…"): which chat it names and what of it
// the chat takes, checked and stamped when the card is asked (`resolveDraft`), and what the card shows beside it. The
// send itself, on his answer, is `sendDraft` (draft-send.ts).

/** How far back a draft's chat is looked for. ponytail: a chat silent for a year is unknown; widen it if one bites. */
const KNOWN_FOR = 365 * DAY;

/** How far back his card shows a chat's last messages (`recent`), and how many. */
const RECENT_FOR = 90 * DAY;
const RECENT = 3;

/** A recent message's file as his card shows it: its kind, its readable name (never a UUID or source ref), its size when it is on this Mac. */
const recentFileOf = async (f: SourceFile) => {
  const size = f.path
    ? await stat(f.path).then(
        (x) => x.size,
        () => undefined
      )
    : undefined;
  const kind = fileKindOf(f.mime);
  const raw = f.name ?? (f.path ? basename(f.path) : undefined);
  return {
    kind,
    name: redact(shownRecentFileNameOf(raw, kind)),
    ...(size === undefined ? {} : { size }),
  };
};

/**
 * The last messages before a card is asked, as his card shows them above the draft (`recent`), oldest first: a chat's
 * last 3 within 90 days, as they stood then (none later, none deleted for everyone), its words and first file; a
 * mail's, the one message it replies to (a thread Mail can't name may mix subjects), its first body line. Redacted
 * like every line Life shows, before any cut.
 */
function recentOf(
  events: SourceEvent[],
  mail: boolean,
  people: People,
  now: Date
): Promise<RecentMessage[]> {
  const since = new Date(now.getTime() - RECENT_FOR).toISOString();
  return Promise.all(
    events
      .filter(
        (e) =>
          (mail || (e.at >= since && e.at <= now.toISOString())) &&
          !(e.phoneCall || e.deleted || e.isReaction) &&
          (messageWordsOf(e.text) || e.files?.length)
      )
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-RECENT)
      .map(async (e) => {
        const words = messageWordsOf(e.text);
        // The body line is chosen, then redacted whole, then cut.
        const text = mail
          ? oneLineOf(redact(bodyOf(words, e.chatName)), 200)
          : redact(words);
        const file = !mail && e.files?.[0];
        return {
          at: e.at,
          ...(mail ? {} : { id: e.id }),
          ...(file ? { file: await recentFileOf(file) } : {}),
          sender: people.partyOf(speakerOf(e.source, e, people.resolve)),
          ...(text ? { text } : {}),
        };
      })
  );
}

/** A mail's first body line: its text opens with its subject line when it has one. */
const bodyOf = (text: string, subject?: string) => {
  const [first = "", ...rest] = text.split("\n");
  return (
    (subject && first.includes(subject) ? rest : [first, ...rest]).find((l) =>
      l.trim()
    ) ?? ""
  );
};

/** A draft's file of any size as the card stamps it, hashed as it is read, never held whole. Throws `Not done: …` for one it can't carry. */
async function stampFile(path: string) {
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
const isRecordedGroup = (s: Descriptor, chat: string) =>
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
      : `Not done: no chat of ${to} on ${sourceName} that it can send into: give a chat key from \`read_chat_history\` or a person's name${opensHint ? `, or ${opensHint}` : ""}.`
  );
}

/** A chat he has that Life can't send into now: its text draft is his to copy (`readStoredDraftCopy`). */
class UnsendableChat extends Error {}

/**
 * The one chat a draft names on source `s`, by the key it goes by now (`readChatKeyOf`), and the events read to find it,
 * under that key. Throws `Not done: …`, or `UnsendableChat` for a chat named by its key that no send path holds.
 */
async function resolveDraftChat(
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
  if (opened) {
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
function mentionProblemOf(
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
 * Where a draft goes and the message it answers: a chat's (`resolveDraftChat`), or a mail's, which has no chat (`to` is
 * addresses) and reads the source only for the message a reply quotes. `there` are the events a mention may name.
 */
async function readWhere(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  now: Date,
  origin: "typed" | "proposal" = "proposal"
) {
  const mail = s.kind === "mail";
  const people = await readPeople();
  const { chat, events, name } = mail
    ? {
        chat: undefined,
        events: draft.onMessage
          ? readRaw(s, new Date(now.getTime() - KNOWN_FOR))
          : [],
        name: draft.to,
      }
    : await resolveDraftChat(draft, s, send, now, people);
  const there = mail ? events : events.filter((e) => e.chat === chat);
  const found = there.find((e) => e.id === draft.onMessage);
  if (draft.onMessage && !found) {
    throw new Error(
      mail
        ? `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${s.label}: give the id \`search\` cites for that mail, after \`msg:${s.name}|\` (\`read_chat_history\` reads no mail).`
        : `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${name}: give an id from \`read_chat_history\` for that chat.`
    );
  }
  refuseGoneTarget(found, name, now);
  let original: string | undefined;
  if (draft.replacesMessage !== undefined && chat !== undefined) {
    try {
      original = readEditOriginal(s, chat, draft.replacesMessage, now);
    } catch (error) {
      throw notAsked(error instanceof Error ? error.message : String(error));
    }
    if (origin === "typed") original = undefined;
    else if (redact(original) !== original)
      throw notAsked("Life can't show the full original text for approval.");
  }
  const stranger = draft.mentions?.find(
    (m) => !there.some((e) => !e.fromMe && e.sender === m.sender)
  );
  if (stranger) {
    throw notDone(
      `${stranger.sender} never wrote in ${name}: \`mentions\` takes the \`sender\` of a message there.`
    );
  }
  for (const mention of draft.mentions ?? []) {
    const problem = mentionProblemOf(mention, there, name, people);
    if (problem !== undefined) {
      throw notDone(problem);
    }
  }
  // His own message is `me` (a mail's `sender` stays his address: never read it when `fromMe`); anyone else's is the
  // name his card shows elsewhere (`recent`), never a raw handle.
  const quoted = found && {
    sender: found.fromMe
      ? ME
      : people.partyOf(speakerOf(found.source, found, people.resolve)).name,
    ...(mail && found.chatName ? { subject: redact(found.chatName) } : {}),
    // A reaction's message is shown whole (it is all he sees); a reply's, its first 300 characters.
    text: draft.reaction
      ? redact(messageWordsOf(found.text))
      : redact(messageWordsOf(found.text)).slice(0, 300),
    // Its first file, as a recent message's: a photo sent alone is all there is of it.
    ...(!mail && found.files?.[0]
      ? { file: await recentFileOf(found.files[0]) }
      : {}),
  };
  const shown = mail ? [found].filter((e) => e !== undefined) : there;
  const recent = await recentOf(shown, mail, people, now);
  const since = cursorAt(now);
  since.sameSecond = there
    .filter(
      (e) =>
        !e.isReaction &&
        secondOf(e.at) === secondOf(since.at) &&
        Date.parse(e.at) <= now.getTime()
    )
    .map((e) => e.id);
  return {
    chat,
    name,
    quoted: original !== undefined ? { sender: ME, text: original } : quoted,
    recent,
    since,
  };
}

/**
 * A blocked send path as `resolveDraftChat` reads it for a draft he copies: every chat the archive read holds, the last one
 * first seen when it holds several (ponytail: first-seen order, not latest written; it only picks the chat his card
 * opens, never one Life sends into), and no chat opened.
 */
const archiveOnlyOf = (send: SendPath): SendPath => ({
  ...send,
  holds: (chats) => chats.slice(-1),
  opens: undefined,
  opensHint: undefined,
});

/**
 * A text draft into a chat whose send path is blocked now (`block`, why): his to copy and send himself, its chat read
 * from the archive alone (the bridge that holds its rooms or opens new ones isn't there), stored with `sendBlocked`, so
 * Life never sends it (`isSendable`). Anything but text needs the bridge: refused, a forward (its digest unchecked
 * here) and an edit (it would be stored as a new message) included.
 */
/** Normalizes an agent-authored proposal's text/bubbles against the resolved formatting contract; never alters typed/forwarded text. */
function normalizedProposalWords<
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

async function readStoredDraftCopy(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  block: string,
  now: Date,
  origin: "typed" | "proposal" = "proposal"
): Promise<StoredDraft> {
  if (
    draft.files ||
    draft.reaction ||
    draft.onMessage ||
    draft.mentions ||
    draft.forwards ||
    draft.replacesMessage
  ) {
    throw notDone(
      `${block}, so the draft is his to copy and send himself: text only.`
    );
  }
  const { chat, name, recent } = await readWhere(
    draft,
    s,
    archiveOnlyOf(send),
    now
  );
  const { files: _none, ...rawFields } = await withoutNeedlessTranslation(
    draft,
    recent
  );
  const formatting = send.takes(chat ?? draft.to, draft.from).formatting;
  const fields =
    origin === "proposal"
      ? normalizedProposalWords(rawFields, formatting, s.name)
      : rawFields;
  return {
    ...fields,
    channel: s.name,
    ...(chat ? { chat } : {}),
    ...(formatting && formatting.length > 0
      ? { formatting: [...formatting] }
      : {}),
    recent,
    sendBlocked: block,
    to: name,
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
function forwardedOf(
  draft: MessageDraft & { forwards: NonNullable<MessageDraft["forwards"]> },
  sources: Descriptor[]
): MessageDraft {
  const ref = parseRef(draft.forwards.message);
  const message = "error" in ref || ref.kind !== "message" ? undefined : ref;
  const s = sources.find(
    (x) => x.name === message?.source && x.kind === "chat"
  );
  const found = s && message && findMessageIn(s, message.message);
  if (!s || !found?.found || found.event.deleted) {
    throw notAsked("that message was deleted.");
  }
  const files = found.event.files ?? [];
  const away = files.find((f) => !f.path);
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
      ? { files: files.flatMap((f) => (f.path ? [f.path] : [])) }
      : {}),
  });
  if (!copied.success) {
    throw notAsked("that message holds more words than a draft can send.");
  }
  return copied.data;
}

function checkForwardDigest(draft: MessageDraft, hashes: string[]): void {
  if (
    draft.forwards &&
    forwardDigestOf(draft.text ?? "", hashes) !== draft.forwards.digest
  ) {
    throw notAsked("that message changed since you previewed it.");
  }
}

/**
 * The draft as it is stored when its card is asked: the one chat it names, on the source `channel` names (`to` a chat
 * key there, or a person with exactly one 1:1 chat there the source can send into, else a chat the source can open: a
 * new 1:1 chat by its id), the message it replies to or reacts to, how many people a group holds, the chat's last messages (`recentOf`), its files as read now, the chat's own refusal of
 * anything it can't take. A forward is the message it names, copied now (`forwardedOf`), its digest stamped only when
 * it is still the one his preview showed; an edit names his own message still in the chat. A send path blocked now (its bridge isn't on this Mac), or one that doesn't hold a chat named by its key, still stores a text draft, its chat read
 * from the archive alone, with `sendBlocked`: his to copy, never sent. Throws `Not done: …` in words the asking agent can fix.
 */
export async function resolveDraft(
  asked: MessageDraft,
  now = clock(),
  sources = enabledSources(),
  onSeen?: (since: Cursor) => void,
  origin: "typed" | "proposal" = "proposal"
): Promise<StoredDraft> {
  const sending = sources.filter(
    (x): x is Sending => Boolean(x.send) && isSending(x)
  );
  const s = sending.find((x) => x.name === asked.channel);
  if (!s?.send) {
    throw notDone(
      `a draft's \`channel\` is the source it goes through: one of ${sending.map((x) => x.name).join(", ") || "none on this Mac"}.`
    );
  }
  const problem = draftProblemOf(asked, s.kind === "mail" ? "mail" : "chat");
  if (problem) {
    throw notDone(`${problem}.`);
  }
  const draft = asked.forwards
    ? forwardedOf({ ...asked, forwards: asked.forwards }, sources)
    : asked;
  const block = await s.send.block();
  if (block) {
    return await readStoredDraftCopy(draft, s, s.send, block, now, origin);
  }
  const where = await readWhere(draft, s, s.send, now, origin).catch(
    (error: unknown) => {
      if (error instanceof UnsendableChat) {
        return error;
      }
      throw error;
    }
  );
  if (where instanceof UnsendableChat) {
    return await readStoredDraftCopy(
      draft,
      s,
      s.send,
      where.message,
      now,
      origin
    );
  }
  const { chat, name, quoted, recent, since } = where;
  onSeen?.(since);
  const { files: paths, ...rawFields } = await withoutNeedlessTranslation(
    draft,
    recent
  );
  const formatting = s.send.takes(chat ?? draft.to, draft.from).formatting;
  const fields =
    origin === "proposal" && !draft.forwards
      ? normalizedProposalWords(rawFields, formatting, s.name)
      : rawFields;
  const files: Awaited<ReturnType<typeof stampFile>>[] = [];
  for (const path of paths ?? []) {
    files.push(await stampFile(path));
  }
  checkForwardDigest(
    draft,
    files.map((f) => f.sha256)
  );
  // Kept on a group's draft only, so a phone reads any count as "Send to group": over 2 with him, or a group by its
  // id or its bridge's record, however few are left.
  const people = chat ? (s.send.people?.(chat) ?? 0) : 0;
  const isGroup =
    people > 2 ||
    (chat !== undefined && chat !== "" && isRecordedGroup(s, chat));
  const stored: StoredDraft = {
    ...fields,
    channel: s.name,
    ...(chat ? { chat } : {}),
    ...(formatting && formatting.length > 0
      ? { formatting: [...formatting] }
      : {}),
    ...(isGroup ? { people: Math.max(people, 1) } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(quoted ? { quoted } : {}),
    recent,
    to: name,
  };
  const refusal = await readPathRefusal(s.send, stored);
  if (refusal) {
    throw notDone(
      `${s.label} can't send this: ${typeof refusal === "string" ? refusal : refusal.words}.`
    );
  }
  return stored;
}

/** A mail he sent, with the source that read it: `msg:<source>|<id>` opens it. */
export type HisMail = SentMail & { source: string };

/** How far back a mail draft's check reads his own mail to its recipients (`readHisMailTo`). */
const HIS_MAIL_DAYS = 14;

/**
 * His own mail to any of a draft's recipients (`to`; never only its `cc`: his everyday mail to someone copied in, like
 * his father, answers nothing) in the last `HIS_MAIL_DAYS`, from every source that
 * reads his sent mail (`readSentTo`: Mail's every account, the Gmail archive's), whichever inbox the draft would go
 * from, newest first, at most `most`; none for a chat draft (a mail draft has a `subject`). Read before a card is asked,
 * so he is never asked to send what he already sent from another inbox (the shop report, 3 Dec 2026), and by the
 * watcher to withdraw an open card he answered himself (`withdrawDraftsAnsweredInChat`). A source that can't read now
 * says nothing.
 */
export function readHisMailTo(
  d: Pick<MessageDraft, "subject" | "to"> | undefined,
  now = clock(),
  sources = enabledSources(),
  most = 3
): HisMail[] {
  const addresses = d?.subject
    ? d.to
        .split(",")
        .map((a) => a.trim())
        .filter(isMailAddress)
    : [];
  if (addresses.length === 0) {
    return [];
  }
  const since = new Date(now.getTime() - HIS_MAIL_DAYS * DAY);
  const end = readEndOf(now)?.toISOString() ?? now.toISOString();
  const found = sources.flatMap((x) => {
    try {
      return x.kind === "mail"
        ? (x.readSentTo?.(addresses, since) ?? []).map((m) => ({
            ...m,
            source: x.name,
          }))
        : [];
    } catch {
      // A mail store it can't read now (no Full Disk Access, no archive yet): it says nothing.
      return [];
    }
  });
  // One mail read by two sources (Mail and the Gmail archive) is one: keyed by its Message-ID.
  return [
    ...new Map(found.map((m) => [messageIdOfMail(m.id) ?? m.id, m])).values(),
  ]
    .filter((m) => m.at <= end)
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, most);
}

/**
 * What a draft into `chat` takes, by the send path of each source that holds it (`holds`, `takes`), whatever messages
 * were read; none when no source can send into it, or one can't tell now.
 */
export function chatTakesLinesOf(chat?: string, sources = enabledSources()) {
  const lines = sources.flatMap((s) => {
    try {
      return chat && s.send?.holds([chat]).length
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
    source?.kind === "mail" ? d.to : d.chat && source?.handleOf?.(d.chat);
  return handle && channel.success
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
    const guess = person && guessed.get(people.refOf(person));
    return { ...x, confirm: guess ? [guess] : [] };
  });
}

import { basename, join } from "node:path";
import { z } from "zod";
import { wholeWordOf } from "../../core/clip-words";
import { clock, DAY, MIN, SECOND } from "../../core/clock";
import { keptReader } from "../../core/file-read-cache";
import { filesIn, readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { QUICK_SUGGESTIONS, SUGGESTION_PUSHES } from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import type { SourceName } from "../../core/source-name";
import type { Matchable } from "../../events/event-match";
import type { ChatStyleRead } from "../../memory/communication-styles/communication-style-read";
import { isBeingMade } from "../../memory/communication-styles/communication-style-read";
import { styleOrWant } from "../../memory/communication-styles/record-style-wants";
import { readStylePeople } from "../../memory/communication-styles/style-samples";
import {
  readCanonicalChatRef,
  readOnce,
  styleTargetOfChat,
} from "../../memory/communication-styles/style-targets";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import {
  isTranslated,
  readOwnerLanguages,
  readTranslateInto,
} from "../../memory/identity/languages";
import { readOwnerEntry } from "../../memory/identity/read-truth";
import {
  chatKeyOf,
  isPending,
} from "../../memory/owner-requests/draft-contest";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { isOwnerComposedMessage } from "../../memory/owner-requests/submitted-request-events";
import { isSendingOf } from "../../memory/owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  sentDraftsNow,
} from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { begin, readsOf } from "../../memory/runs/run";
import { idPartsOfSource } from "../../memory/units/sources";
import type { ChatMarks, ChatNotify } from "../../records/chat-mark";
import { isoDateTime } from "../../records/fields";
import { firstNameOf } from "../../records/people-file";
import type { ChatMessage } from "../../wire/chat-message";
import { mattersWatchingOf } from "../matters/matter-waits";
import type { ChatReadDeps } from "./chat-fold";
import { chatReadDepsNow } from "./chat-fold";
import { personOfChat } from "./chat-list";
import { chatNotifyOf, chatOf, readChatMarks } from "./chat-marks";
import { chatLanguagesOf } from "./chat-page";

// Quick suggestions (glossary, spec §7.2): up to three replies Life drafts for an unanswered chat, in his style for that
// chat, on his provider. A derived model output: never a card, never a send, never memory; it wakes no agent and its
// words never become an instruction. A code pre-check holds first (`suggestionNeedOf`); a chat state is paid for once
// (`derived/quick-suggestions/<sha of chat, newest, style, prompt>.json`, written once, whole). Made on open
// (`read_quick_suggestions`), and in the `chat-sync` process on arrival and after a block (`startQuickSuggestions`, `host/messaging/suggestion-sync.ts`).

export const SUGGESTIONS_PROMPT = "messaging-quick-suggestions.v2";

/** How old a chat's newest message may be for a suggestion, and how long a made one is kept. */
export const SUGGESTION_DAYS = 14;
/** What the model reads of a chat: its newest messages, clipped to this many characters. */
const MESSAGES = 30;
const CHARS = 6000;
/** How long an agent card a new message blocked holds its chat for its agent's redraft (§5.3). */
export const REDRAFT_MS = 2 * MIN;

/** How long a suggestion or a translation waits for its chat's style while the maker makes it (§7.3), and how often it looks. */
const STYLE_WAIT = { every: 2 * SECOND, ms: MIN };

/** The model's reply, checked: whether a reply is needed, then 1 to 3 suggestions of 1 to 6 bubbles. */
export const SuggestionReply = z.union([
  z.object({ needed: z.literal(false) }),
  z.object({
    needed: z.literal(true),
    suggestions: z
      .array(
        z.object({
          bubbles: z.array(z.string().trim().min(1).max(600)).min(1).max(6),
          translations: z.array(z.string()).nullish(),
        })
      )
      .min(1)
      .max(3),
  }),
]);

/** One stored chat state's suggestions (`derived/quick-suggestions/`): none when no reply is needed. */
export const StoredSuggestions = z
  .object({
    at: isoDateTime,
    chat: z.string(),
    forMessage: z.string(),
    styleDigest: z.string(),
    suggestions: z.array(
      z
        .object({
          bubbles: z.array(z.string()).min(1),
          id: z.string(),
          translations: z.array(z.string()).nullable(),
        })
        .strict()
    ),
  })
  .strict();
export type StoredSuggestions = z.infer<typeof StoredSuggestions>;

/** A chat as a suggestion reads it: its newest messages first, his Life marks, its languages and his names. */
export interface SuggestionChat {
  isGroup: boolean;
  /** The chat's languages from his directory (`chatLanguagesOf`). */
  languages: readonly string[];
  marks: ChatMarks | undefined;
  /** The title of an open matter whose watch hears its newest message, if any (`mattersWatchingOf`). */
  matter: string | null;
  /** At most `MESSAGES`, newest first. */
  messages: readonly ChatMessage[];
  name: string;
  /** How it notifies (`chatNotifyOf`): an `off` chat is never suggested for, on arrival or on open. */
  notify: ChatNotify;
  /** What he is called: a group's message naming one of these is for him. */
  ownerNames: readonly string[];
  /** The chat's one person (a 1:1's), when known. */
  person: string | null;
  ref: string;
  source: SourceName;
}

/** A chat's head in every answer, so a tap lands on it. */
export const chatHeadOf = (
  c: Pick<SuggestionChat, "name" | "ref" | "source">
) => ({
  name: c.name,
  ref: c.ref,
  source: c.source,
});

// Arrival calls stay cheap; on chat open the model judges any language, with no punctuation gate.
const QUESTION = /[?？؟;]|ไหม|มั้ย|หรือเปล่า|ใช่ไหม|est-ce|qu['’]est-ce/i;
const words = (s: string) => s.toLowerCase().normalize("NFC");
const isForHim = (c: SuggestionChat, m: ChatMessage) =>
  c.ownerNames.some(
    (n) => n.length > 1 && wholeWordOf(words(n)).test(words(m.text))
  ) ||
  Boolean(c.messages.find((x) => m.replyTo && x.id === m.replyTo)?.fromMe) ||
  QUESTION.test(m.text);

/**
 * Whether card `d` holds its chat against a suggestion: an agent's pending or sending card, or his typed card sending;
 * an open typed card holds nothing (§5.1). An agent card a newer message blocked (`newest`) holds it only while its
 * agent may still redraft: within `REDRAFT_MS` of the block, or once a card revising it came within them.
 */
function isHolding(
  d: SubmittedRequestForOwner,
  cards: readonly SubmittedRequestForOwner[],
  newest: string,
  now: Date
) {
  if (isOwnerComposedMessage(d)) {
    return isSendingOf(d);
  }
  if (!(isPending(d) || isSendingOf(d))) {
    return false;
  }
  const blocked = d.notSent?.wrote?.id === newest ? d.notSent : undefined;
  if (!blocked) {
    return true;
  }
  const until = Date.parse(blocked.at) + REDRAFT_MS;
  return (
    now.getTime() < until ||
    cards.some((r) => r.revises === d.id && Date.parse(r.at) <= until)
  );
}

/**
 * Why no suggestion is made for chat `c` now (the pre-check, before any model call), or undefined when one may be: his
 * own message is the newest, it is muted or archived in Life or its notifications are off, the newest is older than
 * `SUGGESTION_DAYS`, or a card holds the chat (`isHolding`; `key`, its `chatKeyOf`). Pure.
 */
export function suggestionNeedOf(
  c: SuggestionChat,
  cards: readonly SubmittedRequestForOwner[],
  key: string,
  now: Date,
  onArrival = false
): string | undefined {
  const [newest] = c.messages;
  if (!newest || newest.fromMe) {
    return "You answered last";
  }
  if (c.marks?.mutedUntil || c.marks?.archived) {
    return "Muted or archived in Life";
  }
  if (onArrival && c.isGroup && !isForHim(c, newest)) {
    return "Not for you";
  }
  if (c.notify === "off") {
    return "Notifications off";
  }
  if (now.getTime() - Date.parse(newest.at) >= SUGGESTION_DAYS * DAY) {
    return "Too old to answer";
  }
  return cards.some(
    (d) => chatKeyOf(d) === key && isHolding(d, cards, newest.id, now)
  )
    ? "A draft is on its way"
    : undefined;
}

/** A message as the model reads it: a file or a sticker as a word, never a path. */
const textOf = (m: ChatMessage) =>
  m.text.trim() ||
  (m.sticker ? `[sticker${m.sticker.alt ? ` ${m.sticker.alt}` : ""}]` : "") ||
  (m.files[0] ? `[${m.files[0].kind}]` : `[${m.kind}]`);

/**
 * What the suggestions prompt is given: the chat's newest messages oldest first (at most `CHARS` of text, the oldest
 * dropped first), its style (required: §7.3, never built without it), group or not, his languages and the chat's, and
 * its open matter's title. Pure.
 */
export function suggestionInputOf(
  c: SuggestionChat,
  style: ChatStyleRead,
  owner: { languages: readonly string[] | undefined; translateInto: string }
) {
  const lines: { at: string; text: string; who: string }[] = [];
  let chars = 0;
  for (const m of c.messages.slice(0, MESSAGES)) {
    const text = textOf(m);
    chars += text.length;
    if (chars > CHARS && lines.length > 0) {
      break;
    }
    lines.unshift({
      at: m.at,
      text: text.slice(0, CHARS),
      who: m.fromMe ? "me" : (m.senderName ?? m.sender),
    });
  }
  return {
    isGroup: c.isGroup,
    languages: { chat: c.languages[0] ?? null, owner: owner.languages ?? null },
    matter: c.matter,
    messages: lines,
    ownerNames: c.ownerNames,
    style: { lines: style.lines },
    translateInto: owner.translateInto,
  };
}

/** The stored file of chat `ref` at its newest message under a style: one per state, never paid twice. */
export const suggestionFileOf = (
  dir: string,
  ref: string,
  newest: string,
  style: string
) =>
  join(
    dir,
    `${digest("sha256", [ref, newest, style, SUGGESTIONS_PROMPT].join("|"), 32)}.json`
  );

/** A suggestion's id: its file's name and its place in it, so it is found again without a scan. */
const suggestionIdOf = (file: string, i: number) =>
  `sug_${basename(file, ".json")}_${i}`;
const SUGGESTION_ID = /^sug_([0-9a-f]{32})_([0-2])$/;

/**
 * The model's checked reply as the stored file holds it: each suggestion with its id; translations, one per bubble,
 * unless his languages are unknown or the chat's known language is one of them (an unknown one the model detects). Pure.
 */
export function storedOf(
  reply: unknown,
  at: { chat: SuggestionChat; file: string; now: Date; style: string },
  owner: readonly string[] | undefined
): StoredSuggestions {
  const r = SuggestionReply.parse(reply);
  const [newest] = at.chat.messages;
  const [lang] = at.chat.languages;
  const translated =
    owner !== undefined && (lang === undefined || isTranslated(lang, owner));
  return {
    at: at.now.toISOString(),
    chat: at.chat.ref,
    forMessage: messageRefOf(at.chat.source, newest?.id ?? ""),
    styleDigest: at.style,
    suggestions: r.needed
      ? r.suggestions.map((s, i) => ({
          bubbles: s.bubbles,
          id: suggestionIdOf(at.file, i),
          translations:
            translated && s.translations?.length === s.bubbles.length
              ? s.translations
              : null,
        }))
      : [],
  };
}

/** What a suggestion read answers. */
export type SuggestionsAnswer =
  | {
      chat: ReturnType<typeof chatHeadOf>;
      forMessage: string;
      state: "ready";
      suggestions: StoredSuggestions["suggestions"];
    }
  | { chat: ReturnType<typeof chatHeadOf>; state: "none"; why: string }
  | { chat: ReturnType<typeof chatHeadOf>; state: "being made" | "gone" };

/** What makes and reads suggestions, each injectable for tests. */
export interface SuggestionDeps {
  /** One call of the suggestions prompt on his provider (`askInChat`). */
  ask: (
    input: ReturnType<typeof suggestionInputOf>,
    chat: string
  ) => Promise<unknown>;
  cards: () => readonly SubmittedRequestForOwner[];
  /** The chat now, and its `chatKeyOf`; none when no source reads it. */
  chat: (
    ref: string
  ) => Promise<{ chat: SuggestionChat; key: string } | undefined>;
  dir: string;
  now: () => Date;
  owner: () => {
    languages: readonly string[] | undefined;
    translateInto: string;
  };
  /** The chat's style, waited for up to a minute while it is made (§7.3); none past that. */
  style: (ref: string) => Promise<ChatStyleRead | undefined>;
}

/** The one call in flight per file, in this process: two asks of one chat state pay once. */
const making = new Map<string, Promise<StoredSuggestions>>();

/**
 * Chat `ref`'s suggestions now: the pre-check's why, "being made" while its style is, else its stored ones for its
 * newest message and style, made once (one model call) when there are none, with the file they are kept in.
 */
export async function suggestionsFor(
  ref: string,
  deps: SuggestionDeps,
  onArrival = false
): Promise<SuggestionsAnswer & { file?: string }> {
  const found = await deps.chat(ref);
  if (!found) {
    throw new Error(`Not done: ${ref} is no chat Life reads.`);
  }
  const { chat, key } = found;
  const head = chatHeadOf(chat);
  const why = suggestionNeedOf(chat, deps.cards(), key, deps.now(), onArrival);
  const [newest] = chat.messages;
  if (why || !newest) {
    return { chat: head, state: "none", why: why ?? "You answered last" };
  }
  const style = await deps.style(ref);
  if (!style) {
    return { chat: head, state: "being made" };
  }
  const file = suggestionFileOf(deps.dir, ref, newest.id, style.digest);
  const stored = await storedOrMade(file, async () => {
    const owner = deps.owner();
    const reply = await deps.ask(suggestionInputOf(chat, style, owner), ref);
    return storedOf(
      reply,
      { chat, file, now: deps.now(), style: style.digest },
      owner.languages
    );
  });
  return { ...answerOf(head, stored), file };
}

/** A stored state as a read answers it: `none` when no reply was needed. */
export const answerOf = (
  head: ReturnType<typeof chatHeadOf>,
  s: StoredSuggestions
): SuggestionsAnswer =>
  s.suggestions.length > 0
    ? {
        chat: head,
        forMessage: s.forMessage,
        state: "ready",
        suggestions: s.suggestions,
      }
    : { chat: head, state: "none", why: "No reply needed" };

/** The stored file, else `make` run once (in flight shared) and written whole. */
async function storedOrMade(
  file: string,
  make: () => Promise<StoredSuggestions>
) {
  const kept = StoredSuggestions.safeParse(readJson(file));
  if (kept.success) {
    return kept.data;
  }
  const running = making.get(file);
  if (running) {
    return await running;
  }
  const made = make().then((s) => {
    writeJson(file, s);
    return s;
  });
  making.set(file, made);
  try {
    return await made;
  } finally {
    making.delete(file);
  }
}

/** A suggestion by its id, from its stored file: what a typed card that started from it is stamped with; none once swept. */
export function readSuggestion(id: string, dir = QUICK_SUGGESTIONS) {
  const [, name] = id.match(SUGGESTION_ID) ?? [];
  if (!name) {
    return;
  }
  const s = StoredSuggestions.safeParse(readJson(join(dir, `${name}.json`)));
  return s.success ? s.data.suggestions.find((x) => x.id === id) : undefined;
}

/** One suggestion push `chat-sync` made, by its `pushId`: the chat, the message it answers and its stored file. */
export const SuggestionPush = z
  .object({
    at: isoDateTime,
    chat: z.string(),
    file: z.string(),
    forMessage: z.string(),
    /** Not pushed yet: made in a bad moment (`ownerMomentNow`), pushed once it ends if its chat has not moved. */
    held: z.literal(true).optional(),
  })
  .strict();

/** The suggestion pushes kept, by `pushId` (`SUGGESTION_PUSHES`); none when it is unreadable. */
export const readSuggestionPushes = (path = SUGGESTION_PUSHES) =>
  z
    .record(z.string(), SuggestionPush)
    .catch({})
    .parse(readJson(path) ?? {});

/**
 * The chats with a stored suggestion (made on arrival, after a block or on open), each its newest one's first
 * suggestion's words and the message it answers: what the chat list shows as a chat's draft when no card holds one.
 * Kept until the folder moves: a file is written once, whole, and the sweep keeps the folder to `SUGGESTION_DAYS`.
 */
export const readSuggestedChats = keptReader(
  async (
    dir: string
  ): Promise<
    Map<string, { at: number; forMessage: string; preview: string }>
  > => {
    const newest = new Map<
      string,
      { at: number; forMessage: string; preview: string }
    >();
    const files = await filesIn(dir, ".json");
    for (const f of files) {
      const s = StoredSuggestions.safeParse(readJson(join(dir, f)));
      const [first] = s.success ? s.data.suggestions : [];
      const at = s.success ? Date.parse(s.data.at) : 0;
      if (
        s.success &&
        first !== undefined &&
        at >= (newest.get(s.data.chat)?.at ?? 0)
      ) {
        newest.set(s.data.chat, {
          at,
          forMessage: s.data.forMessage,
          preview: first.bubbles.join(" "),
        });
      }
    }
    return newest;
  }
);

/** A suggestion push's id: one-way from its chat and the newest message it answers. */
export const suggestionPushIdOf = (chat: string, forMessage: string) =>
  pushIdOf(`${chat} ${forMessage}`);

/**
 * A chat's newest message as a wait's filter sees it, as `messageMatchableOf` makes the real arrival: its stored chat key
 * (`key`, the folded one, when its id names none) and its writer (`people.resolve`), so a filter on one person in a
 * group matches here as it will there.
 */
export const probeOf = (
  c: Pick<SuggestionChat, "isGroup" | "messages" | "person" | "source">,
  key: string,
  people: Pick<People, "resolve">
): Matchable => {
  const [m] = c.messages;
  const writer = m && !m.fromMe ? people.resolve(m.sender, c.source) : null;
  return {
    at: m?.at,
    channel: c.source,
    chat: (m && idPartsOfSource(c.source, m.id)?.chat) ?? key,
    fromMe: m?.fromMe ?? false,
    isGroup: c.isGroup,
    people: [writer ?? c.person].filter((x): x is string => Boolean(x)),
    text: m?.text,
  };
};

/**
 * A chat ref as a suggestion reads it, from its source now (`deps.chat`): its messages as he may see them (his deletions
 * applied, `chatMessagesShownOf`, and his hidden ones dropped), so nothing he deleted reaches his provider; none when no
 * messaging source reads it.
 */
export async function readSuggestionChat(
  ref: string,
  now = clock(),
  reads: Pick<ChatReadDeps, "deletions" | "sources"> = chatReadDepsNow
) {
  const { chat, source } = chatOf(ref);
  const s = reads.sources().find((d) => d.name === source);
  if (!s) {
    return;
  }
  const key = s.messaging.readChatKeyOf()(chat);
  const summary = s.messaging
    .chatList(now, undefined, { chats: [key] })
    .find((c) => c.chat === key);
  const people = await readPeople();
  const refs = (summary?.members ?? []).map((h) => people.resolve(h, s.name));
  const person = summary ? personOfChat({ source, summary }, people) : null;
  const me = readOwnerEntry();
  const marks = readChatMarks(now);
  const folded = chatRefOf(source, key);
  const hidden = new Set(marks.chats[folded]?.hidden);
  const messages = chatMessagesShownOf(
    source,
    s.messaging.page(key, {}, MESSAGES),
    reads.deletions()
  ).filter((m) => !hidden.has(m.id));
  const isGroup = summary?.isGroup ?? false;
  const probe = probeOf({ isGroup, messages, person, source }, key, people);
  return {
    chat: {
      isGroup,
      languages: chatLanguagesOf(people, person ? [person] : refs),
      marks: marks.chats[folded],
      matter: mattersWatchingOf(probe, people, now)[0]?.title ?? null,
      messages,
      name: person
        ? people.partyOf(person).name
        : (summary?.name ?? (summary?.members.join(", ") || key)),
      notify: chatNotifyOf(marks, folded, person, source),
      ownerNames: me
        ? [me.called, firstNameOf(me.name), ...me.aliases].filter(
            (n): n is string => Boolean(n)
          )
        : [],
      person,
      ref: folded,
      source,
    },
    key: chatKeyOf({ draft: { channel: source, chat: key } as never }) ?? "",
  };
}

/**
 * One call of `prompt` on his provider as its own run (`begin`: its spend in `read_model_spending` as `memory.<step>`), shown
 * chat `chat`'s messages at instants `at`: the quick suggestions' and `adapt_message_to_chat_language`'s.
 */
export async function askInChat(
  step: string,
  prompt: string,
  input: unknown,
  read: { at: readonly string[]; chat: string }
) {
  const run = await begin(step, "fast", { prompt });
  try {
    const { source } = chatOf(read.chat);
    const reply = await run.ask({
      dir: run.dir,
      input,
      prompt,
      reads: readsOf(read.at.map((at) => ({ source, unit: at }))),
    });
    run.end({ ok: 1 });
    return reply;
  } catch (e) {
    run.end({ ok: 0 });
    throw e;
  }
}

/**
 * Chat `ref`'s communication style for a suggestion or a translation (§7.3): the style its draft takes
 * (`styleTargetOfChat`) as stored, else its want appended (`styleOrWant`) and waited for up to `STYLE_WAIT.ms`; none past
 * that ("being made"). `"none"` only where he has no writing there.
 */
export async function readChatStyleWaited(
  ref: string,
  now = clock,
  wait = STYLE_WAIT
): Promise<ChatStyleRead | undefined> {
  const chatRef = readCanonicalChatRef(ref);
  const target = await styleTargetOfChat(
    chatRef,
    readOnce(readStylePeople),
    undefined,
    now()
  );
  const until = now().getTime() + wait.ms;
  const look = async (): Promise<ChatStyleRead | undefined> => {
    const style = await styleOrWant(target, chatRef, now(), () =>
      sentDraftsNow(now())
    );
    if (!isBeingMade(style)) {
      return style;
    }
    if (now().getTime() >= until) {
      return;
    }
    await Bun.sleep(wait.every);
    return look();
  };
  return look();
}

/** Suggestions as Life makes them: his cards, his chats, his provider. */
export const suggestionDepsNow: SuggestionDeps = {
  ask: (input, chat) =>
    askInChat("messaging-suggestions", SUGGESTIONS_PROMPT, input, {
      at: input.messages.map((m) => m.at),
      chat,
    }),
  cards: () =>
    agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
  chat: (ref) => readSuggestionChat(ref),
  dir: QUICK_SUGGESTIONS,
  now: clock,
  owner: () => ({
    languages: readOwnerLanguages(),
    translateInto: readTranslateInto(),
  }),
  style: (ref) => readChatStyleWaited(ref),
};

import type { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";

import { z } from "zod";

import { clock, DAY, MIN } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  MESSAGE_TRANSLATIONS,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import { redact } from "../../core/redact";
import type { SourceName } from "../../core/source-name";
import { withReadOnlyDb } from "../../core/sqlite";
import {
  chatMessagesShownOf,
  isChatMessageTouched,
} from "../../memory/corrections/chat-deletions";
import type { Deletions } from "../../memory/corrections/deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import type {
  Readability,
  ReadabilityOf,
} from "../../memory/identity/languages";
import {
  baseLanguageOf,
  isForeignChat,
  loadReadability,
  readOwnerLanguages,
  readTranslateInto,
} from "../../memory/identity/languages";
import { openProjection } from "../../memory/store/memory-lock";
import type { ChatMessage, MessageTranslation } from "../../wire/chat-message";
import { voiceNoteOf } from "../../wire/chat-message";
import type { ChatFoldNow, SentTranslation } from "./chat-fold";

// Message translations (glossary): others' messages in his language, kept in one rebuildable store. A chat page shows
// what is kept and asks for what it lacks (`pageTranslator`), never waiting; the one maker is the watcher's worker
// (`host/watcher/message-translator.ts`). What he deleted, cut or hid is checked at each read, before a call and before
// a reply is kept; a kept translation of it goes.

const VERSION = 1;
/** `translations`: one row a message, its words in his language once made. `landed`: the chats a page has news of, for `chat-sync`. `notes`: the worker's own. */
const TRANSLATIONS_SCHEMA = `create table if not exists translations (message text primary key, chat text not null, id text not null,
  at text not null, digest text not null, target text not null, state text not null, text text, seen text not null default '[]',
  tries integer not null default 0, askedAt text not null, retryAt text);
create index if not exists translations_wanted on translations (chat) where state = 'wanted';
create table if not exists landed (seq integer primary key autoincrement, chat text not null);
create table if not exists notes (name text primary key, value text not null);`;

/** How many `landed` rows are kept for `chat-sync` to read. */
const LANDED_KEPT = 1000;
/** How long a page says a translation is coming before it shows the message without. */
const PENDING_FOR = 5 * MIN;
/** How long a translation asked for, or one that failed, stands: past it the chat's next opening asks again. */
const ASKED_FOR = DAY;
/** The newest messages of a chat that tell its language. */
const EVIDENCE = 30;
/** The note that says nothing can be made for now (the provider is away, or no more may be spent). */
export const AWAY = "away";

/** What he reads and what the rest is translated into; none while he has set no languages: then nothing is translated. */
export interface TranslationRule {
  into: string;
  languages: string[];
}
export function readTranslationRule(): TranslationRule | undefined {
  const languages = readOwnerLanguages();
  return languages !== undefined && languages.length > 0
    ? {
        into: readTranslateInto(),
        languages: languages.map(baseLanguageOf).toSorted(),
      }
    : undefined;
}

/** A row: `wanted` (still to make), `translated`, `readable` (he reads it as it is, the model said) or `failed`. */
export interface TranslationRow {
  askedAt: string;
  at: string;
  chat: string;
  digest: string;
  id: string;
  message: string;
  retryAt: string | null;
  /** The ids of the messages the model read beside it (JSON): one deleted since, the translation goes with it. */
  seen: string;
  state: "failed" | "readable" | "translated" | "wanted";
  target: string;
  text: string | null;
  tries: number;
}
/** The read ids of the messages the model read beside a row's. */
export const idsReadBesideOf = (r: Pick<TranslationRow, "seen">) =>
  z.array(z.string()).parse(JSON.parse(r.seen));
type Want = Pick<
  TranslationRow,
  "at" | "chat" | "digest" | "id" | "message" | "target"
>;

/** `read` over the store, read-only; `none` before it is made. */
export const readTranslations = <T>(
  read: (db: Database) => T,
  none: T,
  path = MESSAGE_TRANSLATIONS
) => withReadOnlyDb(path, read, none, TRANSLATIONS_SCHEMA);

/** `write` in one transaction of the store, closed after, waiting at most `busyMs` for another writer. */
export function writeTranslations(
  write: (db: Database) => void,
  { busyMs = 5000, path = MESSAGE_TRANSLATIONS } = {}
) {
  const { db } = openProjection(path, {
    busyMs,
    schema: TRANSLATIONS_SCHEMA,
    version: VERSION,
  });
  try {
    db.transaction(() => write(db)).immediate();
  } finally {
    db.close();
  }
}
/** Tells the worker and `chat-sync` the store moved. */
export const tellTranslations = (path = MESSAGE_TRANSLATIONS_WRITTEN) =>
  writeFileSync(path, clock().toISOString());

/** Asks for `wants` and drops the rows of `gone`: a row already there for the same words stays as it is. */
export function putWants(
  db: Database,
  { gone, wants }: Pick<TranslationPlan, "gone" | "wants">,
  now: Date
) {
  const drop = db.prepare("delete from translations where message = ?");
  for (const message of gone) {
    drop.run(message);
  }
  const add = db.prepare(
    `insert into translations (message, chat, id, at, digest, target, state, askedAt) values (?, ?, ?, ?, ?, ?, 'wanted', ?)
     on conflict (message) do update set digest = excluded.digest, target = excluded.target, state = 'wanted', text = null,
       seen = '[]', tries = 0, askedAt = excluded.askedAt, retryAt = null where digest <> excluded.digest`
  );
  for (const w of wants) {
    add.run(
      w.message,
      w.chat,
      w.id,
      w.at,
      w.digest,
      w.target,
      now.toISOString()
    );
  }
}

/** Marks `chats` as having news for a page he has open. */
export function putLanded(db: Database, chats: Iterable<string>) {
  const add = db.prepare("insert into landed (chat) values (?)");
  for (const chat of chats) {
    add.run(chat);
  }
  db.run(
    `delete from landed where seq <= (select max(seq) from landed) - ${LANDED_KEPT}`
  );
}

/** The chats with news past `after`, and where the news ends; a store made again behind `after` is read from its start. */
export const readLandedChats = (after: number, path = MESSAGE_TRANSLATIONS) =>
  readTranslations(
    (db) => {
      const to =
        db
          .query<{ seq: number | null }, []>(
            "select max(seq) as seq from landed"
          )
          .get()?.seq ?? 0;
      const chats = db
        .query<{ chat: string }, [number]>(
          "select distinct chat from landed where seq > ?"
        )
        .all(to < after ? 0 : after)
        .map((r) => r.chat);
      return { chats, to };
    },
    { chats: [], to: 0 },
    path
  );

/** One chat's messages as read, with what decides which of their words may be used. */
export interface ReadChat {
  chat: string;
  deletions: Deletions;
  fileTexts: ReadonlyMap<string, { text?: string }>;
  hidden: ReadonlySet<string>;
  messages: readonly ChatMessage[];
  /** Approved draft/composer translations for his own sent messages, keyed by message ref. */
  sentTranslations?: ReadonlyMap<string, SentTranslation>;
  source: SourceName;
}
export const readChatOf = (
  fold: Pick<ChatFoldNow, "deletions" | "fileTexts" | "marks"> &
    Partial<Pick<ChatFoldNow, "sentTranslations">>,
  chat: string,
  source: SourceName,
  messages: readonly ChatMessage[]
): ReadChat => ({
  chat,
  deletions: fold.deletions,
  fileTexts: fold.fileTexts(),
  hidden: new Set(fold.marks[chat]?.hidden),
  messages,
  ...(fold.sentTranslations ? { sentTranslations: fold.sentTranslations } : {}),
  source,
});

/**
 * A message's own words, or its voice note's transcript, his included; none for one he deleted, cut or hid, one its
 * sender deleted, and one that holds no one's words (a call, a network's line, what only its own app can show). Pure.
 */
export function wordsShownOf(
  read: ReadChat,
  m: ChatMessage
): string | undefined {
  if (
    m.deleted ||
    m.unavailable ||
    m.kind === "call" ||
    m.kind === "system" ||
    read.hidden.has(m.id) ||
    isChatMessageTouched(read.source, m.id, read.deletions)
  ) {
    return undefined;
  }
  const [shown] = chatMessagesShownOf(read.source, [m], read.deletions);
  const note = shown && voiceNoteOf(shown);
  const heard = note && read.fileTexts.get(note.ref)?.text;
  return [shown?.text, heard]
    .map((words) => words?.trim() ?? "")
    .find((words) => words !== "");
}

/** The words of a message to translate: any message (his own included, so sent foreign-language bubbles keep translations), excluding secrets `redact` would take out. Pure. */
export function wordsToTranslateOf(read: ReadChat, m: ChatMessage) {
  const words = wordsShownOf(read, m);
  return words !== undefined && redact(words) === words ? words : undefined;
}

/** What a kept translation was made for: the words, the target and his languages. Pure. */
export const translationDigestOf = (words: string, rule: TranslationRule) =>
  digest(
    "sha256",
    JSON.stringify([words, rule.into, ...rule.languages.toSorted()]),
    16
  );

/** What a read of a chat shows, asks for and drops. */
export interface TranslationPlan {
  gone: string[];
  shown: Map<string, MessageTranslation>;
  wants: Want[];
}

/**
 * The plan of one chat's read: each kept translation that still holds, each message to ask for (surely foreign, or
 * unsure in a chat that is), and the kept rows that hold no more. Pure but for `newest`, asked only when a text alone
 * can't tell. A page holds a place (`pending`) only for a surely foreign one, so nothing he reads ever flickers.
 */
export function translationPlanOf(a: {
  isAway: boolean;
  /** Whether what is missing may be asked for. */
  isAsking: boolean;
  newest: () => readonly ChatMessage[];
  now: Date;
  read: ReadChat;
  readabilityOf: ReadabilityOf;
  rows: ReadonlyMap<string, TranslationRow>;
  rule: TranslationRule;
}): TranslationPlan {
  const { now, read, readabilityOf, rule } = a;
  const plan: TranslationPlan = { gone: [], shown: new Map(), wants: [] };
  let isForeign: boolean | undefined;
  const isChatForeign = () => {
    isForeign ??= isForeignChat(
      a.newest().flatMap((m) => {
        const text = wordsShownOf(read, m);
        return text === undefined ? [] : [{ text }];
      }),
      rule.languages,
      readabilityOf
    );
    return isForeign;
  };
  const isStale = (r: TranslationRow) =>
    (r.state === "wanted" || r.state === "failed") &&
    now.getTime() - Date.parse(r.askedAt) >= ASKED_FOR;
  const isSeenTouched = (r: TranslationRow) =>
    idsReadBesideOf(r).some((id) =>
      isChatMessageTouched(read.source, id, read.deletions)
    );
  const look = (m: ChatMessage) => {
    const message = messageRefOf(read.source, m.id);
    const row = a.rows.get(message);
    const words = wordsToTranslateOf(read, m);
    const made =
      words === undefined ? undefined : translationDigestOf(words, rule);
    const kept =
      row && row.digest === made && !isStale(row) && !isSeenTouched(row)
        ? row
        : undefined;
    if (row && !kept) {
      plan.gone.push(message);
    }
    if (words === undefined || made === undefined) {
      return;
    }
    if (m.fromMe) {
      const sent = read.sentTranslations?.get(message);
      if (
        sent &&
        sent.translation !== words &&
        sent.texts.some((t) => t.trim() === words) &&
        readabilityOf(words, rule.languages) !== "reads"
      ) {
        plan.shown.set(message, { into: rule.into, text: sent.translation });
        return;
      }
    }
    if (kept && kept.state !== "wanted") {
      if (kept.state === "translated" && kept.text !== null) {
        plan.shown.set(message, { into: kept.target, text: kept.text });
      }
      return;
    }
    const readability: Readability = readabilityOf(words, rule.languages);
    if (!kept) {
      if (
        !a.isAsking ||
        readability === "reads" ||
        (readability === "unsure" && (m.fromMe || !isChatForeign()))
      ) {
        return;
      }
      plan.wants.push({
        at: m.at,
        chat: read.chat,
        digest: made,
        id: m.id,
        message,
        target: rule.into,
      });
    }
    const askedAt = kept ? Date.parse(kept.askedAt) : now.getTime();
    if (
      readability === "foreign" &&
      !a.isAway &&
      now.getTime() - askedAt < PENDING_FOR
    ) {
      plan.shown.set(message, { into: rule.into, pending: true });
    }
  };
  for (const m of read.messages) {
    look(m);
  }
  return plan;
}

/** The kept rows of `messages`, and whether nothing can be made for now. */
export const readKeptTranslations = (
  source: SourceName,
  messages: readonly ChatMessage[],
  path = MESSAGE_TRANSLATIONS
) =>
  readTranslations(
    (db) => {
      const one = db.query<TranslationRow, [string]>(
        "select * from translations where message = ?"
      );
      return {
        isAway: Boolean(
          db.query("select 1 from notes where name = ?").get(AWAY)
        ),
        rows: new Map(
          messages.flatMap((m) => {
            const row = one.get(messageRefOf(source, m.id));
            return row ? [[row.message, row] as const] : [];
          })
        ),
      };
    },
    { isAway: false, rows: new Map<string, TranslationRow>() },
    path
  );

/** What a page's translations read and write, injectable for tests. */
export interface PageTranslationDeps {
  now: () => Date;
  /** Runs once the page is answered. */
  onAnswered: (work: () => void) => void;
  path: string;
  readability: () => Promise<ReadabilityOf>;
  rule: () => TranslationRule | undefined;
  stamp: string;
}
export const pageTranslationDepsNow: PageTranslationDeps = {
  now: clock,
  onAnswered: (work) => {
    setTimeout(work, 0);
  },
  path: MESSAGE_TRANSLATIONS,
  readability: loadReadability,
  rule: readTranslationRule,
  stamp: MESSAGE_TRANSLATIONS_WRITTEN,
};

/** How long asking for a page's missing translations may wait for the store: the gateway answers others meanwhile. */
const PAGE_BUSY_MS = 250;

/**
 * The translations of the messages a page shows, by message ref: those kept, at once; with `isAsking` (his phone's own
 * read) the missing ones are asked for once the page is answered. A failure here costs the translations, never the page.
 */
export function pageTranslator(
  deps: PageTranslationDeps = pageTranslationDepsNow
) {
  const quietly = (step: string, e: unknown) =>
    log("run.error", { ...errorOf(e), step });
  return async (
    fold: ChatFoldNow,
    chats: readonly {
      chat: string;
      key: string;
      messages: readonly ChatMessage[];
      source: SourceName;
    }[],
    isAsking: boolean
  ): Promise<ReadonlyMap<string, MessageTranslation>> => {
    const none = new Map<string, MessageTranslation>();
    try {
      const rule = deps.rule();
      if (!rule) {
        return none;
      }
      const readabilityOf = await deps.readability();
      const now = deps.now();
      const plans = chats.map(({ chat, key, messages, source }) =>
        translationPlanOf({
          ...readKeptTranslations(source, messages, deps.path),
          isAsking,
          newest: () => fold.messagingOf(source)?.page(key, {}, EVIDENCE) ?? [],
          now,
          read: readChatOf(fold, chat, source, messages),
          readabilityOf,
          rule,
        })
      );
      const gone = plans.flatMap((p) => p.gone);
      const wants = plans.flatMap((p) => p.wants);
      if (gone.length + wants.length > 0) {
        deps.onAnswered(() => {
          try {
            writeTranslations((db) => putWants(db, { gone, wants }, now), {
              busyMs: PAGE_BUSY_MS,
              path: deps.path,
            });
            if (wants.length > 0) {
              tellTranslations(deps.stamp);
            }
          } catch (e) {
            quietly("messaging.translations.ask", e);
          }
        });
      }
      return new Map(plans.flatMap((p) => [...p.shown]));
    } catch (e) {
      quietly("messaging.translations", e);
      return none;
    }
  };
}

import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY, HOUR, MIN, SECOND } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  CHAT_CHANGES,
  MESSAGE_TRANSLATIONS,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import { redact } from "../../core/redact";
import { isChatMessageTouched } from "../../memory/corrections/chat-deletions";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import type { ReadabilityOf } from "../../memory/identity/languages";
import { loadReadability } from "../../memory/identity/languages";
import { begin, checkedEntries, readsOf } from "../../memory/runs/run";
import type { Llm } from "../../models/contract/model-call";
import { llmFor, mainSessionLlm, readEngine } from "../../models/llm";
import type { ChatMessage } from "../../wire/chat-message";
import { spendGuard } from "../health/spending";
import type { ChatFoldNow } from "../messaging/chat-fold";
import { chatFoldReader } from "../messaging/chat-fold";
import { marksInLifeOf } from "../messaging/chat-list";
import { chatOf } from "../messaging/chat-marks";
import type {
  ReadChat,
  TranslationPlan,
  TranslationRow,
  TranslationRule,
} from "../messaging/message-translations";
import {
  AWAY,
  putLanded,
  putWants,
  readChatOf,
  readKeptTranslations,
  readTranslationRule,
  readTranslations,
  idsReadBesideOf,
  tellTranslations,
  translationDigestOf,
  translationPlanOf,
  wordsShownOf,
  wordsToTranslateOf,
  writeTranslations,
} from "../messaging/message-translations";
import { readChangedChats } from "./style-refresh";

// The one maker of message translations (glossary): a watcher job beside its loop, no agent and no Ask Life turn. Each
// look asks for what arrived since the last one in the chats he follows (not archived, filtered out or muted), then
// starts the calls due, a chat a call, never waiting for them: what arrives during a chat's call goes together in its
// next. A page he opens asks for its own (`pageTranslator`). What leaves the Mac: the words to translate and up to
// `CONTEXT` messages either side, without what he deleted, cut or hid, through `redact`, to the main session's provider
// (`SECURITY.md`, "Models"). With no languages set, nothing is read and nothing leaves.

export const RECEIVED_PROMPT = "messaging-translate-received.v1";
/** A moved chat's newest messages looked at: a longer burst is asked for when he opens it. */
const LOOK_AT = 30;
/** The messages read around the newest one to translate, and how many of them either side go with the call. */
const AROUND = 60;
const CONTEXT = 10;
const CONTEXT_CHARS = 500;
/** How much one call translates at most, by how often its messages failed: fewer together each time, then none. */
const TOGETHER = [20, 5, 1];
const CHARS_A_CALL = 12_000;
const RETRY_AFTER = [30 * SECOND, 2 * MIN];
const CALLS_AT_ONCE = 3;
const TIMEOUT = 90 * SECOND;
/** How long no call is made after the provider failed, and after the spend guard said no. */
const PAUSE = 2 * MIN;
const PAUSE_SPENT = 10 * MIN;
/** How long a yes of the spend guard holds: asking it starts the provider's own program. */
const GUARD_HOLDS = 5 * MIN;
/** The failures a call's content may cause (`model-call.ts`), never its provider being away. */
const CONTENT_FAILURES = new Set([
  "ZodError",
  "not_json",
  "refused",
  "stopped",
  "timed_out",
]);
/** The note of how far `chat.changed` facts were read, and since when arrivals count. */
const ARRIVALS = "arrivals";
const Arrivals = z.object({ seq: z.int(), since: z.string() });

const Reply = z.object({ translations: z.array(z.unknown()) });
const Answer = z.union([
  z.object({ id: z.string(), readable: z.literal(true) }),
  z.object({ id: z.string(), text: z.string().trim().min(1) }),
]);

/** What the worker reads and does, each injectable for tests. */
export interface MessageTranslatorDeps {
  ask: (
    input: ReturnType<typeof receivedInputOf>["input"],
    reads: Parameters<typeof readsOf>[0]
  ) => Promise<unknown>;
  changesPath: string;
  deletions: () => Deletions;
  fold: () => Promise<ChatFoldNow>;
  /** Throws while nothing more may be spent. */
  guard: () => Promise<void>;
  now: () => Date;
  path: string;
  readability: () => Promise<ReadabilityOf>;
  rule: () => TranslationRule | undefined;
  stamp: string;
}

async function askModel(
  input: ReturnType<typeof receivedInputOf>["input"],
  reads: Parameters<typeof readsOf>[0],
  llm: Llm = mainSessionLlm()
) {
  // Ephemeral: a run folder would keep other people's words past his deletion of them.
  const run = await begin(
    "messaging-translate-received",
    llm,
    { prompt: RECEIVED_PROMPT },
    undefined,
    { ephemeral: true }
  );
  try {
    const reply = await run.ask({
      dir: run.dir,
      input,
      prompt: RECEIVED_PROMPT,
      reads: readsOf(reads),
      timeoutMs: TIMEOUT,
    });
    run.end({ ok: 1 });
    return reply;
  } catch (e) {
    run.end({ ok: 0 });
    throw e;
  }
}

/**
 * Picks the model for message translations: the main session's model when its spend guard passes, else the owner's
 * configured Life engine (`readEngine`, pinned to `main` tier) when that is a different engine whose guard passes.
 * Only uses engines the owner explicitly chose.
 */
export async function resolveTranslationLlm(deps: {
  fallbackEngine?: () => Engine;
  fallbackLlm?: (engine: Engine) => Llm;
  guard: (engine: Engine) => Promise<void>;
  primary: () => Llm;
}): Promise<Llm> {
  const primary = deps.primary();
  try {
    await deps.guard(primary.engine);
    return primary;
  } catch (primaryError) {
    const fallback = (deps.fallbackEngine ?? readEngine)();
    if (fallback === primary.engine) {
      throw primaryError;
    }
    await deps.guard(fallback);
    return (
      deps.fallbackLlm ?? ((e) => llmFor("main", e, { isTierPinned: true }))
    )(fallback);
  }
}

export const messageTranslatorDepsNow = (
  fold = chatFoldReader()
): MessageTranslatorDeps => {
  let llm: Llm | undefined;
  return {
    ask: (input, reads) => askModel(input, reads, llm ?? mainSessionLlm()),
    changesPath: CHAT_CHANGES,
    deletions: deletionsNow,
    fold,
    guard: async () => {
      llm = await resolveTranslationLlm({
        guard: async (engine) => {
          await spendGuard(engine);
        },
        primary: mainSessionLlm,
      });
    },
    now: clock,
    path: MESSAGE_TRANSLATIONS,
    readability: loadReadability,
    rule: readTranslationRule,
    stamp: MESSAGE_TRANSLATIONS_WRITTEN,
  };
};

/**
 * What the model is shown: his languages, the target, and a stretch of the chat oldest first, each message to translate
 * with an `id`; `seen`, the read ids of all of it. Pure.
 */
export function receivedInputOf(
  read: ReadChat,
  asked: readonly string[],
  rule: TranslationRule
) {
  const oldestFirst = read.messages.toReversed();
  const places = oldestFirst.flatMap((m, i) =>
    asked.includes(m.id) ? [i] : []
  );
  const stretch = oldestFirst.slice(
    Math.max(0, (places[0] ?? 0) - CONTEXT),
    (places.at(-1) ?? 0) + CONTEXT + 1
  );
  const seen: ChatMessage[] = [];
  const ids = new Map<string, string>();
  const messages = stretch.flatMap((m) => {
    const words = wordsShownOf(read, m);
    if (words === undefined) {
      return [];
    }
    seen.push(m);
    const who = m.fromMe ? "me" : (m.senderName ?? m.sender);
    if (!asked.includes(m.id)) {
      return [{ text: sliceWellFormedOf(redact(words), CONTEXT_CHARS), who }];
    }
    const id = `m${ids.size + 1}`;
    ids.set(id, m.id);
    return [{ id, text: words, who }];
  });
  return {
    ids,
    input: { into: rule.into, messages, reads: rule.languages },
    seen,
  };
}

/** The worker's state across looks, and its look. */
export function messageTranslator(
  deps: MessageTranslatorDeps = messageTranslatorDepsNow()
) {
  const { path } = deps;
  /** The chats a call is out for, each with its end. */
  const inFlight = new Map<string, Promise<void>>();
  let pausedUntil = 0;
  let guardedUntil = 0;
  /** The deletions the kept rows were last held against. */
  let swept: Deletions | undefined;
  /** How far facts were read this run: past the stored place when only typing came since. */
  let readTo: number | undefined;
  /** Whether the store opened for writing since a look last failed: that is what makes a corrupt one again. */
  let isStoreSound = false;

  const write = (run: Parameters<typeof writeTranslations>[0]) =>
    writeTranslations(run, { path });
  const noteOf = (name: string) =>
    readTranslations(
      (db) =>
        db
          .query<{ value: string }, [string]>(
            "select value from notes where name = ?"
          )
          .get(name)?.value,
      undefined,
      path
    );

  /** Wanted rows due, the newest asked first, none asked for over a day ago; `chat`'s alone when named. */
  const wantedOf = (chat?: string) =>
    readTranslations(
      (db) =>
        db
          .query<TranslationRow, [string]>(
            "select * from translations where state = 'wanted' and askedAt >= ? order by askedAt desc"
          )
          .all(new Date(deps.now().getTime() - DAY).toISOString())
          .filter(
            (r) =>
              (chat === undefined || r.chat === chat) &&
              (r.retryAt === null ||
                Date.parse(r.retryAt) <= deps.now().getTime())
          ),
      [],
      path
    );

  /** Asks for nothing until `ms` from now; the pages he has open stop waiting, told once. */
  function pause(ms: number) {
    pausedUntil = deps.now().getTime() + ms;
    if (noteOf(AWAY) !== undefined) {
      return;
    }
    const waiting = readTranslations(
      (db) =>
        db
          .query<{ chat: string }, []>(
            "select distinct chat from translations where state = 'wanted'"
          )
          .all()
          .map((r) => r.chat),
      [],
      path
    );
    write((db) => {
      db.query("insert or replace into notes values (?, ?)").run(
        AWAY,
        deps.now().toISOString()
      );
      putLanded(db, waiting);
    });
    tellTranslations(deps.stamp);
  }

  /** The kept rows whose message he deleted or cut since go, and those wanted for over a day. */
  function sweep(deletions: Deletions, now: Date) {
    const touched = readTranslations(
      (db) =>
        db
          .query<Pick<TranslationRow, "chat" | "id" | "message" | "seen">, []>(
            "select message, chat, id, seen from translations"
          )
          .all()
          .filter((r) => {
            const { source } = chatOf(r.chat);
            return [r.id, ...idsReadBesideOf(r)].some((id) =>
              isChatMessageTouched(source, id, deletions)
            );
          }),
      [],
      path
    );
    write((db) => {
      const drop = db.prepare("delete from translations where message = ?");
      for (const r of touched) {
        drop.run(r.message);
      }
      db.query(
        "delete from translations where state = 'wanted' and askedAt < ?"
      ).run(new Date(now.getTime() - DAY).toISOString());
    });
  }

  /** What one moved chat is asked for: its messages since `since`; in a chat he set aside nothing, but a kept row that holds no more still goes. */
  function arrivalsOf(
    fold: ChatFoldNow,
    ref: string,
    since: string,
    rule: TranslationRule,
    readabilityOf: ReadabilityOf
  ): TranslationPlan | undefined {
    const entry = fold.entries.get(ref);
    if (!entry) {
      return undefined;
    }
    const marks = marksInLifeOf(fold, entry);
    const all =
      fold.messagingOf(entry.source)?.page(entry.summary.chat, {}, LOOK_AT) ??
      [];
    const kept = readKeptTranslations(entry.source, all, path);
    const ids = new Set([...kept.rows.values()].map((r) => r.id));
    return translationPlanOf({
      ...kept,
      isAsking: marks.archived !== true && marks.mutedUntil === undefined,
      newest: () => all,
      now: deps.now(),
      read: readChatOf(
        fold,
        ref,
        entry.source,
        all.filter(
          (m) => Date.parse(m.at) >= Date.parse(since) || ids.has(m.id)
        )
      ),
      readabilityOf,
      rule,
    });
  }

  /** Asks for what arrived past the stored place; the first look only sets it: what came before is no news. */
  async function hearArrivals(rule: TranslationRule, now: Date) {
    const stored = Arrivals.safeParse(JSON.parse(noteOf(ARRIVALS) ?? "null"));
    const { chats, to } = readChangedChats(
      deps.changesPath,
      stored.success ? (readTo ?? stored.data.seq) : undefined,
      ["message", "edit"]
    );
    const since = stored.success ? stored.data.since : now.toISOString();
    if (!stored.success || chats.length > 0) {
      const readabilityOf = await deps.readability();
      const fold = await deps.fold();
      const plans = chats.flatMap((ref) => {
        try {
          return arrivalsOf(fold, ref, since, rule, readabilityOf) ?? [];
        } catch (e) {
          // One chat that can't be read costs its own arrivals: they are asked for when he opens it.
          log("run.error", { ...errorOf(e), step: "watch.translations.chat" });
          return [];
        }
      });
      write((db) => {
        for (const plan of plans) {
          putWants(db, plan, now);
        }
        db.query("insert or replace into notes values (?, ?)").run(
          ARRIVALS,
          JSON.stringify({ seq: to, since })
        );
      });
    }
    readTo = to;
  }

  /** Counts a failed try of `rows`: tried again later, fewer together, then not at all. */
  function countTry(rows: readonly TranslationRow[]) {
    write((db) => {
      const set = db.prepare(
        "update translations set tries = ?, state = ?, retryAt = ? where message = ? and digest = ? and state = 'wanted'"
      );
      const over = new Set<string>();
      for (const r of rows) {
        const wait = RETRY_AFTER[r.tries];
        set.run(
          r.tries + 1,
          wait === undefined ? "failed" : "wanted",
          wait === undefined
            ? null
            : new Date(deps.now().getTime() + wait).toISOString(),
          r.message,
          r.digest
        );
        if (wait === undefined) {
          over.add(r.chat);
        }
      }
      putLanded(db, over);
    });
    tellTranslations(deps.stamp);
  }

  /** Puts `rows` off after a failure that may not be theirs: twice as long each time, an hour at most, so one that always fails holds up no other. */
  function putOff(rows: readonly TranslationRow[]) {
    write((db) => {
      const set = db.prepare(
        "update translations set retryAt = ? where message = ? and digest = ? and state = 'wanted'"
      );
      const now = deps.now().getTime();
      for (const r of rows) {
        const wait = Math.min(
          Math.max(PAUSE, now - Date.parse(r.askedAt)),
          HOUR
        );
        set.run(new Date(now + wait).toISOString(), r.message, r.digest);
      }
    });
  }

  /** The chat as it reads now around its newest wanted message, and the wanted rows whose words still are as asked. */
  async function readAsked(
    ref: string,
    rows: readonly TranslationRow[],
    rule: TranslationRule
  ) {
    const fold = await deps.fold();
    const { chat, source } = chatOf(ref);
    const newest = rows.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const messages =
      fold
        .messagingOf(source)
        ?.page(chat, { around: newest[0]?.id ?? "" }, AROUND) ?? [];
    const read = readChatOf(fold, ref, source, messages);
    const wordsOf = new Map(
      messages.map((m) => [m.id, wordsToTranslateOf(read, m)])
    );
    const isStill = (r: TranslationRow) => {
      const words = wordsOf.get(r.id);
      return (
        words !== undefined && translationDigestOf(words, rule) === r.digest
      );
    };
    return {
      // Its message is gone, changed or hidden: nothing to translate. One past the stretch waits for its own call.
      gone: newest.filter(
        (r, i) => (i === 0 || wordsOf.has(r.id)) && !isStill(r)
      ),
      read,
      still: newest.filter(isStill),
      wordsOf,
    };
  }

  /** One call over the chat's wanted messages that failed as often, newest first. */
  async function translateChat(ref: string, rule: TranslationRule) {
    const wanted = wantedOf(ref);
    const tries = wanted[0]?.tries ?? 0;
    const { gone, read, still, wordsOf } = await readAsked(
      ref,
      wanted.filter((r) => r.tries === tries),
      rule
    );
    if (gone.length > 0) {
      write((db) =>
        putWants(
          db,
          { gone: gone.map((r) => r.message), wants: [] },
          deps.now()
        )
      );
    }
    let chars = 0;
    const rows = still.slice(0, TOGETHER[tries] ?? 1).filter((r, i) => {
      chars += wordsOf.get(r.id)?.length ?? 0;
      return i === 0 || chars <= CHARS_A_CALL;
    });
    if (rows.length === 0) {
      return;
    }
    const { ids, input, seen } = receivedInputOf(
      read,
      rows.map((r) => r.id),
      rule
    );
    let reply: unknown;
    try {
      reply = await deps.ask(
        input,
        seen.map((m) => ({ source: read.source, unit: m.at }))
      );
    } catch (e) {
      if (!(e instanceof Error && CONTENT_FAILURES.has(e.name))) {
        putOff(rows);
        throw e;
      }
      countTry(rows);
      return;
    }
    await keep(ref, rule, rows, reply, { ids, seen });
  }

  /** Keeps what came back for the messages whose words, and those read beside them, still stand; the rest counts a try. */
  async function keep(
    ref: string,
    rule: TranslationRule,
    rows: readonly TranslationRow[],
    reply: unknown,
    asked: Pick<ReturnType<typeof receivedInputOf>, "ids" | "seen">
  ) {
    const list = Reply.safeParse(reply).data?.translations ?? [];
    const { entries } = checkedEntries(
      list,
      Answer,
      (a) => a.id,
      (id) => asked.ids.has(id)
    );
    const now = await readAsked(ref, rows, rule);
    const isSeenTouched = asked.seen.some((m) =>
      isChatMessageTouched(now.read.source, m.id, now.read.deletions)
    );
    const seen = JSON.stringify(asked.seen.map((m) => m.id));
    const made = isSeenTouched
      ? []
      : entries.flatMap((a) => {
          const row = now.still.find((r) => r.id === asked.ids.get(a.id));
          const text = "text" in a ? a.text : undefined;
          const isSame = text === (row && now.wordsOf.get(row.id));
          return row ? [{ row, text: isSame ? undefined : text }] : [];
        });
    if (made.length > 0) {
      write((db) => {
        const set = db.prepare(
          "update translations set state = ?, text = ?, seen = ?, retryAt = null where message = ? and digest = ?"
        );
        for (const { row, text } of made) {
          set.run(
            text === undefined ? "readable" : "translated",
            text ?? null,
            text === undefined ? "[]" : seen,
            row.message,
            row.digest
          );
        }
        db.query("delete from notes where name = ?").run(AWAY);
        putLanded(db, [ref]);
      });
      tellTranslations(deps.stamp);
    }
    const left = rows.filter((r) => !made.some((m) => m.row === r));
    if (left.length > 0) {
      countTry(left);
    }
  }

  /** The chats with messages due and no call out. */
  const chatsDue = () =>
    [...new Set(wantedOf().map((r) => r.chat))].filter((c) => !inFlight.has(c));

  /** Starts a call for each chat with wanted messages, `CALLS_AT_ONCE` out at most, each starting the next as it ends. */
  async function startCalls(rule: TranslationRule) {
    const now = deps.now().getTime();
    if (
      now < pausedUntil ||
      inFlight.size >= CALLS_AT_ONCE ||
      chatsDue().length === 0
    ) {
      return;
    }
    if (now >= guardedUntil) {
      try {
        await deps.guard();
      } catch (e) {
        if (noteOf(AWAY) === undefined) {
          log("run.error", { ...errorOf(e), step: "watch.translations.guard" });
        }
        pause(PAUSE_SPENT);
        return;
      }
      guardedUntil = now + GUARD_HOLDS;
      if (noteOf(AWAY) !== undefined) {
        write((db) => {
          db.query("delete from notes where name = ?").run(AWAY);
        });
      }
    }
    for (const chat of chatsDue()) {
      if (inFlight.size >= CALLS_AT_ONCE) {
        return;
      }
      inFlight.set(chat, runCall(chat, rule));
    }
  }
  async function runCall(chat: string, rule: TranslationRule) {
    try {
      await translateChat(chat, rule);
    } catch (e) {
      // The provider is away, or the store or the chat can't be read: nothing more is asked for a while.
      pausedUntil = deps.now().getTime() + PAUSE;
      log("run.error", { ...errorOf(e), step: "watch.translations.call" });
      quietly(() => pause(PAUSE));
    }
    inFlight.delete(chat);
    await startCalls(rule).catch((e: unknown) => {
      log("run.error", { ...errorOf(e), step: "watch.translations.next" });
    });
  }
  /** Runs `work`, its failure logged only: the pause itself is already set. */
  function quietly(work: () => void) {
    try {
      work();
    } catch (e) {
      log("run.error", { ...errorOf(e), step: "watch.translations.pause" });
    }
  }

  return {
    /** Asks for what arrived and starts the calls due; never waits for a call. */
    async look() {
      const rule = deps.rule();
      if (!rule) {
        // What arrives while he has no languages set is no news once he sets one.
        if (noteOf(ARRIVALS) !== undefined) {
          write((db) => {
            db.query("delete from notes where name = ?").run(ARRIVALS);
            db.run("delete from translations where state = 'wanted'");
          });
        }
        readTo = undefined;
        return;
      }
      if (!isStoreSound) {
        write(() => undefined);
      }
      isStoreSound = false;
      const now = deps.now();
      const deletions = deps.deletions();
      if (deletions !== swept) {
        sweep(deletions, now);
        swept = deletions;
      }
      await hearArrivals(rule, now);
      await startCalls(rule);
      isStoreSound = true;
    },
    /** Resolves once no call is out (tests). */
    async settled() {
      while (inFlight.size > 0) {
        await Promise.all(inFlight.values());
      }
    },
  };
}

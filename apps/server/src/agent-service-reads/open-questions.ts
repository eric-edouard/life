import type { Database } from "bun:sqlite";

import { deletionsNow } from "../memory/corrections/corrections";
import type { QuestionBody } from "../wire/answer-blocks";
import { blockSplitter, parseBlock, questionOf } from "../wire/answer-blocks";
import { readAgentServiceStore } from "./agent-service-read";
import { isGoneOf } from "./thread-reads";

// Life's questions in his thread that still wait (`question` blocks): derived from the entries at each read, never
// stored. One goes once his reply answered it (`questionAskKeyOf`) or a later answer of Life's settles it.

const TAP_KEY = /^00000000-[0-9a-f]{4}-4000-8000-/;
/** `00000000-<which reply, hex>-4000-8000-<entry>`. */
const QUESTION_KEY = /^00000000-[0-9a-f]{4}-4000-8000-(?<entry>\d{12})$/;

/**
 * The ask key his phone gives his `reply`th reply (0 first, more when he changes an answer) to the questions of entry
 * `entry`, the same on each of his devices, so a second tap asks nothing (`QuestionReply.key` in the app's Kit).
 */
export const questionAskKeyOf = (entry: number, reply = 0) =>
  `00000000-${reply.toString(16).padStart(4, "0")}-4000-8000-${String(entry).padStart(12, "0")}`;

export const repliedEntryOf = (key: string | null) => {
  const entry = QUESTION_KEY.exec(key ?? "")?.groups?.entry;
  return entry === undefined ? undefined : Number(entry);
};

/**
 * Whether an ask's key is his tap on words Life wrote, or his own words given as an answer: a reply to its questions, or
 * any other tap (`LifeThread.tapKey` in the app's Kit: the same start, then no entry's number).
 */
export const isQuestionAskKey = (key: string | null) => TAP_KEY.test(key ?? "");

/** Which of `names` his reply answers, by its `<name>: <answer>` lines. */
export const answeredNamesOf = (words: string, names: readonly string[]) => {
  const lines = words.split("\n");
  return names.filter((n) => lines.some((l) => l.startsWith(`${n}: `)));
};

/** A question still open: its entry, its name when it is one of several, what was asked and the answers he may tap. */
export interface OpenQuestion {
  answers: string[];
  asked: string;
  entry: number;
  name?: string;
}

/** Questions Life asked before they stayed tappable never come back. */
const QUESTIONS_SINCE = "2026-12-23T00:00:00.000Z";

/** How much of the words before a question is told: a question is their last lines. */
const ASKED_TAIL = 300;

/** An answer's question blocks in order, each with the words just before it. */
function questionsIn(answer: string) {
  const found: { asked: string; body: QuestionBody }[] = [];
  let before = "";
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      const parsed = isOpen ? undefined : parseBlock(f);
      const body =
        parsed && !("error" in parsed) ? questionOf(parsed) : undefined;
      if (body) {
        found.push({ asked: before.trim().slice(-ASKED_TAIL), body });
      }
      before = "";
    },
    words: (text) => {
      before += text;
    },
  });
  splitter.push(answer);
  splitter.end();
  return found;
}

/** The questions block `body` of entry `entry` asks, `asked` the words before it. */
const askedIn = (
  asked: string,
  body: QuestionBody,
  entry: number
): OpenQuestion[] =>
  body.questions?.map((q) => ({
    answers: q.answers.map((a) => a.answer),
    asked: q.question ?? asked,
    entry,
    ...(q.name === undefined ? {} : { name: q.name }),
  })) ?? (body.answers ? [{ answers: body.answers, asked, entry }] : []);

/** What entry `entry` asked, answered or not: his retry or changed answer comes after a first reply that closed it. None once he deleted it. */
export function questionsAskedBy(db: Database, entry: number): OpenQuestion[] {
  const row = db
    .query<
      {
        answer: string | null;
        deleted_at: string | null;
        id: number;
        refs: string;
      },
      [number]
    >("select id, answer, refs, deleted_at from thread_entry where id = ?")
    .get(entry);
  if (!row || row.deleted_at !== null || isGoneOf(deletionsNow().refs, row)) {
    return [];
  }
  const first = questionsIn(row.answer ?? "").find(
    (q) => q.body.answers ?? q.body.questions
  );
  return first ? askedIn(first.asked, first.body, entry) : [];
}

/**
 * Life's open questions, oldest first, however long ago it asked: none he deleted. One entry asks once: his reply is keyed by
 * its entry, so its first block that asks stands, the one the phone draws (`AnswerPart.parts`). His reply under
 * `ownKey` counts as none.
 * shortcut: reads every answer since `QUESTIONS_SINCE`; give the answers that ask an index once that takes over 20 ms.
 */
export function openQuestionsOf(
  db: Database,
  gone: ReadonlySet<string> = deletionsNow().refs,
  ownKey?: string
): OpenQuestion[] {
  const rows = db
    .query<
      {
        answer: string | null;
        ask_key: string | null;
        deleted_at: string | null;
        id: number;
        refs: string;
        words: string;
      },
      [string]
    >(
      `select id, ask_key, coalesce(words, '') words, answer, refs, deleted_at from thread_entry
       where asked_at >= ?
         and (answer like '%life:question%' or ask_key like '00000000-%')`
    )
    .all(QUESTIONS_SINCE)
    // Sorted here: asked of SQLite, it reads the whole table by id instead of the index on `asked_at`.
    .toSorted((a, b) => a.id - b.id);
  // A reply he deleted since still answered.
  const replies = rows.flatMap((e) => {
    const entry = repliedEntryOf(e.ask_key);
    return entry === undefined || e.ask_key === ownKey
      ? []
      : [{ entry, words: e.words }];
  });
  const blocks = rows
    .filter((e) => e.deleted_at === null && !isGoneOf(gone, e))
    .flatMap((e) =>
      questionsIn(e.answer ?? "").map((q) => ({ ...q, entry: e.id }))
    );
  const asking = new Map(
    blocks
      .filter((q) => q.body.answers ?? q.body.questions)
      .toReversed()
      .map((q) => [q.entry, q])
  );
  // Only a later answer settles a question: one block may settle an older entry and ask anew.
  const settled = blocks.flatMap((q) =>
    (q.body.settles ?? []).filter((s) => s.entry < q.entry)
  );
  return [...asking.values()].toReversed().flatMap(({ asked, body, entry }) => {
    const questions = askedIn(asked, body, entry);
    const own = {
      replies: replies.filter((r) => r.entry === entry),
      settled: settled.filter((s) => s.entry === entry),
    };
    if (questions.length === 1) {
      return own.replies.length || own.settled.length ? [] : questions;
    }
    const names = questions.flatMap((q) => q.name ?? []);
    const closed = new Set([
      ...own.replies.flatMap((r) => {
        const answered = answeredNamesOf(r.words, names);
        // One that names none of them closes them all: its words are gone.
        return answered.length ? answered : names;
      }),
      ...own.settled.flatMap((s) =>
        s.name === undefined
          ? names
          : names.filter((n) => n.toLowerCase() === s.name?.toLowerCase())
      ),
    ]);
    return questions.filter((q) => q.name === undefined || !closed.has(q.name));
  });
}

/** Open question(s) still waiting on thread entry `entryId`, or undefined when none wait there. */
export function readOpenQuestion(
  db: Database,
  entryId: number,
  gone: ReadonlySet<string> = deletionsNow().refs
): OpenQuestion[] | undefined {
  const found = openQuestionsOf(db, gone).filter((q) => q.entry === entryId);
  return found.length > 0 ? found : undefined;
}

/** Read-only store wrapper for `readOpenQuestion` (safe when the agent service store is absent or unmigrated). */
export const readOpenQuestionFromStore = (
  entryId: number
): OpenQuestion[] | undefined => {
  const res = readAgentServiceStore(
    (db) => readOpenQuestion(db, entryId),
    undefined
  );
  return res.state === "ok" ? res.value : undefined;
};

/**
 * Whether the question his reply under `key` answers no longer waits for it: an ended reply is outdated once a later one
 * to that question came ("Not right?"); a new one, or one kept open for a retry, once the question isn't open without it.
 */
export function isQuestionClosedTo(db: Database, key: string | undefined) {
  const entry = repliedEntryOf(key ?? null);
  if (key === undefined || entry === undefined) {
    return true;
  }
  const ended = db
    .query<{ id: number }, [string]>(
      "select id from thread_entry where ask_key = ? and answered_at is not null"
    )
    .get(key);
  return ended
    ? db
        .query<{ askKey: string | null }, [number]>(
          "select ask_key as askKey from thread_entry where id > ?"
        )
        .all(ended.id)
        .some((e) => repliedEntryOf(e.askKey) === entry)
    : !openQuestionsOf(db, undefined, key).some((q) => q.entry === entry);
}

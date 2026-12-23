import type { Database } from "bun:sqlite";

import { deletionsNow } from "../memory/corrections/corrections";
import type { QuestionBody } from "../wire/answer-blocks";
import { blockSplitter, parseBlock, questionOf } from "../wire/answer-blocks";
import { isGoneOf, THREAD_PAGE } from "./thread-reads";

// Life's questions in his thread that still wait (`question` blocks): derived from the entries at each read, never
// stored. One goes once his tap answered it (`questionAskKeyOf`) or a later answer of Life's settles it.

const QUESTION_KEY = "00000000-0000-4000-8000-";

/**
 * The ask key his phone gives his tap on the question of entry `entry`, the same on each of his devices, so a second tap
 * asks nothing (`LifeThread.questionKey` in the app's Kit).
 */
export const questionAskKeyOf = (entry: number) =>
  `${QUESTION_KEY}${String(entry).padStart(12, "0")}`;

/** Whether an ask's key is his tap on one of Life's questions: words Life wrote. */
export const isQuestionAskKey = (key: string | null) =>
  key?.startsWith(QUESTION_KEY) === true;

/** A question still open: its entry, the end of the words before it, and the answers he may tap. */
export interface OpenQuestion {
  answers: string[];
  asked: string;
  entry: number;
}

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

/** Life's open questions among the thread's newest `THREAD_PAGE` entries, oldest first; none he deleted. */
export function openQuestionsOf(
  db: Database,
  gone: ReadonlySet<string> = deletionsNow().refs
): OpenQuestion[] {
  const rows = db
    .query<{ answer: string; id: number; refs: string }, [number]>(
      `select id, answer, refs from (select id, answer, refs, deleted_at from thread_entry order by id desc limit ?)
       where deleted_at is null and answer like '%life:question%' order by id`
    )
    .all(THREAD_PAGE)
    .filter((e) => !isGoneOf(gone, e));
  const asked = rows.flatMap((e) =>
    questionsIn(e.answer).map((q) => ({ ...q, entry: e.id }))
  );
  // Only a later answer settles a question: one block may settle an older entry and ask anew.
  const settledAt = new Map(
    asked.flatMap((q) =>
      (q.body.settles ?? []).map((s) => [s.entry, q.entry] as const)
    )
  );
  const isTapped = db.query<{ id: number }, [string]>(
    "select id from thread_entry where ask_key = ?"
  );
  return asked.flatMap(({ asked: words, body, entry }) =>
    body.answers === undefined ||
    (settledAt.get(entry) ?? 0) > entry ||
    isTapped.get(questionAskKeyOf(entry)) !== null
      ? []
      : [{ answers: body.answers, asked: words, entry }]
  );
}

import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { ownerWorkSince } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import type { AgentService } from "../store/agent-service-writes";
import {
  queue,
  runAgentServiceTransaction,
} from "../store/agent-service-writes";
import { oweThreadPush } from "../store/thread-push-queue";
import {
  deleteMainQuestion,
  insertMainQuestion,
  markMainQuestionRead,
  pruneSettledMainQuestions,
} from "../store/thread-writes";
import { checkedTextOf } from "./main-session-lines";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { followEntry } from "./thread-entries";

// The main session's question to an agent about its matter (agents together, his yes of 25 Nov 2026): the agent's
// side. One turn at once (`main_question`, woken like his answer), his words read through the agent tool server as data
// (`readAssignmentQuestion`), the reply handed back (`answerAssignmentQuestion`); research stays in the agent's context. Its `finish_assignment` and
// `set_assignment_wake_conditions` are refused while his words are unread (`refusalOf`). A reply past its wait (`QUESTION_WAIT` unless the main session names one), once the main
// session answered from the record, lands in his thread as an entry that follows his ask (`follows`, v4.1); a question
// stays answerable until a turn of its assignment that began after it ends, in the store across a restart of the helper.

/** How long the main session waits for a question's reply unless it names its own wait (`wait_seconds`): 0 returns an immediate receipt and delivers the reply on the owner's thread. */
export const QUESTION_WAIT = 0;

interface QuestionRow {
  asked_at: string;
  assignment_id: string;
  /** His thread entry it was asked from, which a late reply follows. */
  entry: number | null;
  read_at: string | null;
  words: string;
}

/** The main session's wait for a reply: this process's only, so a reply after a restart is a late one. */
interface Waiter {
  /** Whether the main session stopped waiting for it (`QUESTION_WAIT`): its reply then lands as an entry of its own. */
  isLate: boolean;
  /** The agent's reply, or `null` when his deletion took the question (`applyThreadDeletions`). */
  reply: PromiseWithResolvers<string | null>;
}
const held = new WeakMap<AgentService["db"], Map<string, Waiter>>();
const waitersOf = (db: AgentService["db"]) => {
  const w = held.get(db) ?? new Map<string, Waiter>();
  held.set(db, w);
  return w;
};

/**
 * Question `id`, while answerable: kept in the store, so it outlives a restart of the agent service helper. Retains rows when a
 * failed unbegun turn ends (or while its `main_question` event is still pending retry); expires once its assignment
 * closes, its specific `main_question` event is settled (`consumed_at` / `dropped_at`), or a turn of its assignment
 * that began after it ended with a non-cut, non-failed outcome.
 */
function questionRowOf(db: AgentService["db"], id: string) {
  // His deletion of the entry it was asked from takes it at once, not at the next tick.
  applyThreadDeletions(db);
  dropExpired(db);
  return db
    .query<QuestionRow, [string]>("select * from main_question where id = ?")
    .get(id);
}
/**
 * His deletions on the thread applied (`blankDeletedThreadEntries`): each question they took has its waiter's reply
 * resolved as `null` at once, so the main session waiting on it never waits out `QUESTION_WAIT`. Run on each tick and
 * before a question is read.
 */
export function applyThreadDeletions(db: AgentService["db"]) {
  blankDeletedThreadEntries(db);
  const isAsked = db.prepare<unknown, [string]>(
    "select 1 from main_question where id = ?"
  );
  for (const [id, w] of waitersOf(db)) {
    if (isAsked.get(id) !== null) {
      continue;
    }
    waitersOf(db).delete(id);
    w.reply.resolve(null);
  }
}
function dropExpired(db: AgentService["db"]) {
  for (const { id } of pruneSettledMainQuestions(db)) {
    waitersOf(db).delete(id);
  }
}

/**
 * Asks open assignment `assignment` his words `words` (the main session's, found in his ask of thread entry `entry`):
 * queues `main_question`, which wakes its agent at once. Its id, the reply, which settles when the agent answers
 * (`answerAssignmentQuestion`) before `late` is called (`null` when his deletion took the question), and `late`: the main session stops waiting, so a reply after it is an
 * entry of its own that follows `entry`. Refused for an assignment not open, or the main session's own.
 */
export function askAssignment(
  agentService: AgentService,
  assignment: string,
  words: string,
  entry: number | null = null
) {
  const s = assignmentOf(agentService.db, assignment);
  const a = s && agentOf(agentService.db, s.agent_id);
  if (
    !(s && s.closed_at === null && a?.status === "active") ||
    a.role !== null
  ) {
    return {
      error: `Not done: ${assignment} is not an open assignment of an active agent.`,
    };
  }
  const id = newId("q");
  const w: Waiter = {
    isLate: false,
    reply: Promise.withResolvers<string | null>(),
  };
  waitersOf(agentService.db).set(id, w);
  runAgentServiceTransaction(agentService.db, () => {
    insertMainQuestion(agentService.db, {
      askedAt: clock().toISOString(),
      assignmentId: assignment,
      entry,
      id,
      words,
    });
    queue(agentService.db, MAIN_QUESTION, [
      { assignment, eventId: id, payload: { question: id } },
    ]);
  });
  return {
    id,
    late: () => {
      w.isLate = true;
    },
    reply: w.reply.promise,
  };
}

/** A question can only block the turn that can actually see it. */
const visibleQuestions = (
  db: AgentService["db"],
  assignment: string
): string[] | undefined => {
  if (ownerWorkSince() === undefined) {
    return undefined;
  }
  const s = assignmentOf(db, assignment);
  return s
    ? requestedWakeOf(db, s)
        .events.filter((e) => e.name === MAIN_QUESTION)
        .map((e) => e.eventId)
    : [];
};

/** Question `id` of assignment `s`, or why not. */
function questionOf(db: AgentService["db"], s: { id: string }, id: string) {
  const q = questionRowOf(db, id);
  if (
    q?.assignment_id !== s.id ||
    visibleQuestions(db, s.id)?.includes(id) === false
  ) {
    throw new Error(`Not done: ${id} is no question to ${s.id}.`);
  }
  return q;
}

/** `read_assignment_question`: his words of question `id` to assignment `s`, as data; read, its turn may then end. */
export function readAssignmentQuestion(
  { db }: AgentService,
  s: { id: string },
  id: string
) {
  const q = questionOf(db, s, id);
  markMainQuestionRead(db, id, clock().toISOString());
  return { words: q.words };
}

/**
 * `answer_assignment_question`: the agent's reply to question `id`, handed to the main session; or, once it stopped waiting, a
 * thread entry of the reply alone (its blocks checked, `checkedTextOf`) that follows his ask, while that entry stands
 * (none for an ask with no entry, or one deleted or blanked). The question is done.
 */
export async function answerAssignmentQuestion(
  { db }: AgentService,
  s: { id: string },
  id: string,
  text: string
) {
  const q = questionOf(db, s, id);
  const done = () => deleteMainQuestion(db, id);
  const w = waitersOf(db).get(id);
  waitersOf(db).delete(id);
  if (w && !w.isLate) {
    done();
    w.reply.resolve(text);
    return { answered: id };
  }
  const checked = q.entry === null ? null : await checkedTextOf(db, text);
  // The reply's entry and the question's end in one write: a restart between them never loses the reply, and of two
  // replies to one question only the first is written.
  const isWritten = db.transaction(() => {
    blankDeletedThreadEntries(db);
    if (done() <= 0 || checked === null || checked.text === "") {
      return false;
    }
    if (q.entry === null) {
      return false;
    }
    // Its `turn_id`, the agent's agent service turn that wrote it (none from its own session on the Mac): his reaction on it reaches that assignment (`react`).
    const reply = followEntry(db, q.entry, checked, s.id);
    // He was told it would follow, so it tells him itself.
    if (reply !== null) {
      oweThreadPush(db, "thread.answered", reply, clock());
    }
    return reply !== null;
  })();
  if (isWritten) {
    log("agent-service.turn", { entry: q.entry, what: "question.late_reply" });
  }
  return { answered: id, late: true };
}

/** Whether assignment `s` holds a question whose words its agent has not read: it may not end its turn yet. */
export function hasUnreadQuestion(db: AgentService["db"], s: { id: string }) {
  dropExpired(db);
  const visible = visibleQuestions(db, s.id);
  return (
    db
      .query(
        `select 1 from main_question
       where assignment_id = ? and read_at is null
       and (?2 = '' or id in (select value from json_each(nullif(?2, ''))))`
      )
      .get(s.id, visible === undefined ? "" : JSON.stringify(visible)) !== null
  );
}

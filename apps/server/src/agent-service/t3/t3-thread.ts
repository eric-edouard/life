import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import { realTime } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { T3_THREAD_CHANGED } from "../../events/events";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import {
  readIsOwnerHolding,
  readOpenMatterHolders,
} from "../../memory/matters/matter-folds";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { briefText } from "../../models/prompt-parts";
import { codingRepoOf } from "../assignments/coding-worktree";
import type { AgentService } from "../store/agent-service-writes";
import { queue } from "../store/agent-service-writes";
import {
  markT3ThreadTaken,
  recordT3ThreadSend,
  updateT3ThreadSeen,
} from "../store/thread-writes";
import type { T3, T3Thread } from "./t3-seat";
import {
  readT3Block,
  readT3Thread,
  sendT3,
  startT3Thread,
  t3Of,
} from "./t3-seat";

// A matter's coding step in T3 Code (plan step 7, #2040): with his `desk.t3Seat` set, an agent in his repo hands its edits
// to one T3 thread per assignment (`send_coding_brief_to_t3`) and reads it back (`read_t3_thread`, data). The agent service follows the thread
// each poll: a run ended, a question or a pull request's change wakes the agent (`t3_thread.changed`, facts only), and
// his own typing in it (T3's record of who wrote it, never the text) is his "I'm handling it" on the matter. Only his
// hand-back returns it, as for any matter he holds. Seat unset: none of this runs and neither tool is offered.

interface T3ThreadRow {
  assignment_id: string;
  link: string;
  matter_id: string | null;
  seen: string;
  sent_at: string;
  sent_turn: number | null;
  taken_at: string | null;
  thread_id: string;
}

const rowOf = (db: AgentService["db"], assignment: string) =>
  db
    .query<T3ThreadRow, [string]>(
      "select t.*, a.matter_id from t3_thread t join assignment a on a.id = t.assignment_id where t.assignment_id = ?"
    )
    .get(assignment) ?? undefined;

const WAIT = "wait for `t3_thread.changed`";

const HE_HOLDS =
  "Not done: he holds this matter: Life sends its T3 thread nothing until his hand-back.";

/** What `codeInT3` sends with, or why it may not send now (each refusal its own error). */
async function readSendable(
  agentService: AgentService,
  a: AgentRow,
  s: AssignmentRow,
  turn: number | undefined,
  t3: T3
) {
  const { seat } = t3;
  if (!seat) {
    throw new Error("Not done: his T3 seat is off: make the edits yourself.");
  }
  const repo = codingRepoOf(a);
  if (!repo) {
    throw new Error(
      "Not done: only an agent whose folder is in one of his repos codes in T3."
    );
  }
  if (readIsOwnerHolding()(s.matter_id)) {
    throw new Error(HE_HOLDS);
  }
  const blocked = await readT3Block(t3);
  if (blocked !== undefined) {
    throw new Error(`Not done: ${blocked}. Make the edits yourself.`);
  }
  const row = rowOf(agentService.db, s.id);
  if (row && turn !== undefined && row.sent_turn === turn) {
    throw new Error(
      `Not done: you sent its T3 thread a brief this turn: ${WAIT}.`
    );
  }
  const live = row && (await readT3Thread(t3, row.thread_id));
  if (row && live && hasTypedSince(row, live)) {
    takeIfHeTyped(agentService.db, row, live);
    throw new Error(HE_HOLDS);
  }
  if (live?.status === "running") {
    throw new Error(`Not done: its T3 thread is working: ${WAIT}.`);
  }
  return { live, repo, row, seat };
}

/**
 * `send_coding_brief_to_t3`: `brief` to assignment `s`'s T3 thread, started on its first call in a new worktree of agent `a`'s repo.
 * Refused with the seat unset or blocked, outside one of his repos, while he holds the matter, while the thread runs,
 * and a second time in one turn (T3 never dedupes). Run inside the assignment's order (`inQuietLineOrder`).
 */
export async function codeInT3(
  agentService: AgentService,
  a: AgentRow,
  s: AssignmentRow,
  turn: number | undefined,
  brief: string,
  t3: T3 = t3Of()
) {
  const { live, repo, row, seat } = await readSendable(
    agentService,
    a,
    s,
    turn,
    t3
  );
  const sentAt = new Date(realTime()).toISOString();
  if (row && live) {
    await sendT3(t3, row.thread_id, brief);
    recordT3ThreadSend(agentService.db, {
      assignmentId: s.id,
      sentAt,
      sentTurn: turn ?? null,
    });
    return { link: live.link, thread: row.thread_id };
  }
  // A first thread, or one T3 no longer knows (deleted, archived): a new one, on a branch of its own.
  const branch = row
    ? `life/${s.id}-${realTime().toString(36)}`
    : `life/${s.id}`;
  const thread = await startT3Thread(
    t3,
    seat,
    repo,
    branch,
    `${briefText("t3-thread-opening.v1")}\n\n${brief}`
  );
  const link = (await readT3Thread(t3, thread))?.link ?? "";
  recordT3ThreadSend(agentService.db, {
    assignmentId: s.id,
    link,
    sentAt,
    sentTurn: turn ?? null,
    threadId: thread,
  });
  return { link, thread };
}

/** `read_t3_thread`: assignment `s`'s T3 thread as data (its status, question, last reply, pull requests); none when it has none. */
export async function readT3ThreadOf(
  agentService: AgentService,
  s: AssignmentRow,
  t3: T3 = t3Of()
) {
  const row = rowOf(agentService.db, s.id);
  if (!row) {
    return "No T3 thread on this assignment.";
  }
  const th = await readT3Thread(t3, row.thread_id);
  if (!th) {
    return "Its T3 thread is gone (deleted or archived): `send_coding_brief_to_t3` starts a new one.";
  }
  const { ownerTypedAt: _, run: __, ...data } = th;
  return { thread: row.thread_id, ...data };
}

/** Whether he typed in thread row `r` after Life's last send and after his last typing Life saw (instants, not strings). */
const hasTypedSince = (r: T3ThreadRow, th: T3Thread) =>
  !!th.ownerTypedAt &&
  Date.parse(th.ownerTypedAt) >
    Math.max(Date.parse(r.sent_at), r.taken_at ? Date.parse(r.taken_at) : 0);

/** His typing in thread row `r` since Life last looked: the matter is his, once. */
function takeIfHeTyped(
  db: AgentService["db"],
  r: T3ThreadRow,
  th: T3Thread,
  holders: ReadonlyMap<string, string | null> = readOpenMatterHolders(),
  matterNow: (id: string) => string = readMergedInto()
) {
  if (!hasTypedSince(r, th)) {
    return;
  }
  const matter = r.matter_id ? matterNow(r.matter_id) : undefined;
  if (matter && holders.get(matter) === null) {
    recordMatterControl(matter, { kind: "take" });
  }
  if (th.ownerTypedAt) {
    markT3ThreadTaken(db, r.assignment_id, th.ownerTypedAt);
  }
}

/** A run of thread row `r` that ended, with its question and pull requests: `t3_thread.changed` once per run and state. */
function queueIfChanged(db: AgentService["db"], r: T3ThreadRow, th: T3Thread) {
  if (th.status === "running") {
    return;
  }
  const pullRequests = th.pullRequests.map(({ number, state, url }) => ({
    number,
    state,
    url,
  }));
  const seen = JSON.stringify([th.run, th.status, th.question, pullRequests]);
  if (seen === r.seen) {
    return;
  }
  db.transaction(() => {
    queue(db, T3_THREAD_CHANGED, [
      {
        assignment: r.assignment_id,
        eventId: `${r.thread_id}.${T3_THREAD_CHANGED}.${Bun.hash(seen).toString(36)}`,
        payload: {
          link: th.link,
          pullRequests,
          question: th.question,
          status: th.status,
          thread: r.thread_id,
        },
      },
    ]);
    updateT3ThreadSeen(db, r.assignment_id, seen);
  })();
}

/**
 * Follows each open assignment's T3 thread, once a poll, while the seat is set and T3 runs (any failure: nothing, never
 * a guess): his typing in it takes the matter for him (`takeIfHeTyped`, as his "I'm handling it"), and a run that ended
 * wakes its agent (`queueIfChanged`); while he holds the matter that wake waits for his hand-back.
 */
export async function pollT3Threads(
  { db }: AgentService,
  t3: T3 = t3Of(),
  holders: ReadonlyMap<string, string | null> = readOpenMatterHolders(),
  matterNow: (id: string) => string = readMergedInto()
) {
  const rows = db
    .query<T3ThreadRow, []>(
      "select t.*, a.matter_id from t3_thread t join assignment a on a.id = t.assignment_id where a.closed_at is null"
    )
    .all();
  if (!(t3.seat && rows.length) || (await readT3Block(t3)) !== undefined) {
    return;
  }
  const threads = await Promise.all(
    rows.map((r) =>
      readT3Thread(t3, r.thread_id).catch((error: unknown) => {
        log("desk.t3", { ...errorOf(error), ok: false, thread: r.thread_id });
      })
    )
  );
  rows.forEach((r, i) => {
    const th = threads[i];
    if (th) {
      takeIfHeTyped(db, r, th, holders, matterNow);
      queueIfChanged(db, r, th);
    }
  });
}

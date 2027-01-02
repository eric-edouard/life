import { clock, HOUR, MIN } from "../../core/clock";
import { onFileChange } from "../../core/file-trigger";
import { appendJsonl } from "../../core/jsonl";
import { log } from "../../core/log";
import { isOn } from "../../core/outputs";
import { LEDGER } from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { pull, watchedTodoListFiles } from "../../todo-list/backend";
import { endStepsOfTodoLines } from "../acts/change-todo-item";
import { supervisedJob } from "../health/job-status";
import { inbound, lagLeftOf, readTodoLedger } from "./todo-list-changes";

// His changes in his to-do list (apps/server/src/todo-list) recorded as state: read when its store changes (hourly
// besides), or each minute for a backend with no files on this computer. Settings are read once a process: which, is
// decided at the watcher's start.

/** How long a burst of writes to his to-do list's store settles before it is read (past its 2 s read-after-write lag). */
const TODO_SETTLE_MS = 3000;
/** How often his to-do list's store is stat'ed (Reminders holds it open: no watch sees its writes). */
const TODO_STAT_MS = 5000;

let reading = false;
let isReadEachMinute = true;

/**
 * One read at a time (it takes about 10 s). `at` is taken before the read: what Life writes during it falls in the lag
 * window, and the read says when to come back for it. `byFallback`: an hourly read, whose find of his change is a miss.
 */
async function readTodoList(byFallback = false) {
  if (reading || !isOn("todoList")) {
    return undefined;
  }
  reading = true;
  try {
    const at = clock().toISOString();
    const started = performance.now();
    const s = await pull();
    const ms = Math.round(performance.now() - started);
    const ledger = readTodoLedger();
    const lines = inbound(s, ledger, at);
    log("sync.pull", { lines: lines.length, ms });
    if (byFallback && lines.some((l) => l.kind !== "import")) {
      // His change, read by the hourly run: the store's stat never showed it (an import is Life catching up, not his).
      log("trigger.missed", { job: "todo.pull" });
    }
    if (lines.length > 0) {
      appendJsonl(LEDGER, LedgerEntry, lines);
      // His ticks and removals in his list app end their matters' steps now, not at night.
      endStepsOfTodoLines(lines);
    }
    const left = lagLeftOf(s.prefix, ledger, at);
    return left === undefined ? undefined : { againInMs: left + 1000 };
  } finally {
    reading = false;
  }
}

const pullJob = supervisedJob({
  every: HOUR,
  name: "todo.pull",
  run: readTodoList,
});

/** Starts reading his to-do list on its store's change, when it has files here; returns the stop. A failed read is tried again in a minute. */
export function startTodoListRead(): () => void {
  const files = watchedTodoListFiles();
  isReadEachMinute = !files;
  if (!files) {
    return () => undefined;
  }
  return onFileChange({
    ...files,
    debounceMs: TODO_SETTLE_MS,
    fallbackMs: HOUR,
    job: pullJob.name,
    run: async (byFallback) => {
      const ran = await pullJob.run(byFallback);
      return ran?.ok === false ? { againInMs: MIN } : ran?.value;
    },
    statEveryMs: TODO_STAT_MS,
  });
}

/** The minute's read, for a backend with no files here. */
export function readTodoListEachMinute():
  | ReturnType<typeof readTodoList>
  | undefined {
  if (isReadEachMinute) {
    return readTodoList();
  }
  return undefined;
}

import { rmSync } from "node:fs";

import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  AGENT_SERVICE_MAIN_TOLD,
  AGENT_SERVICE_PROMPT_SUGGESTION,
} from "../../core/paths";
import type { DeletionThreadReads } from "../../memory/delete-from-memory";
import {
  DeletionRequest,
  deleteFromMemory,
} from "../../memory/delete-from-memory";
import { readLedgerForTodoPrefix } from "../../memory/ledger/ledger-store";
import { addOnShownDerivedOf } from "../../personal/personal-add-ons";
import { backendPrefix } from "../../todo-list/backend";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { sendReport, todosLeftReport } from "../outputs/report";
import { changeMatterTodoItems } from "./change-todo-item";

// A deletion as his doors make it (`delete_from_memory`, the main session's, `bun life memory delete`): memory's door,
// then the to-do items it reaches taken off his list as his Drop takes them (`changeMatterTodoItems`, `changeTodoItem`),
// which only this layer may do (`memory/` never touches his list); and the thread entries holding what he deleted,
// found for the preview (`life-thread.ts`), which memory cannot read and each caller passes.

/** Takes each to-do item off his list on its own, so one that can't go never keeps the others; those left, with why. */
async function removeTodoItems(keys: readonly string[], said: string) {
  const left: { error: string; key: string }[] = [];
  let removed = 0;
  for (const key of keys) {
    try {
      removed += (await changeMatterTodoItems([key], said, "deleted")).length;
    } catch (error) {
      left.push({
        error: error instanceof Error ? error.message : String(error),
        key,
      });
    }
  }
  return { left, removed };
}

/** One report naming every to-do item left; one that can't be made or sent is logged, never thrown. */
async function reportTodosLeft(
  at: string,
  left: readonly { error: string; key: string }[]
) {
  try {
    const ledger = readLedgerForTodoPrefix(backendPrefix() ?? "");
    const titles = new Map(
      [...todoItemsOf(ledger).values()].map((it) => [
        it.key,
        typeof it.fields.title === "string" ? it.fields.title : "a to-do",
      ])
    );
    const titled = left.map(({ error, key }) => ({
      error,
      title: titles.get(key) ?? "a to-do",
    }));
    await sendReport(`deletion/${at}`, todosLeftReport(at, titled));
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "delete.todo-report" });
  }
}

/**
 * The preview, or with its `confirm` the deletion itself and the to-do items it reached removed from his list; `removed`
 * is how many left it. Once the deletion stands no to-do item makes this throw: `todosLeft` counts
 * those it could not take off, one he took off himself included (`todoError` says why), and one report names them.
 */
export async function deleteFromMemoryAndTodoItems(
  ask: unknown,
  thread: DeletionThreadReads,
  {
    mayRemoveSavedLine = false,
    onDeleted,
    onPlanned,
  }: {
    mayRemoveSavedLine?: boolean;
    onDeleted?: () => void;
    onPlanned?: (refs: readonly string[]) => void;
  } = {}
) {
  const done = await deleteFromMemory(ask, {
    addOnShownDerivedOf,
    mayRemoveSavedLine,
    onPlanned,
    thread,
  });
  if (!("reindexed" in done)) {
    return done;
  }
  // The deletion stands from here, whatever his list app then does with its to-do items.
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  rmSync(AGENT_SERVICE_MAIN_TOLD, { force: true });
  onDeleted?.();
  if (done.todoItems.length === 0) {
    return done;
  }
  const { said } = DeletionRequest.parse(ask);
  // Keep raw deletion requests out of `memory/ledger.jsonl` (`instruction.quote`), matching `deleteFromMemory`.
  const { left, removed } = await removeTodoItems(
    done.todoItems,
    digest("sha256", said, 16)
  );
  if (left.length === 0) {
    return { ...done, removed };
  }
  await reportTodosLeft(done.at, left);
  return {
    ...done,
    removed,
    todoError: `${left.length} still on his list: ${left.map((l) => l.error).join("; ")}`,
    todosLeft: left.length,
  };
}

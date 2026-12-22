import { rmSync } from "node:fs";

import { AGENT_SERVICE_PROMPT_SUGGESTION } from "../../core/paths";
import type { DeletionThreadReads } from "../../memory/delete-from-memory";
import {
  DeletionRequest,
  deleteFromMemory,
} from "../../memory/delete-from-memory";
import { addOnShownDerivedOf } from "../../personal/personal-add-ons";
import { changeMatterTodoItems } from "./change-todo-item";

// A deletion as his doors make it (`delete_from_memory`, the main session's, `bun life memory delete`): memory's door,
// then the to-do items it reaches taken off his list as his Drop takes them (`changeMatterTodoItems`, `changeTodoItem`),
// which only this layer may do (`memory/` never touches his list); and the thread entries holding what he deleted,
// found for the preview (`life-thread.ts`), which memory cannot read and each caller passes.

/**
 * The preview, or with its `confirm` the deletion itself and the to-do items it reached removed from his list; `removed`
 * is how many left it. A list app that refuses one throws, the deletion before it standing.
 */
export async function deleteFromMemoryAndTodoItems(
  ask: unknown,
  thread: DeletionThreadReads,
  onDeleted: () => void = () => undefined
) {
  const done = await deleteFromMemory(ask, {
    addOnShownDerivedOf,
    thread,
  });
  // The deletion stands from here, whatever his list app then does with its to-do items.
  if ("reindexed" in done) {
    rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
    onDeleted();
  }
  const keys = "reindexed" in done ? done.todoItems : [];
  if (keys.length === 0) {
    return done;
  }
  const removed = await changeMatterTodoItems(
    keys,
    DeletionRequest.parse(ask).said,
    "deleted"
  );
  return { ...done, removed: removed.length };
}

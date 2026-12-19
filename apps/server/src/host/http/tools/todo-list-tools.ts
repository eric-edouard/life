import { z } from "zod";

import { collectionPageOf } from "../../../core/collection-page";
import { isOn } from "../../../core/outputs";
import { notDone, Refused } from "../../../core/refused";
import { readObservation } from "../../../memory/reads/changes";
import type { LedgerEntry } from "../../../records/ledger-entry";
import { entryLine } from "../../../records/ledger-entry";
import { ObservationId } from "../../../records/observation";
import { openItemsAndSectionsNow, openOf } from "../../../todo-list/backend";
import { Change } from "../../../todo-list/contract";
import {
  AskedChange,
  AutoAdded,
  autoAddTodoItem,
  changeAskedTodoItem,
} from "../../acts/change-todo-item";
import { connectorTool } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// The to-do list's tools, only while it is on (`isOn("todoList")`): off, the connector offers none. Their names say
// what they do whatever the backend (a rename forces a costly reconnect: renames ship in one batch).

const ChangeTodoItemArgs = Change.extend({
  obs: ObservationId.optional().describe(
    "Instead of `said`, for an add only (his auto-add permission): the obs_ id of his own spoken to-do or promise. Life checks it and quotes it; at most 3 a day, off once he undoes one."
  ),
  said: AskedChange.shape.said.optional(),
});

/**
 * Does what the owner asked for, through `changeTodoItem`, on his words (`said`), or, for an add at the connector, on his
 * spoken to-do (`obs`): the one line saying what changed, and its `result` (`ok`, or `duplicate`: nothing changed). A failed action is an error to the caller, who owns it; one that never got an answer is `may have happened`.
 */
export const CHANGE_TODO_ITEM = sharedWrite({
  access: "reversible",
  agentTool: {
    fields: { said: z.string().min(1).max(8000) },
    omit: ["obs"],
  },
  allowedAgentRoles: ["main"],
  input: ChangeTodoItemArgs,
  isOffered: () => isOn("todoList"),
  name: "change_todo_item",
  run: async ({ obs, said, ...change }, caller) => {
    if (obs && said) {
      throw notDone("pass `said` or `obs`, not both.");
    }
    let done: LedgerEntry;
    if (obs) {
      const autoAdded = AutoAdded.safeParse(change);
      if (!autoAdded.success) {
        throw notDone(
          "with `obs`, only an add, with title, list, due and section."
        );
      }
      done = await autoAddTodoItem(await readObservation(obs), autoAdded.data);
    } else if (said) {
      const { via, why } = caller.askedVia;
      done = await changeAskedTodoItem(
        { ...change, said: caller.hisWords(said), why },
        via
      );
    } else {
      throw notDone("pass his own words as `said` (or, for an add, `obs`).");
    }
    const line = entryLine(done);
    if (done.result === "failed") {
      throw new Refused("not_done", line);
    }
    // A duplicate wrote nothing to his list: no receipt.
    if (done.result === "ok") {
      caller.acted({ kind: "done", what: todoReceiptOf(done) });
    }
    // `result` tells a client what happened (`duplicate`: nothing changed) without reading the words.
    return { line, result: done.result };
  },
  says: [
    "Change the owner's to-do list (Apple Reminders or Google Tasks) for what he explicitly asked: add, edit, done, undone (ticked back open), remove or restore (back into `list`); undo one with its inverse. `target` is an item's id from `read_open_todo_items` (all but add). On the connector an add may instead cite `obs`, a to-do he said aloud (his auto-add permission). What his app cannot do is refused (Google Tasks: restore, sections, urgent, alarms). It reminds by date only. Returns `line` and `result` (`duplicate`: nothing changed).",
  ].join(" "),
});

export const TODO_LIST_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      list: z.string().optional().describe("A list's name"),
    }),
    isOffered: () => isOn("todoList"),
    name: "read_open_todo_items",
    paged: "todoItems",
    pagesInRun: true,
    run: async ({ list }, caller) => {
      const { items, sections } = await openItemsAndSectionsNow(list);
      const { items: page, next } = collectionPageOf(items, caller.page);
      return {
        sections,
        todoItems: page.map(openOf),
        ...(next === undefined ? {} : { next }),
      };
    },
    says: "His open to-do items (JSON), when he asks what is on his list (due on a day: `read_day`), of one list or all: each one's id (what `change_todo_item` takes), title, notes, due, list and section, and every list's sections (none in Google Tasks), empty ones too.",
    surfaces: ["connector", "reads"],
  }),
];

/** A landed to-do change's receipt line, the item's title only, never his quote. */
export function todoReceiptOf(done: LedgerEntry) {
  const title = done.after.title ?? done.before?.title;
  const named = title === undefined ? "a to-do" : `to-do "${String(title)}"`;
  const verbs: Partial<Record<LedgerEntry["kind"], string>> = {
    add: "Added",
    done: "Ticked off",
    edit: "Changed",
    remove: "Removed",
    restore: "Restored",
    undone: "Reopened",
  };
  return `${verbs[done.kind] ?? "Changed"} ${named}`;
}

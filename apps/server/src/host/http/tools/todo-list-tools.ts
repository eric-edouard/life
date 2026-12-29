import { z } from "zod";

import { collectionPageOf } from "../../../core/collection-page";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { isOn } from "../../../core/outputs";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone, Refused } from "../../../core/refused";
import { readObservation } from "../../../memory/reads/changes";
import type { LedgerEntry } from "../../../records/ledger-entry";
import { entryLine } from "../../../records/ledger-entry";
import { ObservationId } from "../../../records/observation";
import {
  dueReader,
  openItemsAndSectionsNow,
  openOf,
  reminderChoices,
} from "../../../todo-list/backend";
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
    "Instead of `said`, for an add only ({{owner}}'s auto-add permission): the obs_ id of {{owner}}'s own spoken to-do or promise. Life checks it and quotes it; at most 20 a day, off once {{owner}} undoes one."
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
  allowedAgentRoles: ["main", "worker"],
  input: ChangeTodoItemArgs,
  isOffered: () => isOn("todoList"),
  name: "change_todo_item",
  run: async ({ obs, said, ...change }, caller) => {
    if (obs !== undefined && obs !== "" && said !== undefined && said !== "") {
      throw notDone("pass `said` or `obs`, not both.");
    }
    reportToDeveloper(LIFE_STATE_DIR, {
      event: "feature_used",
      feature: "todo_changed",
      callerKind: caller.isHisPhone === true ? "phone" : "connector",
    });
    const readSavedDue = dueReader();
    let done: LedgerEntry;
    if (obs !== undefined && obs !== "") {
      const autoAdded = AutoAdded.safeParse(change);
      if (!autoAdded.success) {
        throw notDone(
          "with `obs`, only an add, with title, list, due and section."
        );
      }
      done = await autoAddTodoItem(await readObservation(obs), autoAdded.data);
    } else if (said !== undefined && said !== "") {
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
      const evidence = await readSavedDue(done);
      const what = [todoReceiptOf(done), evidence].filter(Boolean).join(" · ");
      caller.acted({ kind: "done", what });
      if (evidence !== undefined) return { line: what, result: done.result };
    }
    // `result` tells a client what happened (`duplicate`: nothing changed) without reading the words.
    return { line, result: done.result };
  },
  get says(): readonly [string, string] {
    return [
      `Change {{owner}}'s to-do list on explicit ask (\`said\`); except add, \`target\` from \`read_open_todo_items\`. ${reminderChoices().list}`,
      `Change the owner's to-do list on explicit request (\`said\`). Add, edit, done, undone, remove or restore into \`list\`. Except add, use \`target\` from \`read_open_todo_items\`. Connector adds may cite \`obs\` under auto-add permission. Google Tasks also lacks restore, sections and urgent. \`due\` is YYYY-MM-DD or YYYY-MM-DD HH:mm in the computer's zone (\`read_settings\` key \`todoList\`). Never drop the time. Check \`result\` and \`line\`. Duplicate means same title only, nothing changed. ${Object.values(reminderChoices()).join(" ")} "Remind me" alone never goes here: Life keeps and rings it itself (\`change_reminder\`, on {{owner}}'s words in Life's app). An item only when {{owner}} names that app, or says "my list". A saved alert does not prove delivery.`,
    ];
  },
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
    says: "{{owner}}'s open to-do items (JSON), when {{owner}} asks what is on {{owner}}'s list (due on a day: `read_day`), of one list or all: each one's id (what `change_todo_item` takes), title, notes, due, list and section, and every list's sections (none in Google Tasks), empty ones too.",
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

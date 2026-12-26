# todo-list/

Reference: the owner's to-do list.

Life uses one list app at a time, Apple Reminders or Google Tasks. The rest of Life never asks which one: it asks what
the list can do. A file uses only the files above it.

| Part | What it does |
| --- | --- |
| `contract.ts` | What a list app must be able to do, and what it may also do, like timed alarms. |
| `todo-items-from-ledger.ts` | The items as Life's own record tells them, with no list app at all. |
| `apple-reminders.ts` | Apple Reminders (writes via `life-eventkit reminders`, reads via `apple-reminders-store.ts`). |
| `apple-reminders-store.ts` | Read-only SQLite access to Apple Reminders' local store. |
| `google.ts` | Google Tasks. |
| `backend.ts` | Picks the owner's list app, reads it, and makes a change once it is decided. |

Only `changeTodoItem` (`../host/acts/change-todo-item.ts`) may change the list. `scripts/gates/todo-list-writers.test.ts`
lists every export of `backend.ts` as writing or reading, and refuses any other user of a writing one. A new export fails
until you list it. The test finds most writes by itself, but not a list app passed to a callback: check for that before
you list an export as reading. Two writers once made 147 copies of the same items.

## Where to start

- What a list app looks like: `TodoListBackend` in `contract.ts`.
- What happens to a change: `../host/acts/change-todo-item.ts`.
- To add a list app: a file like `google.ts`, its name in the `todoList` setting (`../core/settings.ts`), where it runs in
  `../core/outputs.ts` and its case in `backend.ts`. The last two don't compile until you do.

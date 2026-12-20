import { isOn, off } from "../core/outputs";
import { settings } from "../core/settings";
import type { LedgerEntry } from "../records/ledger-entry";
import type { Can, Change, TodoItem, TodoListBackend } from "./contract";
import { google } from "./google";
import { reminders } from "./remctl";

// The to-do list: one contract, two backends, one per install (the `todoList` setting): Apple Reminders through
// remctl (`remctl.ts`), Google Tasks through gog (`google.ts`). Nothing else touches either. A backend is how a change
// is written and read back, never the truth: `changeTodoItem` decides each change and `write` (here) makes it,
// `inbound.ts` reads his changes back as state. Without a backend Life still knows every
// task and action from the ledger (memory/ledger.jsonl). What one backend lacks is a capability (`can`), never a
// branch on its name.
let built: { b: TodoListBackend; of: unknown } | undefined;
/** This install's backend, made once per settings read. The one gate: it throws while the to-do list is off. */
export function backend(): TodoListBackend {
  const a = settings().todoList;
  if (!a) {
    throw new Error(off("todoList"));
  }
  if (built?.of !== a) {
    built = {
      b: a.backend === "google" ? google(a.account) : reminders,
      of: a,
    };
  }
  return built.b;
}

/** This install's list app's prefix (`backend`), or nothing while the to-do list is off. */
export const backendPrefix = () =>
  isOn("todoList") ? backend().prefix : undefined;

/** Whether his list app puts a removed to-do item back (`restore`): Reminders yes, Google Tasks no; no while it is off. */
export const canRestoreTodoItems = () =>
  isOn("todoList") && Boolean(backend().restore);

/** The files whose change shows his list changed (`watched`), or nothing when his list has none here or is off. */
export const watchedTodoListFiles = () =>
  isOn("todoList") ? backend().watched : undefined;

/** A change's `target` as the contract's id (a string; Reminders' numbers come as numbers too). */
export const idOf = (target: number | string | undefined) =>
  target === undefined ? undefined : String(target);

/** The Change fields (and kinds) that need a capability. */
const NEEDS: [Can, (c: Change) => unknown][] = [
  [
    "alarms",
    (c) =>
      [c.due, ...(c.subtasks ?? []).map((s) => s.due)].some((d) =>
        d?.includes(":")
      ),
  ],
  ["links", (c) => c.prompt],
  ["listMoves", (c) => c.kind === "edit" && c.list],
  ["priority", (c) => c.priority],
  ["recurrence", (c) => c.recurrence],
  ["sections", (c) => c.section],
  ["subtasks", (c) => c.kind !== "edit" && c.subtasks?.length],
  ["subtasksOnEdit", (c) => c.kind === "edit" && c.subtasks?.length],
  ["urgent", (c) => c.urgent],
];

/** What a change asks that the backend cannot write (`changeTodoItem` refuses it, saying so). */
export const lacks = (
  c: Change,
  b: Pick<TodoListBackend, "can" | "restore">
) => [
  ...NEEDS.filter(([cap, needs]) => !b.can.has(cap) && needs(c)).map(
    ([cap]) => cap
  ),
  ...(c.kind === "restore" && !b.restore ? ["restore"] : []),
];

/** An open item as `read_open_todo_items` promises it: `due` as a change takes it, notes whole (an edit replaces them). */
export const openOf = (r: TodoItem) => ({
  due:
    r.dueDate &&
    (r.allDay
      ? r.dueDate.slice(0, 10)
      : r.dueDate.slice(0, 16).replace("T", " ")),
  id: r.id,
  list: r.list,
  notes: r.notes,
  section: r.section,
  title: r.title,
});

/** The lists read for his items: one or all. */
const listsOf = async (b: Pick<TodoListBackend, "lists">, list?: string) =>
  (await b.lists()).filter((l) => list === undefined || l.title === list);

/**
 * The connector's `read_open_todo_items`, over one read of his lists: every open top-level item, of one list or all, and
 * each of those lists' sections by its name, empty ones too (none where the backend has no sections).
 */
export async function openItemsAndSectionsNow(
  list?: string,
  b: Pick<TodoListBackend, "items" | "lists" | "sections"> = backend()
) {
  const lists = await listsOf(b, list);
  const [open, all] = await Promise.all([
    Promise.all(lists.map((l) => b.items(l, false))),
    b.sections(),
  ]);
  return {
    items: open.flat(),
    sections: Object.fromEntries(
      lists.map((l) => [l.title, all[l.title] ?? []])
    ),
  };
}

/** Whether the backend can write right now (read-only: one read of his lists), the problems: none when it is ready or off. */
export async function checks(): Promise<string[]> {
  if (!isOn("todoList")) {
    return [];
  }
  const b = backend();
  try {
    await b.lists();
    return [];
  } catch (error) {
    return [`${b.label}: ${(error as Error).message}`];
  }
}

/** What one pass reads: his unshared lists' items (ticked too) and the deleted ones. */
export interface Snapshot {
  deleted: TodoItem[];
  live: TodoItem[];
  /** The backend's target prefix: the lines read back name its items. */
  prefix: string;
  /** His shared lists, never read: an item Life knows there is left alone. */
  shared: string[];
}

/** One read for the minute pass (`inbound.ts`): every list but a shared one, ticked items too, then the deleted ones. */
export async function pull(b = backend()): Promise<Snapshot> {
  const mine = await b.lists();
  const shared = await Promise.all(mine.map((l) => b.shared(l.title)));
  const rows = await Promise.all(
    mine.map((l, i) => (shared[i] ? [] : b.items(l, true)))
  );
  // After the lists: an item he removes meanwhile is live or deleted, never neither.
  const deleted = (await b.deleted?.()) ?? [];
  const live: TodoItem[] = [];
  for (const item of rows.flat()) {
    (item.deleted === true ? deleted : live).push(item);
  }
  return {
    deleted,
    live,
    prefix: b.prefix,
    shared: mine.filter((_, i) => shared[i]).map((l) => l.title),
  };
}

// The writes `changeTodoItem` decided, made through the backend.

export type Done = Pick<LedgerEntry, "after" | "before" | "error" | "target">;

/** The fields a change writes, for the record. */
const fieldsOf = ({ kind, target, ...fields }: Partial<Change>) => fields;

/** What an edit changes: the new title and list when they differ from the item's, and every other field that is set. */
export function changedFields(
  c: Change,
  before: { list?: unknown; section?: unknown; title?: unknown }
) {
  const fields = fieldsOf(c);
  for (const k of ["title", "list", "section"] as const) {
    if (fields[k] === before[k]) {
      delete fields[k];
    }
  }
  return fields;
}

/** An item as it is now, for `before`. Throws when there is none with this id. */
export function info(target: number | string | undefined) {
  const id = idOf(target);
  if (id === undefined) {
    throw new Error("this needs a target id");
  }
  return backend().info(id);
}

/** The kinds that only change an item's state, each with what it leaves. */
const FINISH = {
  done: () => ({ completed: true }),
  remove: () => ({ deleted: true }),
  // Back in `list`, under its id and link (Reminders, checked 21 Oct).
  restore: (c: Change) => ({ deleted: false, list: c.list }),
  undone: () => ({ completed: false }),
};

/** Makes one change `changeTodoItem` decided, and says what it left (`after`, `before`, a partial's `error`); throws when it failed. */
export async function write(c: Change): Promise<Done> {
  const b = backend();
  const target = (item: string) => `${b.prefix}:${item}`;
  if (c.kind === "add") {
    const w = await b.add(c);
    return {
      after: { ...fieldsOf(c), deepLinkId: w.deepLinkId, id: w.id },
      error: w.error,
      target: target(w.id),
    };
  }
  const id = idOf(c.target) ?? "";
  if (c.kind === "edit") {
    const before = await info(c.target);
    const changed = changedFields(c, before);
    const w = await b.edit(id, changed, before);
    return { after: changed, before, error: w.error, target: target(w.id) };
  }
  // A removed item has no info until it is back.
  const before = c.kind === "restore" ? undefined : await info(c.target);
  // A backend without `restore` never gets here: `changeTodoItem` refused it (`lacks`).
  await (c.kind === "restore" ? b.restore?.(id, c.list) : b[c.kind](id));
  return { after: FINISH[c.kind](c), before, target: target(id) };
}

/** What a change sets, for its intent and a failed try: its fields, or the state a tick, a removal or a restore leaves. */
export const intended = (c: Change) =>
  c.kind in FINISH ? FINISH[c.kind as keyof typeof FINISH](c) : fieldsOf(c);

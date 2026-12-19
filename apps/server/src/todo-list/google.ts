import { gogCall } from "../core/gog";
import { execOk } from "../core/proc";
import type { List, TodoItem, TodoListBackend } from "./contract";

// The Google Tasks backend: his tasks through `gog tasks … --json` as `account`. Only `backend.ts` uses it. A task's
// id in the contract is `<list id>/<task id>`: Google names a task within its list. It has notes, a day (no time),
// subtasks on add (a parent), and none of Reminders' sections, urgent, priority, alarms, `listMoves`, `subtasksOnEdit`, restore, recurrence or sharing.

/** A task as gog gives it (the Tasks API's resource). */
export interface GoogleTask {
  completed?: string;
  deleted?: boolean;
  due?: string;
  id: string;
  notes?: string;
  parent?: string;
  status?: "completed" | "needsAction";
  title?: string;
  updated?: string;
}

/** A task as the contract's item: its day only (Google keeps no time), all-day. */
export const itemOfTask = (list: List, t: GoogleTask): TodoItem => ({
  allDay: true,
  completed: t.status === "completed",
  dueDate: t.due,
  id: `${list.id}/${t.id}`,
  list: list.title,
  notes: t.notes,
  title: t.title ?? "",
});

/** A change's fields as gog's flags (`--name=value`: a value starting with a dash stays a value; empty clears). */
export const taskArgs = (f: {
  due?: string | null;
  notes?: string | null;
  title?: string;
}) => [
  ...(f.title === undefined ? [] : [`--title=${f.title}`]),
  ...(f.notes === undefined ? [] : [`--notes=${f.notes ?? ""}`]),
  ...(f.due === undefined ? [] : [`--due=${f.due ?? ""}`]),
];

/** One Google Tasks id segment (`listId` or `taskId`): non-empty, no `/`, never flag-shaped (`-`-prefixed). */
const validPart = (part: string, label: string): string => {
  if (!part || part.includes("/") || part.startsWith("-")) {
    throw new Error(`Google Tasks: invalid ${label} ${JSON.stringify(part)}`);
  }
  return part;
};

/** `<list id>/<task id>` as gog's two arguments, validated so malformed or flag-shaped ids never reach `gog`. */
const split = (id: string): [string, string] => {
  const parts = id.split("/");
  if (parts.length !== 2) {
    throw new Error(
      `Google Tasks: invalid task id ${JSON.stringify(id)} (expected <listId>/<taskId>)`
    );
  }
  const [listId = "", taskId = ""] = parts;
  return [validPart(listId, "list id"), validPart(taskId, "task id")];
};

/** One `gog tasks` call as `account`, its JSON. */
const gogAs = (account: string) => async (args: string[]) => {
  const out = await execOk(...gogCall("tasks", account, args));
  return out.trim() ? (JSON.parse(out) as unknown) : {};
};

/** The backend for `account`; `run` answers gog's calls (a test passes recorded answers). */
export function google(
  account: string,
  run: (args: string[]) => Promise<unknown> = gogAs(account)
): TodoListBackend {
  const gog = async <T>(args: string[]) => (await run(args)) as T;
  /**
   * A list's top-level tasks that `isKept` takes, as items, every page cut to them before the next is asked: only what
   * is kept is held (a subtask is part of its parent, as in Reminders). A page token Google repeats throws.
   */
  const items = async (
    l: List,
    flags: string[],
    isKept: (t: GoogleTask) => boolean = () => true
  ): Promise<TodoItem[]> => {
    const listId = validPart(l.id, "list id");
    const kept: TodoItem[] = [];
    const seen = new Set<string>();
    for (let page = ""; !seen.has(page);) {
      seen.add(page);
      const r = await gog<{ nextPageToken?: string; tasks?: GoogleTask[] }>([
        "list",
        listId,
        "--max=100",
        ...flags,
        ...(page ? [`--page=${page}`] : []),
      ]);
      kept.push(
        ...(r.tasks ?? [])
          .filter((t) => !t.parent && isKept(t))
          .map((t) => itemOfTask(l, t))
      );
      page = r.nextPageToken ?? "";
      if (!page) {
        return kept;
      }
    }
    throw new Error("Google Tasks repeated a page token");
  };
  const lists = async () =>
    (await gog<{ tasklists?: List[] }>(["lists", "list"])).tasklists?.map(
      ({ id, title }) => ({ id, title })
    ) ?? [];
  /** A list by its title; without one, his first (Google's default). */
  const listNamed = async (title?: string) => {
    const all = await lists();
    const l = title ? all.find((x) => x.title === title) : all[0];
    if (l) {
      return l;
    }
    throw new Error(`Google Tasks: no list ${title ?? "at all"}`);
  };
  const listOf = async (id: string) => {
    const [listId] = split(id);
    return (
      (await lists()).find((l) => l.id === listId) ?? {
        id: listId,
        title: "",
      }
    );
  };
  const get = async (id: string) => {
    const r = await gog<{ task?: GoogleTask }>(["get", ...split(id)]);
    if (!r.task) {
      throw new Error(`Google Tasks: no task ${id}`);
    }
    return itemOfTask(await listOf(id), r.task);
  };
  return {
    async add(c) {
      const l = await listNamed(c.list);
      const listId = validPart(l.id, "list id");
      const r = await gog<{ task?: GoogleTask }>([
        "add",
        listId,
        ...taskArgs(c),
      ]);
      if (!r.task) {
        throw new Error("gog tasks add: no task in its answer");
      }
      const id = validPart(r.task.id, "task id");
      let error: string | undefined;
      for (const s of c.subtasks ?? []) {
        await gog(["add", listId, ...taskArgs(s), `--parent=${id}`]).catch(
          (e: Error) => {
            error ??= `partial: subtask: ${e.message}`;
          }
        );
      }
      return { error, id: `${listId}/${id}` };
    },
    can: new Set(["subtasks"]),
    async deleted() {
      const all = await lists();
      const rows = await Promise.all(
        all.map((l) =>
          items(
            l,
            ["--show-deleted", "--show-hidden", "--show-completed"],
            (t) => t.deleted === true
          )
        )
      );
      return rows.flat();
    },
    done: (id) => Promise.resolve().then(() => gog(["done", ...split(id)])),
    async edit(id, f) {
      if (f.subtasks?.length) {
        throw new Error("Google Tasks cannot edit subtasks");
      }
      await gog(["update", ...split(id), ...taskArgs(f)]);
      return { id };
    },
    async info(id) {
      const { completed, dueDate, list, notes, title } = await get(id);
      return { completed, dueDate, id, list, notes, title };
    },
    items: (l, completed) =>
      items(l, completed ? ["--show-completed", "--show-hidden"] : []),
    label: "Google Tasks",
    lists,
    prefix: "gtask",
    remove: (id) =>
      Promise.resolve().then(() => gog(["delete", ...split(id), "--force"])),
    sections: async () => ({}),
    shared: async () => false,
    undone: (id) => Promise.resolve().then(() => gog(["undo", ...split(id)])),
  };
}

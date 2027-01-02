import { gogCall, gogJson } from "../core/gog";
import { execOk } from "../core/proc";
import type { List, ListAccess, TodoItem, TodoListBackend } from "./contract";
import { UnconfirmedAdd } from "./contract";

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
  ...(t.deleted === true && { deleted: true }),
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
const validPart = (
  part: string,
  label: string,
  Failure: new (message: string) => Error = Error
) => {
  if (
    typeof part !== "string" ||
    !part ||
    part.includes("/") ||
    part.startsWith("-")
  ) {
    throw new Failure(`Google Tasks: invalid ${label} ${JSON.stringify(part)}`);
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
const gogAs = (account: string) => async (args: string[], timeout?: number) => {
  const [cmd, opts] = gogCall("tasks", account, args);
  const out = await execOk(cmd, { ...opts, timeout });
  try {
    return out.trim() ? (JSON.parse(out) as unknown) : {};
  } catch (error) {
    if (args[0] === "add") {
      throw new UnconfirmedAdd("Unreadable Google Tasks add response");
    }
    throw error;
  }
};

async function readTaskListsAccess(account: string): Promise<ListAccess> {
  const result = await gogJson<{
    tasklists?: List[];
    nextPageToken?: string;
  }>(
    "tasks",
    account,
    ["lists", "list", "--max=1", "--readonly"],
    undefined,
    2000
  );
  if (!Array.isArray(result.tasklists)) return "unknown";
  const first = result.tasklists[0];
  if (first === undefined)
    return (result.nextPageToken ?? "") === "" ? "no_list" : "unknown";
  validPart(first.id, "list id");
  return "readable";
}

/** The backend for `account`; `run` answers gog's calls (a test passes recorded answers). */
export function google(
  account: string,
  run: (args: string[], timeout?: number) => Promise<unknown> = gogAs(account)
): TodoListBackend {
  const gog = async <T>(args: string[], timeout?: number) =>
    (await run(args, timeout)) as T;
  const pages = async <T extends { id: string }>(
    key: string,
    args: string[]
  ) => {
    const rows: T[] = [];
    const seen = new Set<string>();
    for (let page = ""; !seen.has(page) && seen.size < 1000;) {
      seen.add(page);
      const r = await gog<
        Record<string, T[] | null> & { nextPageToken?: string }
      >([...args, "--max=100", ...(page ? [`--page=${page}`] : [])]);
      const items = r[key] === null ? [] : r[key];
      const next = r.nextPageToken ?? "";
      if (!Array.isArray(items) || typeof next !== "string") {
        throw new TypeError(`Incomplete Google Tasks ${key} page`);
      }
      for (const item of items) {
        validPart(item.id, key === "tasks" ? "task id" : "list id");
        rows.push(item);
      }
      if (!next) {
        return rows;
      }
      page = next;
    }
    throw new Error(
      "Google Tasks repeated a page token or exceeded 1000 pages"
    );
  };
  const lists = () => pages<List>("tasklists", ["lists", "list"]);
  /** A list by its title; without one, his first (Google's default). */
  const listNamed = async (title?: string) => {
    const all = await lists();
    const l =
      title !== undefined && title !== ""
        ? all.find((x) => x.title === title)
        : all[0];
    if (l) {
      return l;
    }
    throw new Error(`Google Tasks: no list ${title ?? "at all"}`);
  };
  return {
    async add(c) {
      const l = await listNamed(c.list);
      const listId = l.id;
      const r = await gog<{ task?: GoogleTask } | null>([
        "add",
        listId,
        ...taskArgs(c),
      ]);
      const id = validPart(r?.task?.id ?? "", "task id", UnconfirmedAdd);
      let error: string | undefined;
      for (const s of c.subtasks ?? []) {
        try {
          await gog(["add", listId, ...taskArgs(s), `--parent=${id}`]);
        } catch (e: unknown) {
          error ??= `partial: subtask: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      return { error, id: `${listId}/${id}`, list: l.title };
    },
    can: new Set(["subtasks"]),
    caption: () => "Google Tasks accepts dates only, without alarms.",
    done: async (id) => await gog(["done", ...split(id)]),
    async edit(id, f) {
      if ((f.subtasks?.length ?? 0) > 0) {
        throw new Error("Google Tasks cannot edit subtasks");
      }
      await gog(["update", ...split(id), ...taskArgs(f)]);
      return { id };
    },
    async info(id, readback) {
      const parts = split(id);
      const { task } = await gog<{ task?: GoogleTask }>(
        ["get", ...parts],
        readback?.timeout
      );
      if (!task) {
        throw new Error(`Google Tasks: no task ${id}`);
      }
      // The write already resolved the list. Read only the saved item, never page through lists again.
      if (readback) {
        if (task.id !== parts[1])
          throw new Error("Google returned a different task");
        return { dueDate: task.due, id };
      }
      const l = (await lists()).find((x) => x.id === parts[0]) ?? {
        id: parts[0],
        title: "",
      };
      const { completed, dueDate, list, notes, title } = itemOfTask(l, task);
      return { completed, dueDate, id, list, notes, title };
    },
    async items(l, completed) {
      const tasks = await pages<GoogleTask>("tasks", [
        "list",
        validPart(l.id, "list id"),
        ...(completed
          ? ["--show-completed", "--show-hidden", "--show-deleted"]
          : []),
      ]);
      return tasks
        .filter((t) => (t.parent ?? "") === "")
        .map((t) => itemOfTask(l, t));
    },
    label: "Google Tasks",
    lists,
    prefix: "gtask",
    readAccess: () => readTaskListsAccess(account),
    readLagMs: 0,
    remove: async (id) => await gog(["delete", ...split(id), "--force"]),
    sections: () => Promise.resolve({}),
    shared: () => Promise.resolve(false),
    undone: async (id) => await gog(["undo", ...split(id)]),
  };
}

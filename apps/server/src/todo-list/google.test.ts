import { expect, test } from "bun:test";

import { gogCall } from "../core/gog";
import { pull } from "./backend";
import { google } from "./google";

/** Builds a Google Tasks backend whose runner validates every call through the real `gogCall` builder. */
function harness(answer: (args: string[]) => unknown) {
  const cmds: string[][] = [];
  const backend = google("owner@example.test", (args) => {
    const [cmd] = gogCall("tasks", "owner@example.test", args);
    cmds.push(cmd);
    return Promise.resolve(answer(args));
  });
  return { backend, cmds };
}

test("Google Tasks rejects malformed and flag-shaped composite task IDs before reaching gogCall", async () => {
  const { backend, cmds } = harness(() => ({ task: { id: "t1", title: "T" } }));
  const badIds = [
    "",
    "noslash",
    "a/b/c",
    "/task1",
    "list1/",
    "/",
    "-list/task1",
    "--force/task1",
    "list1/-task",
    "list1/--account=evil",
  ];
  for (const id of badIds) {
    await expect(backend.done(id)).rejects.toThrow("Google Tasks: invalid");
    await expect(backend.undone(id)).rejects.toThrow("Google Tasks: invalid");
    await expect(backend.remove(id)).rejects.toThrow("Google Tasks: invalid");
    await expect(backend.edit(id, { title: "Updated" })).rejects.toThrow(
      "Google Tasks: invalid"
    );
    await expect(backend.info(id)).rejects.toThrow("Google Tasks: invalid");
  }
  expect(cmds).toEqual([]);
});

test("Google Tasks rejects malformed and flag-shaped standalone list IDs and returned task IDs before gogCall", async () => {
  const badListIds = ["", "-list", "--all", "a/b"];
  for (const id of badListIds) {
    const { backend, cmds } = harness((args) =>
      args[0] === "lists"
        ? { tasklists: [{ id, title: "Home" }] }
        : { tasks: [] }
    );
    await expect(backend.items({ id, title: "Home" }, false)).rejects.toThrow(
      "Google Tasks: invalid list id"
    );
    expect(cmds).toEqual([]);

    await expect(backend.add({ list: "Home", title: "Call" })).rejects.toThrow(
      "Google Tasks: invalid list id"
    );
    // Only `lists list` ran; `add` never reached gogCall.
    expect(cmds).toHaveLength(1);
    expect(cmds[0]?.slice(0, 4)).toEqual(["gog", "tasks", "lists", "list"]);

    await expect(pull(backend)).rejects.toThrow(
      "Google Tasks: invalid list id"
    );
    expect(cmds).toHaveLength(2);
  }

  // A flag-shaped task id returned by `add` is rejected before creating subtasks.
  const { backend, cmds } = harness((args) =>
    args[0] === "lists"
      ? { tasklists: [{ id: "list-1", title: "Home" }] }
      : { task: { id: "-bad-task", title: "Parent" } }
  );
  await expect(
    backend.add({
      list: "Home",
      subtasks: [{ title: "Child" }],
      title: "Parent",
    })
  ).rejects.toThrow("Google Tasks: invalid task id");
  // `lists list` and parent `add` ran; subtask `add` never ran.
  expect(cmds).toHaveLength(2);
});

test("Google Tasks passes valid IDs (including internal hyphens) cleanly through the real gogCall builder without literal '--'", async () => {
  const { backend, cmds } = harness((args) => {
    if (args[0] === "lists") {
      return { tasklists: [{ id: "list-1", title: "Home" }] };
    }
    if (args[0] === "list") {
      return { tasks: [{ id: "task-2", title: "Buy milk" }] };
    }
    if (args[0] === "add") {
      return { task: { id: "task-9", title: "Parent" } };
    }
    if (args[0] === "get") {
      return { task: { id: "task-2", title: "Buy milk" } };
    }
    return {};
  });

  const listed = await backend.items({ id: "list-1", title: "Home" }, false);
  expect(listed.map((i) => i.id)).toEqual(["list-1/task-2"]);

  const added = await backend.add({
    list: "Home",
    subtasks: [{ title: "Step" }],
    title: "Parent",
  });
  expect(added.id).toBe("list-1/task-9");

  await backend.info("list-1/task-2");
  await backend.edit("list-1/task-2", { title: "Updated" });
  await backend.done("list-1/task-2");
  await backend.undone("list-1/task-2");
  await backend.remove("list-1/task-2");

  expect(cmds.length).toBeGreaterThanOrEqual(8);
  for (const cmd of cmds) {
    expect(cmd).not.toContain("--");
  }
});

test("one complete snapshot reads 250 tasks in four calls including lists", async () => {
  const { backend, cmds } = harness((args) => {
    if (args[0] === "lists") {
      return { tasklists: [{ id: "l", title: "Home" }] };
    }
    expect(args).toContain("--show-deleted");
    const page = Number(
      args.find((a) => a.startsWith("--page="))?.split("=")[1] ?? 0
    );
    return {
      nextPageToken: page < 2 ? String(page + 1) : undefined,
      tasks: Array.from({ length: page === 2 ? 50 : 100 }, (_, i) => ({
        id: `${page}-${i}`,
        deleted: i === 0,
        parent: i === 1 ? "p" : undefined,
        status: i === 2 ? "completed" : "needsAction",
      })),
    };
  });
  const { live, deleted } = await pull(backend);
  expect([
    live.length,
    deleted.length,
    live.filter((x) => x.completed).length,
    cmds.length,
  ]).toEqual([244, 3, 3, 4]);
});

test("101 lists, repeated list token and incomplete snapshots", async () => {
  const lists = Array.from({ length: 101 }, (_, i) => ({
    id: String(i),
    title: String(i),
  }));
  const { backend } = harness((args) =>
    args[0] === "lists"
      ? args.includes("--page=more")
        ? { tasklists: lists.slice(100) }
        : { tasklists: lists.slice(0, 100), nextPageToken: "more" }
      : args[1] === "100"
        ? {}
        : { tasks: [] }
  );
  expect(await backend.lists()).toEqual(lists);
  await expect(pull(backend)).rejects.toThrow("Incomplete");
  await expect(
    pull(harness(() => ({ tasklists: [], nextPageToken: "same" })).backend)
  ).rejects.toThrow("repeated");
});

test("an add with no provider identity is uncertain even after a successful command", async () => {
  const { UnconfirmedAdd } = await import("./contract");
  const { backend } = harness((args) =>
    args[0] === "lists" ? { tasklists: [{ id: "l", title: "Home" }] } : {}
  );
  await expect(backend.add({ title: "Ferns" })).rejects.toBeInstanceOf(
    UnconfirmedAdd
  );
});

test("a failed second page never returns the first as a snapshot", async () => {
  const { backend } = harness((args) => {
    if (args[0] === "lists") {
      return { tasklists: [{ id: "l", title: "Home" }] };
    }
    if (args.includes("--page=next")) {
      throw new Error("offline");
    }
    return { tasks: [{ id: "a" }], nextPageToken: "next" };
  });
  await expect(pull(backend)).rejects.toThrow("offline");
});

test("Google Tasks accepts null nextPageToken and null optional task fields", async () => {
  const { backend } = harness((args) =>
    args[0] === "lists"
      ? { nextPageToken: null, tasklists: [{ id: "l", title: "Home" }] }
      : {
          nextPageToken: null,
          tasks: [
            {
              completed: null,
              deleted: null,
              due: null,
              id: "t1",
              notes: null,
              parent: null,
              status: null,
              title: null,
              updated: null,
            },
          ],
        }
  );
  const { live } = await pull(backend);
  expect(live).toEqual([
    {
      allDay: true,
      completed: false,
      dueDate: undefined,
      id: "l/t1",
      list: "Home",
      notes: undefined,
      title: "",
    },
  ]);
});

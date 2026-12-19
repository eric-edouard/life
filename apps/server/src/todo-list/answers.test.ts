import { describe, expect, it, test } from "bun:test";

import { openOf } from "./backend";
import gog from "./gog.json" with { type: "json" };
import type { GoogleTask } from "./google";
import { google, taskArgs, itemOfTask as taskItem } from "./google";
import type { Raw } from "./remctl";
import { itemOf, reminders, unshared } from "./remctl";
import answers from "./remctl.json" with { type: "json" };

// Each backend's answers as Life reads them: remctl's (remctl.json), and gog's (gog.json).

test("a reminder's due is local wall time, as `read_open_todo_items` shows it, and its id a string", () => {
  const r = itemOf((answers.show as Raw[])[0] as Raw);
  expect(openOf(r).due).toBe("2026-10-22 09:00");
  expect(r.id).toBe("412");
});

const UUID = /^[0-9A-F-]{36}$/;

test("an add answers its number and its deep link's id, a list says whether it is shared", () => {
  expect(typeof answers.add.numericId).toBe("number");
  expect(answers.add.id).toMatch(UUID);
  expect(unshared(answers["list-info"])).toBe(true);
});

test("a Google task reads as an item: its list's id in its id, its day only, ticked by its status", () => {
  const [list] = gog.lists.tasklists;
  const [open, , gone] = gog.list.tasks as GoogleTask[];
  const item = taskItem(
    list as { id: string; title: string },
    open as GoogleTask
  );
  expect(item.id).toBe("bGlzdEhvbWU/dGFza0EwMQ");
  expect(openOf(item)).toMatchObject({
    due: "2026-10-22",
    list: "Errands",
    notes: "the blue one",
    title: "Buy a lamp",
  });
  expect(
    taskItem(list as { id: string; title: string }, gone as GoogleTask)
  ).toMatchObject({
    completed: true,
  });
});

test("on Google a missing list is an error, never made", async () => {
  const calls: string[][] = [];
  const b = google("owner@example.test", (args) => {
    calls.push(args);
    return Promise.resolve(args[0] === "lists" ? gog.lists : gog.add);
  });
  await expect(b.add({ list: "Nowhere", title: "x" })).rejects.toThrow(
    "no list Nowhere"
  );
  expect(calls.filter((c) => c[1] === "create")).toEqual([]);
});

test("on Google subtasks work on add, and edit with subtasks fails without updating the parent", async () => {
  const calls: string[][] = [];
  const b = google("owner@example.test", (args) => {
    calls.push(args);
    return Promise.resolve(args[0] === "lists" ? gog.lists : gog.add);
  });
  const added = await b.add({
    subtasks: [{ title: "Step 1" }],
    title: "Parent",
  });
  expect(added.id).toBe("bGlzdEhvbWU/dGFza0EwMQ");
  expect(
    calls.some((c) => c[0] === "add" && c.includes("--parent=dGFza0EwMQ"))
  ).toBe(true);
  const beforeEdit = calls.length;
  await expect(
    b.edit(added.id, { subtasks: [{ title: "Step 2" }], title: "Renamed" })
  ).rejects.toThrow("cannot edit subtasks");
  expect(calls.slice(beforeEdit)).toEqual([]);
});

test("a change's fields go to gog as one value each, a dash kept as a value, null clearing", () => {
  expect(taskArgs({ due: "2026-10-22", notes: "-- n", title: "T" })).toEqual([
    "--title=T",
    "--notes=-- n",
    "--due=2026-10-22",
  ]);
  expect(taskArgs({ due: null, notes: null })).toEqual(["--notes=", "--due="]);
  expect(taskArgs({})).toEqual([]);
});

test("a Reminders id is digits: a string target never reaches remctl's argv as a flag", () => {
  for (const id of ["--all", "12 --force", "list/task"]) {
    expect(() => reminders.done(id)).toThrow("is not a Reminders id");
    expect(() => reminders.remove(id)).toThrow("is not a Reminders id");
  }
});

const TASK_LIST = { id: "L", title: "Home" };
const LAST_TASK_PAGE = 2;
const taskPageOf = (n: number): unknown => ({
  nextPageToken: n < LAST_TASK_PAGE ? `t${n + 1}` : undefined,
  tasks: [
    { id: `open${n}`, title: `open ${n}` },
    { deleted: true, id: `gone${n}`, title: `gone ${n}` },
    { deleted: true, id: `sub${n}`, parent: `gone${n}`, title: "sub" },
  ],
});
/** A Google backend answering each page by its token, refusing to page past a bound. */
const pagedTasksOf = (
  answer: (page: string) => unknown
): { asked: string[]; b: ReturnType<typeof google> } => {
  const asked: string[] = [];
  const b = google("owner@example.test", (args: string[]): Promise<unknown> => {
    if (args[0] === "lists") {
      return Promise.resolve({ tasklists: [TASK_LIST] });
    }
    const page =
      args
        .find((a): boolean => a.startsWith("--page="))
        ?.slice("--page=".length) ?? "";
    asked.push(page);
    return asked.length > LAST_TASK_PAGE * LAST_TASK_PAGE * LAST_TASK_PAGE
      ? Promise.reject(new Error("paged forever"))
      : Promise.resolve(answer(page));
  });
  return { asked, b };
};

describe("google-tasks-bounded-paging", (): void => {
  it("pages give only their kept top-level items", async (): Promise<void> => {
    const paged = pagedTasksOf((page: string): unknown =>
      taskPageOf(page ? Number(page.slice(1)) : 0)
    );
    expect((await paged.b.deleted()).map((i): string => i.id)).toStrictEqual([
      "L/gone0",
      "L/gone1",
      "L/gone2",
    ]);
    expect(paged.asked).toStrictEqual(["", "t1", "t2"]);
    expect(
      (await paged.b.items(TASK_LIST, false)).map((i): string => i.id)
    ).toStrictEqual([
      "L/open0",
      "L/gone0",
      "L/open1",
      "L/gone1",
      "L/open2",
      "L/gone2",
    ]);
  });

  it("a repeated page token throws instead of paging forever", async (): Promise<void> => {
    const looping = pagedTasksOf((): unknown => ({
      nextPageToken: "same",
      tasks: [],
    }));
    await expect(looping.b.items(TASK_LIST, true)).rejects.toThrow(
      "Google Tasks repeated a page token"
    );
    expect(looping.asked).toStrictEqual(["", "same"]);
  });
});

import { expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeWhole } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { TimedOut } from "../../core/proc";
import { setSettings, settings } from "../../core/settings";
import { itemsToReopenOf } from "../../memory/matters/move-ended";
import { LEDGER } from "../../memory/store/memory-paths";
import type { LedgerEntry } from "../../records/ledger-entry";
import { observationOf, unitOf } from "../../test-data/index-history";
import { reminders, unshared } from "../../todo-list/apple-reminders";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { readSettingsView } from "../setup/settings-view";
import {
  AutoAdded,
  autoAddedFrom,
  autoAddTodoItem,
  setAutoAdd,
  autoAddRefusal,
  changeAskedTodoItem,
  changeMatterTodoItems,
  changeTodoItem,
  duplicateOf,
  entryId,
  requested,
  UNSETTLED_ADD_HOLD_MS,
  unsettledAddOf,
} from "./change-todo-item";

test("an add repeats an open to-do item with the same title, whatever the case and accents; nothing else is a duplicate", () => {
  const add = { kind: "add", title: "Dîner avec Gaston" } as const;
  const open = [
    { completed: false, target: "reminder:9", title: " dîner AVEC gaston" },
  ];
  expect(duplicateOf(add, open)).toBe("reminder:9");
  expect(
    duplicateOf({ ...add, title: "Dîner avec Jérôme" }, open)
  ).toBeUndefined();
  expect(duplicateOf({ ...add, kind: "edit" }, open)).toBeUndefined();
});

test("the same words asking for the same thing get the same id, whatever the case and accents", () => {
  const id = entryId("job:1@t", "add", "Appeler le plombier");
  expect(entryId("job:1@t", "add", "  appelér le PLOMBIER ")).toBe(id);
  expect(entryId("job:2@t", "add", "Appeler le plombier")).not.toBe(id);
});

test("two requests the same day for the same edit both change the list: each has a ref of its own", () => {
  const id = (at: string) =>
    entryId(requested("session", "rename it", at).ref, "edit", "Same title");
  expect(id("2026-10-19T09:00:00.000Z")).not.toBe(
    id("2026-10-19T15:00:00.000Z")
  );
});

/** A ledger line of an add (the auto-add permission's when `ref` is an observation) or a remove. */
const line = (
  kind: "add" | "edit" | "remove" | "auto_add",
  target: string,
  ref: string,
  at = "2026-10-21T10:00:00.000Z"
): LedgerEntry => ({
  // As `changeTodoItem` writes them: a removal leaves `deleted`, and each line has its own id.
  after: kind === "remove" ? { deleted: true } : {},
  at,
  id: entryId(ref, kind, target),
  instruction: { at, quote: "q", ref },
  kind,
  result: "ok",
  schemaVersion: 1,
  target,
  via: "connector",
  why: "",
});
const NOW = "2026-10-21T12:00:00.000Z";
/** His yes, said in a Claude session before everything else here. */
const yes = {
  ...line("auto_add", "auto_add", "session:x", "2026-10-01T10:00:00.000Z"),
  after: { on: true },
};
const mine = {
  actions: [yes],
  list: { shared: false, sharees: [] },
  mine: true,
  now: NOW,
  o: {
    importance: 3,
    source: { channel: "voice" as const, ref: "job:3@2026-10-21T09:00:00Z" },
    type: "to_do" as const,
  },
  state: "active",
};

test("the auto-add permission adds his own current importance-3 to-do from a turn the voice server credits to him, on a list nobody shares", () => {
  expect(autoAddRefusal(mine)).toBeUndefined();
  expect(
    autoAddRefusal({ ...mine, o: { ...mine.o, type: "promise" } })
  ).toBeUndefined();
});

test("the auto-add permission refuses a chat or mail observation, another speaker's or an unnamed turn, and anything not current, salient, a to-do or promise", () => {
  for (const channel of ["whatsapp", "mail"] as const) {
    expect(
      autoAddRefusal({
        ...mine,
        o: { ...mine.o, source: { channel, ref: "m1" } },
      })
    ).toContain("the voice server credits to his voice");
  }
  // Re-read when it is applied: someone else's turn, or one the voice server no longer names him on.
  expect(autoAddRefusal({ ...mine, mine: false })).toContain("his voice");
  expect(autoAddRefusal({ ...mine, state: "retired" })).toContain(
    "not current"
  );
  expect(
    autoAddRefusal({ ...mine, o: { ...mine.o, importance: 2 } })
  ).toContain("importance");
  expect(autoAddRefusal({ ...mine, o: { ...mine.o, type: "idea" } })).toContain(
    "promises"
  );
});

test("the auto-add permission stops a flood at 20 in his day; yesterday's don't count", () => {
  const twenty = Array.from({ length: 20 }, (_, n) =>
    line("add", `reminder:${n}`, `obs_${String(n).padStart(12, "0")}`)
  );
  expect(
    autoAddRefusal({ ...mine, actions: [yes, ...twenty.slice(1)] })
  ).toBeUndefined();
  expect(autoAddRefusal({ ...mine, actions: [yes, ...twenty] })).toContain(
    "20 today"
  );
  const yesterday = twenty.map((a) => ({
    ...a,
    at: "2026-10-20T10:00:00.000Z",
  }));
  expect(
    autoAddRefusal({ ...mine, actions: [yes, ...yesterday] })
  ).toBeUndefined();
  // His own asks are not the auto-add permission's.
  const asked = twenty.map((a) => line("add", a.target, "connector:x"));
  expect(autoAddRefusal({ ...mine, actions: [yes, ...asked] })).toBeUndefined();
});

test("the auto-add permission is off once he removed a to-do item it added; removing one of his own asks leaves it on", () => {
  const made = line(
    "add",
    "reminder:7",
    "obs_000000000007",
    "2026-10-19T10:00:00.000Z"
  );
  const undo = line("remove", "reminder:7", "connector:y");
  expect(autoAddRefusal({ ...mine, actions: [yes, made, undo] })).toContain(
    "off"
  );
  // Moved to another list first (a new id), then removed: still his undo.
  const moved = {
    ...line("edit", "reminder:9", "connector:z"),
    before: { id: 7 },
  };
  expect(
    autoAddRefusal({
      ...mine,
      actions: [yes, made, moved, line("remove", "reminder:9", "connector:y")],
    })
  ).toContain("off");
  const own = line("add", "reminder:8", "connector:x");
  expect(
    autoAddRefusal({
      ...mine,
      actions: [yes, made, own, line("remove", "reminder:8", "connector:y")],
    })
  ).toBeUndefined();
});

test("the auto-add permission is off until his words in a session turn it on, off again on his no; a yes after an undo turns it back on", () => {
  const no = { ...yes, after: { on: false }, at: "2026-10-02T10:00:00.000Z" };
  expect(autoAddRefusal({ ...mine, actions: [] })).toContain("his own words");
  expect(autoAddRefusal({ ...mine, actions: [yes, no] })).toContain(
    "his own words"
  );
  const made = line(
    "add",
    "reminder:7",
    "obs_000000000007",
    "2026-10-03T10:00:00.000Z"
  );
  const undo = line(
    "remove",
    "reminder:7",
    "connector:y",
    "2026-10-04T10:00:00.000Z"
  );
  const again = { ...yes, at: "2026-10-05T10:00:00.000Z" };
  expect(autoAddRefusal({ ...mine, actions: [yes, made, undo] })).toContain(
    "undid"
  );
  expect(
    autoAddRefusal({ ...mine, actions: [yes, made, undo, again] })
  ).toBeUndefined();
});

test("the auto-add permission refuses a shared list, and fails closed when Reminders does not say", () => {
  expect(unshared({ shared: false, sharees: [] })).toBe(true);
  expect(unshared({ shared: true, sharees: [{ name: "A" }] })).toBe(false);
  expect(unshared({ sharees: [{ name: "A" }] })).toBe(false);
  expect(unshared({})).toBe(false);
});

test("the same observation twice adds once: its standing add comes back, a failed one is tried again", () => {
  const made = line("add", "reminder:7", "obs_000000000007");
  expect(autoAddedFrom([made], "obs_000000000007")).toBe(made);
  expect(
    autoAddedFrom([{ ...made, result: "failed" }], "obs_000000000007")
  ).toBeUndefined();
  expect(autoAddedFrom([made], "obs_000000000008")).toBeUndefined();
});

test("the auto-add permission sets an add's title, named list, due and section only: no notes, link, subtasks or recurrence under its authority", () => {
  const add = { kind: "add", list: "Personal", title: "Call the plumber" };
  expect(AutoAdded.safeParse({ ...add, due: "2026-10-22" }).success).toBe(true);
  for (const bad of [
    { ...add, notes: "x" },
    { ...add, prompt: "x" },
    { ...add, recurrence: "daily" },
    { ...add, kind: "remove", target: 1 },
    { kind: "add", title: "no list" },
  ]) {
    expect(AutoAdded.safeParse(bad).success).toBe(false);
  }
});

test("with the to-do list off, a change is refused before anything is recorded", async () => {
  const on = settings().todoList;
  const ledger = () =>
    existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  const before = ledger();
  setSettings({ todoList: null });
  try {
    await expect(
      changeAskedTodoItem(
        { kind: "add", said: "add milk", title: "Milk", why: "a test" },
        "session"
      )
    ).rejects.toThrow("To-do list is off");
    expect(ledger()).toBe(before);
  } finally {
    setSettings({ todoList: on });
  }
});

// life#2681 review: his Reopen of a matter with nothing ticked threw "To-do list is off" while his list app was off.
test("reopen-nothing-ticked-list-off: a matter change with no item to change asks nothing of the list app, even one turned off", async () => {
  const on = settings().todoList;
  setSettings({ todoList: null });
  try {
    expect(
      await changeMatterTodoItems(
        ["entry_00000000dead"],
        "Not done yet.",
        "undone"
      )
    ).toEqual([]);
    expect(await changeMatterTodoItems([], "Undo.", "restore")).toEqual([]);
  } finally {
    setSettings({ todoList: on });
  }
});

test("a matter's to-do items are ticked only when they are all this install's list app's: one of another, and none is", async () => {
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendFileSync(
    LEDGER,
    `${JSON.stringify({ after: { title: "Call the plumber" }, at: "2026-11-10T10:00:00.000Z", id: "entry_00000000feed", kind: "add", result: "ok", schemaVersion: 1, target: "gtasks:abc", via: "session", why: "he asked" })}\n`
  );
  const written = readFileSync(LEDGER, "utf-8");
  await expect(
    changeMatterTodoItems(["entry_00000000feed"], "It is done.", "done")
  ).rejects.toThrow("isn't an item of");
  expect(readFileSync(LEDGER, "utf-8")).toBe(written);
  writeWhole(LEDGER, before);
});

// A review of 20 Nov 2026: a tick the list app refused came back as a `failed` ledger line, so his `ends` answer wrote
// its `ended` line with no error and the matter read as done.
test("a tick the list app refused is no tick: the ticks throw with its error, so his word never reads as done", async () => {
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendFileSync(
    LEDGER,
    `${JSON.stringify({ after: { title: "Call the plumber" }, at: "2026-11-10T10:00:00.000Z", id: "entry_00000000beef", kind: "add", result: "ok", schemaVersion: 1, target: "reminder:41", via: "session", why: "he asked" })}\n`
  );
  const refused = spyOn(reminders, "info").mockRejectedValue(
    new Error("reminders: no such reminder")
  );
  // The failed change's report to him is not this test's: kept out of the state other tests read.
  const reported = spyOn(
    await import("../outputs/report"),
    "sendReport"
  ).mockResolvedValue(null);
  try {
    await expect(
      changeMatterTodoItems(["entry_00000000beef"], "It is done.", "done")
    ).rejects.toThrow(
      "Not done: Call the plumber: reminders: no such reminder"
    );
    // His own tap, with no agent to own the failure: he hears of it.
    expect(reported).toHaveBeenCalledTimes(1);
  } finally {
    refused.mockRestore();
    reported.mockRestore();
    writeWhole(LEDGER, before);
  }
});

test("lost-item-done-tap: his Done or Drop on an item his list no longer has asks nothing of the list app, and its Undo goes on", async () => {
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  mkdirSync(dirname(LEDGER), { recursive: true });
  const key = "entry_00000000cafe";
  const line = {
    after: { title: "Pay the plumber" },
    at: "2026-11-10T10:00:00.000Z",
    id: key,
    kind: "add",
    result: "ok",
    schemaVersion: 1,
    target: "reminder:42",
    via: "session",
    why: "he asked",
  } as const;
  const lost = {
    ...line,
    after: { lost: true },
    at: "2026-11-11T10:00:00.000Z",
    id: "entry_00000000caff",
    kind: "edit",
    via: "todo_list",
  } as const;
  const written = `${before}${JSON.stringify(line)}\n${JSON.stringify(lost)}\n`;
  writeWhole(LEDGER, written);
  const asked = spyOn(reminders, "info").mockRejectedValue(
    new Error("reminders: no such reminder")
  );
  try {
    expect(await changeMatterTodoItems([key], "It is done.", "done")).toEqual(
      []
    );
    expect(await changeMatterTodoItems([key], "Drop it.", "remove")).toEqual(
      []
    );
    expect(asked).not.toHaveBeenCalled();
    expect(readFileSync(LEDGER, "utf-8")).toBe(written);
    expect(
      itemsToReopenOf(
        {
          at: "2026-11-12T10:00:00.000Z",
          items: [key],
          kind: "move-ended",
          matter: "matter_00000000cafe",
          ref: "move:entry_00000000cafe",
          schemaVersion: 1,
          steps: [key],
          title: "Pay the plumber",
        },
        todoItemsOf([line, lost]),
        () => true,
        "reminder"
      )
    ).toEqual({ keys: [] });
  } finally {
    asked.mockRestore();
    writeWhole(LEDGER, before);
  }
});

test("Google Tasks refuses edit with subtasks via changeTodoItem before touching gog or recording anything", async () => {
  const on = settings().todoList;
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  setSettings({
    todoList: { account: "owner@example.test", backend: "google" },
  });
  try {
    await expect(
      changeAskedTodoItem(
        {
          kind: "edit",
          said: "add a step to the lamp task",
          subtasks: [{ title: "Measure shade" }],
          target: "list1/task1",
          title: "Buy a lamp",
          why: "a test",
        },
        "session"
      )
    ).rejects.toThrow("Google Tasks cannot do this (no subtasksOnEdit)");
    expect(existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "").toBe(
      before
    );
  } finally {
    setSettings({ todoList: on });
    writeWhole(LEDGER, before);
  }
});

test("concurrent changeTodoItem adds with the same title serialize to one backend write and one duplicate", async () => {
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  let writes = 0;
  const added = spyOn(reminders, "add").mockImplementation(async () => {
    writes += 1;
    await Bun.sleep(40);
    return { id: String(800 + writes) };
  });
  try {
    const title = "Buy paint for hallway";
    const [first, second] = await Promise.all([
      changeTodoItem({
        change: { kind: "add", title },
        instruction: requested("session", "buy paint", "2026-11-20T10:00:00Z"),
        via: "session",
        why: "first request",
      }),
      changeTodoItem({
        change: { kind: "add", title },
        instruction: requested(
          "connector",
          "buy paint",
          "2026-11-20T10:00:01Z"
        ),
        via: "connector",
        why: "second request",
      }),
    ]);
    expect(writes).toBe(1);
    expect([first.result, second.result].toSorted()).toEqual([
      "duplicate",
      "ok",
    ]);
    const dup = first.result === "duplicate" ? first : second;
    expect(dup.target).toBe("reminder:801");

    // Holding todo-change.lock externally blocks a third add until released, so cross-process writes see the ledger.
    const lockPath = join(LIFE_STATE_DIR, "todo-change.lock");
    mkdirSync(dirname(lockPath), { recursive: true });
    const owner = takeOwned(lockPath);
    if (owner === null || owner === "") {
      throw new Error("could not take todo-change.lock");
    }
    let third: Promise<LedgerEntry>;
    try {
      let settled = false;
      third = changeTodoItem({
        change: { kind: "add", title: "Order new hinges" },
        instruction: requested(
          "session",
          "order hinges",
          "2026-11-20T10:05:00Z"
        ),
        via: "session",
        why: "blocked while external lock held",
      }).then((res) => {
        settled = true;
        return res;
      });
      await Bun.sleep(70);
      expect(settled).toBe(false);
      // Simulate another process having added the same item to LEDGER before releasing the lock.
      mkdirSync(dirname(LEDGER), { recursive: true });
      appendFileSync(
        LEDGER,
        `${JSON.stringify({
          after: { id: "901", title: "Order new hinges" },
          at: "2026-11-20T10:05:00.500Z",
          id: "entry_00000000c0de",
          kind: "add",
          result: "ok",
          schemaVersion: 1,
          target: "reminder:901",
          via: "connector",
          why: "other process",
        })}\n`
      );
    } finally {
      releasePath(lockPath, owner);
    }
    const thirdResult = await third;
    expect(writes).toBe(1);
    expect(thirdResult.result).toBe("duplicate");
    expect(thirdResult.target).toBe("reminder:901");
  } finally {
    added.mockRestore();
    writeWhole(LEDGER, before);
  }
});

/** The ledger as it is, the report spied, and both put back after `body`. */
async function withLedgerAndReport(
  body: (reported: ReturnType<typeof spyOn>) => Promise<void>
) {
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";
  const reported = spyOn(
    await import("../outputs/report"),
    "sendReport"
  ).mockResolvedValue(null);
  try {
    await body(reported);
  } finally {
    reported.mockRestore();
    writeWhole(LEDGER, before);
  }
}
const ledgerNow = () =>
  existsSync(LEDGER) ? readFileSync(LEDGER, "utf-8") : "";

// Audit 07 #1: a done with no target reached the backend, was recorded failed and mailed him "do it by hand".
test("a change that names no item (all but add) is refused as the caller's mistake: nothing recorded, nothing mailed", async () => {
  await withLedgerAndReport(async (reported) => {
    const before = ledgerNow();
    for (const kind of ["done", "undone", "remove", "edit"] as const) {
      await expect(
        changeAskedTodoItem(
          { kind, said: "tick call Noa", title: "Call Noa", why: "a test" },
          "connector"
        )
      ).rejects.toThrow(`a ${kind} needs the to-do item's id`);
    }
    expect(ledgerNow()).toBe(before);
    expect(reported).not.toHaveBeenCalled();
  });
});

// Audit 07 #5: the asking agent gets the failure as its answer; he is not mailed for it.
test("a failed change an agent or session asked for comes back to it, recorded failed, and mails him nothing", async () => {
  await withLedgerAndReport(async (reported) => {
    const added = spyOn(reminders, "add").mockRejectedValue(
      new Error("reminders create: made-up refusal")
    );
    try {
      const done = await changeAskedTodoItem(
        { kind: "add", said: "add buy stamps", title: "Buy stamps", why: "t" },
        "connector"
      );
      expect(done.result).toBe("failed");
      expect(reported).not.toHaveBeenCalled();
    } finally {
      added.mockRestore();
    }
  });
});

// Audit 07 #3: a timed-out add was recorded failed and mailed him; a retry (a new ref) added it twice.
test("an add the list app never answered may have happened: it stays an intent, mails nothing, and holds a re-add of its title", async () => {
  await withLedgerAndReport(async (reported) => {
    let calls = 0;
    const added = spyOn(reminders, "add").mockImplementation(() => {
      calls += 1;
      return Promise.reject(
        new TimedOut("reminders create: no answer within a minute")
      );
    });
    try {
      const ask = (at: string) =>
        changeTodoItem({
          change: { kind: "add", title: "Water the ferns" },
          instruction: requested("connector", "water the ferns", at),
          via: "connector",
          why: "a test",
        });
      await expect(ask(new Date().toISOString())).rejects.toThrow(
        "may have happened"
      );
      const lines = ledgerNow().trim().split("\n");
      expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({
        result: "intent",
        target: "reminder:new",
      });
      // Another request (its own ref) for the same title, the same case: held, the list app not asked again.
      await expect(
        ask(new Date(Date.now() + 1000).toISOString())
      ).rejects.toThrow("may already be on the list");
      expect(calls).toBe(1);
      expect(reported).not.toHaveBeenCalled();
    } finally {
      added.mockRestore();
    }
  });
});

test("an unsettled add holds only its own title, only until an outcome line or the hold ends", () => {
  const at = "2026-12-19T10:00:00.000Z";
  const intent = {
    ...line("add", "reminder:new", "connector:x", at),
    after: { title: "Water the ferns" },
    result: "intent" as const,
  };
  const soon = "2026-12-19T10:10:00.000Z";
  expect(unsettledAddOf([intent], " water THE ferns", soon)).toBe(intent);
  expect(unsettledAddOf([intent], "Feed the cat", soon)).toBeUndefined();
  expect(
    unsettledAddOf(
      [intent, { ...intent, result: "failed" }],
      "Water the ferns",
      soon
    )
  ).toBeUndefined();
  expect(
    unsettledAddOf(
      [intent],
      "Water the ferns",
      new Date(Date.parse(at) + UNSETTLED_ADD_HOLD_MS).toISOString()
    )
  ).toBeUndefined();
});

test("non-Latin to-do titles (Thai, etc.) are not refused as duplicates of each other, while exact repeats are (#4965)", () => {
  const open = [{ target: "reminder:1", title: "ซื้อนม" }];
  expect(duplicateOf({ kind: "add", title: "โทรหาหมอ" }, open)).toBeUndefined();
  expect(duplicateOf({ kind: "add", title: "ซื้อนม" }, open)).toBe("reminder:1");
  const at = "2026-12-19T10:00:00.000Z";
  const intent = {
    ...line("add", "reminder:new", "connector:thai", at),
    after: { title: "ซื้อนม" },
    result: "intent" as const,
  };
  expect(
    unsettledAddOf([intent], "โทรหาหมอ", "2026-12-19T10:05:00.000Z")
  ).toBeUndefined();
  expect(unsettledAddOf([intent], "ซื้อนม", "2026-12-19T10:05:00.000Z")).toBe(
    intent
  );
  // Two different Thai titles requested in the same ref must not share an entry id; Latin ids stay unchanged.
  expect(entryId("session:1", "add", "ซื้อนม")).not.toBe(
    entryId("session:1", "add", "โทรหาหมอ")
  );
  expect(entryId("session:1", "add", "Call Noa")).toBe(
    entryId("session:1", "add", "call noa!")
  );
});

for (const prefix of ["reminder", "gtask"]) {
  test(`${prefix}: an unanswered automatic add suspends its grant without losing its day or observation`, () => {
    const ref = "obs_000000000009";
    const intent = {
      ...line("add", `${prefix}:new`, ref),
      result: "intent" as const,
      after: { title: "Water" },
    };
    const manual = {
      ...line("add", `${prefix}:4`, "session:m"),
      after: intent.after,
    };
    const tomorrow = "2026-10-22T12:00:00.000Z";
    // The other 19 of his day, so one more is the last.
    const others = Array.from({ length: 19 }, (_, n) =>
      line("add", `${prefix}:o${n}`, `obs_1${String(n).padStart(11, "0")}`)
    );
    const status = (actions: LedgerEntry[], now = NOW, today = others) =>
      autoAddRefusal({ ...mine, actions: [...today, ...actions], now });
    for (const actions of [
      [yes, intent],
      [yes, intent, manual],
    ]) {
      expect(status(actions, tomorrow)).toContain("confirm");
      const again = [...actions, { ...yes, at: NOW }];
      expect(status(again)).toContain("20 today");
      expect(status(again, NOW, others.slice(1))).toBeUndefined();
      expect(status(again, tomorrow)).toBeUndefined();
      expect(autoAddedFrom(again, ref)).toBe(intent);
      expect(autoAddedFrom(again, "obs_000000000010")).toBeUndefined();
      const failed = [...actions, { ...intent, result: "failed" as const }];
      expect(status(failed)).toBeUndefined();
      expect(autoAddedFrom(failed, ref)).toBeUndefined();
      const ok = {
        ...intent,
        result: "ok" as const,
        target: `${prefix}:8`,
        at: tomorrow,
      };
      expect(status([...actions, ok], tomorrow)).toBeUndefined();
      expect(
        status(
          [...actions, ok, line("remove", ok.target, "session:r", tomorrow)],
          tomorrow
        )
      ).toContain("undid");
    }
  });
}

for (const landed of [true, false]) {
  test(`timeout ${landed ? "after" : "before"} creation leaves only automatic adds paused`, async () => {
    await withLedgerAndReport(async () => {
      const items: string[] = [];
      const add = spyOn(reminders, "add").mockImplementation((c) => {
        if (c.title === "Ferns") {
          if (landed) {
            items.push(c.title);
          }
          throw new TimedOut("lost response");
        }
        items.push(c.title);
        return Promise.resolve({ id: String(4000 + items.length) });
      });
      const shared = spyOn(reminders, "shared").mockResolvedValue(false);
      const voice = spyOn(
        await import("../../voice-server/voice-store"),
        "withStore"
      ).mockResolvedValue(true);
      const auto = (n: number, title: string) =>
        autoAddTodoItem(
          {
            observation: observationOf(unitOf(n, "2026-10-21"), n, mine.o),
            status: { state: "active" },
          },
          { kind: "add", list: "Home", title }
        );
      try {
        await setAutoAdd(true, "allow automatic adds");
        await expect(auto(451, "Ferns")).rejects.toThrow("may have happened");
        const status = await readSettingsView({ key: "autoAdd" });
        expect(status.settings[0]?.value).toBe(false);
        expect(status.settings[0]?.caption).toContain("confirm");
        await expect(auto(452, "Flowers")).rejects.toThrow("confirm");
        await changeAskedTodoItem(
          { kind: "add", title: "Manual", said: "Add manual", why: "test" },
          "session"
        );
        await setAutoAdd(true, "allow new automatic adds");
        await expect(auto(451, "Changed title")).rejects.toThrow(
          "may have happened"
        );
        expect((await auto(452, "Flowers")).result).toBe("ok");
        expect(items).toEqual([
          ...(landed ? ["Ferns"] : []),
          "Manual",
          "Flowers",
        ]);
      } finally {
        add.mockRestore();
        shared.mockRestore();
        voice.mockRestore();
      }
    });
  });
}

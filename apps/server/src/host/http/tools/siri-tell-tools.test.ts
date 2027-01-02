import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import { writeWhole } from "../../../core/files";
import { setSettings, settings } from "../../../core/settings";
import { LEDGER } from "../../../memory/store/memory-paths";
import { TOLD_LIFE } from "../../../memory/units/told-life";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { reminders } from "../../../todo-list/apple-reminders";

// What his phone sends once he confirmed the words Siri gave (`SiriLife`, Kit): the two writes, with no model between.

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const response: {
    json: { result: { isError: boolean; content: [{ text: string }] } };
  } = await rpc(bearer, "tools/call", { arguments: args, name });
  const json = response.json;
  expect(json.result.isError).toBe(false);
  return String(json.result.content[0].text);
};
const textOf = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8") : "";
const before = { ledger: textOf(LEDGER), told: textOf(TOLD_LIFE) };
const { todoList } = settings();

afterEach(() => {
  writeWhole(LEDGER, before.ledger);
  writeWhole(TOLD_LIFE, before.told);
  setSettings({ todoList });
});

test("his words are kept exactly as he confirmed them", async () => {
  const said = "The boiler code is under the sink";
  const kept = await call(await his(), "save_owner_words_to_memory", { said });
  expectWire("save_owner_words_to_memory", JSON.stringify(kept));
  expect(JSON.parse(textOf(TOLD_LIFE).trim().split("\n").at(-1) ?? "")).toEqual(
    expect.objectContaining({ said })
  );
});

test("a reminder is added once; the same title again changes nothing and says so", async () => {
  setSettings({ todoList: { backend: "reminders" } });
  const info = spyOn(reminders, "info").mockResolvedValue({
    list: "Home",
    dueDate: "2026-12-18",
  });
  const added = spyOn(reminders, "add").mockResolvedValue({ id: "801" });
  try {
    const reminder = {
      due: "2026-12-18",
      kind: "add",
      said: "Water the ferns, Fri 18 Dec",
      title: "Water the ferns",
    };
    const bearer = await his();
    const first = await call(bearer, "change_todo_item", reminder);
    expectWire("change_todo_item_added", JSON.stringify(first));
    const again = await call(bearer, "change_todo_item", reminder);
    expectWire("change_todo_item_duplicate", JSON.stringify(again));
    // A client reads `result`, never the line's words (ios-state audit #3).
    const TodoResult = z.object({ result: z.string() });
    expect([
      TodoResult.parse(JSON.parse(first)).result,
      TodoResult.parse(JSON.parse(again)).result,
    ]).toEqual(["ok", "duplicate"]);
    expect(added).toHaveBeenCalledTimes(1);
    expect(added.mock.calls[0]?.[0]).toMatchObject({
      due: "2026-12-18",
      title: "Water the ferns",
    });
  } finally {
    info.mockRestore();
    added.mockRestore();
  }
});

test("a duplicate with a new time sets no alarm. An edit with an existing alarm confirms only the due time", async () => {
  setSettings({ todoList: { backend: "reminders" } });
  const add = spyOn(reminders, "add").mockResolvedValue({ id: "802" });
  const edit = spyOn(reminders, "edit").mockResolvedValue({ id: "802" });
  const info = spyOn(reminders, "info").mockResolvedValue({
    id: 802,
    title: "Feed the fish",
    alarms: 1,
    list: "Home",
    dueDate: "2027-01-02T12:15:00",
  });
  try {
    const bearer = await his();
    const request = {
      title: "Feed the fish",
      said: "Feed the fish",
      kind: "add",
    };
    await call(bearer, "change_todo_item", request);
    const timed = { ...request, due: "2027-01-02 12:15" };
    expect(
      JSON.parse(await call(bearer, "change_todo_item", timed))
    ).toMatchObject({ result: "duplicate" });
    expect(add).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();
    const changed = await call(bearer, "change_todo_item", {
      ...timed,
      kind: "edit",
      target: 802,
    });
    expect(changed).toContain("Home · due 2027-01-02 12:15");
    expect(changed).toContain("alarm time unverified");
    expect(edit).toHaveBeenCalledTimes(1);
  } finally {
    add.mockRestore();
    edit.mockRestore();
    info.mockRestore();
  }
});

test("nonexistent and repeated wall times fail before a write, and a failed readback leaves the lock free", async () => {
  setSettings({ todoList: { backend: "reminders" } });
  const zone = spyOn(
    await import("../../../todo-list/backend"),
    "reminderZone"
  ).mockReturnValue("Europe/Paris");
  const add = spyOn(reminders, "add").mockResolvedValue({ id: "803" });
  const info = spyOn(reminders, "info").mockRejectedValue(
    new Error("access denied")
  );
  try {
    const bearer = await his();
    const args = {
      title: "Visit the park",
      said: "Visit the park",
      kind: "add",
    };
    for (const due of ["2027-03-28 02:15", "2027-10-31 02:15"]) {
      const response = await rpc(bearer, "tools/call", {
        name: "change_todo_item",
        arguments: { ...args, due },
      });
      expect(response.json).toMatchObject({ result: { isError: true } });
      expect(JSON.stringify(response.json)).toContain("Europe/Paris");
    }
    expect(add).not.toHaveBeenCalled();
    const saved = await call(bearer, "change_todo_item", {
      ...args,
      due: "2027-10-31 03:15",
    });
    expect(saved).toContain("Check the saved date and alarm");
    expect(info).toHaveBeenCalledWith("803", { timeout: 2000 });
    expect(
      JSON.parse(await call(bearer, "change_todo_item", args))
    ).toMatchObject({ result: "duplicate" });
    expect(add).toHaveBeenCalledTimes(1);
  } finally {
    zone.mockRestore();
    add.mockRestore();
    info.mockRestore();
  }
});

test("the connector describes the selected list, refuses time loss, and reads back a Google day", async () => {
  const exec = spyOn(
    await import("../../../core/proc"),
    "execOk"
  ).mockImplementation((cmd) => {
    if (cmd[1] !== "tasks") throw new Error("unexpected command");
    return Promise.resolve(
      JSON.stringify(
        cmd[2] === "lists"
          ? { tasklists: [{ id: "l", title: "Home" }] }
          : { task: { id: "t", due: "2027-01-03T00:00:00Z" } }
      )
    );
  });
  try {
    const bearer = await his();
    const description = async () => {
      const result: {
        json: { result: { tools: { name: string; description: string }[] } };
      } = await rpc(bearer, "tools/list");
      return result.json.result.tools.find((t) => t.name === "change_todo_item")
        ?.description;
    };
    setSettings({ todoList: { backend: "reminders" } });
    expect(await description()).toContain("timed alarms");
    setSettings({
      todoList: { backend: "google", account: "test@example.test" },
    });
    expect(await description()).toContain("dates only");
    const args = {
      title: "Water the plants",
      said: "Water the plants",
      kind: "add",
    };
    const response = await rpc(bearer, "tools/call", {
      name: "change_todo_item",
      arguments: { ...args, due: "2027-01-03 12:00" },
    });
    expect(response.json).toMatchObject({ result: { isError: true } });
    expect(exec).not.toHaveBeenCalled();
    expect(
      await call(bearer, "change_todo_item", { ...args, due: "2027-01-03" })
    ).toContain("Google Tasks · Home · due 2027-01-03 (date only)");
    expect(exec.mock.calls.map((c) => c[0][2])).toEqual([
      "lists",
      "add",
      "get",
    ]);
    setSettings({ todoList: null });
    expect(await description()).toBeUndefined();
  } finally {
    exec.mockRestore();
  }
});

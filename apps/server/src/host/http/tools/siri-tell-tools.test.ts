import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { writeWhole } from "../../../core/files";
import { setSettings, settings } from "../../../core/settings";
import { LEDGER } from "../../../memory/store/memory-paths";
import { TOLD_LIFE } from "../../../memory/units/told-life";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { reminders } from "../../../todo-list/remctl";

// What his phone sends once he confirmed the words Siri gave (`SiriLife`, Kit): the two writes, with no model between.

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const { json } = await rpc(bearer, "tools/call", { arguments: args, name });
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
    expect([JSON.parse(first).result, JSON.parse(again).result]).toEqual([
      "ok",
      "duplicate",
    ]);
    expect(added).toHaveBeenCalledTimes(1);
    expect(added.mock.calls[0]?.[0]).toMatchObject({
      due: "2026-12-18",
      title: "Water the ferns",
    });
  } finally {
    added.mockRestore();
  }
});

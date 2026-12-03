import { afterEach, expect, test } from "bun:test";
import { startRun } from "../apify/backend";
import { changeTodoItem } from "./change-todo-item";
import { sendOnAnswer } from "../memory/decision-send";
import { sendDraft } from "../memory/draft-send";
import { refuseOutwardInCopy } from "../core/replay";

const refused = /refused in a measured copy/;

afterEach(() => {
  delete process.env.LIFE_NOW;
});

test("an outward act is refused in a measured copy, before it reads anything", async () => {
  expect(() => refuseOutwardInCopy("a send")).not.toThrow();
  process.env.LIFE_NOW = "2026-11-20T08:00:00.000Z";
  expect(() => refuseOutwardInCopy("a send")).toThrow(refused);
  const nothing = {} as never;
  await expect(
    sendDraft(nothing, "txn", { since: new Date(0) })
  ).rejects.toThrow(refused);
  await expect(sendOnAnswer(nothing, { deliver: sendDraft })).rejects.toThrow(
    refused
  );
  await expect(changeTodoItem({ change: {} } as never)).rejects.toThrow(
    refused
  );
  await expect(startRun("a~b", {}, 1)).rejects.toThrow(refused);
});

import { afterEach, expect, test } from "bun:test";
import { startRun } from "../../apify/backend";
import { refuseOutwardInCopy } from "../../core/replay";
import { cursorAt } from "../../memory/asks/draft";
import { sendDraft } from "../../memory/owner-requests/draft-send";
import { sendOnAnswer } from "../../memory/owner-requests/owner-request-send";
import { writeVoiceServer } from "../../sources/voice-server/voice-server-call";
import { changeTodoItem } from "./change-todo-item";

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
    sendDraft(nothing, "txn", { since: cursorAt(new Date(0)) })
  ).rejects.toThrow(refused);
  await expect(sendOnAnswer(nothing, { deliver: sendDraft })).rejects.toThrow(
    refused
  );
  await expect(changeTodoItem({ change: {} } as never)).rejects.toThrow(
    refused
  );
  await expect(startRun("a~b", {}, 1)).rejects.toThrow(refused);
  await expect(
    writeVoiceServer({ body: {}, method: "POST", path: "/notifications" })
  ).rejects.toThrow(refused);
});

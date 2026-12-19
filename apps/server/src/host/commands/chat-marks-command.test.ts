import { afterEach, expect, test as it } from "bun:test";
import { rmSync } from "node:fs";

import { rowsOf } from "../../core/jsonl";
import { OwnerChange } from "../../records/owner-change";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../messaging/chat-marks";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { buildChatMarksCommand } from "./chat-marks-command";
import { runCommander } from "./cli-output";

// chat-marks-his-words: `bun life chat-marks` writes through `changeLocalChatState` on his words. Made-up people.

afterEach(() => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

it("chat-marks-his-words: the terminal's door marks on his words, and refuses without them", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildChatMarksCommand, args);
  const change = JSON.stringify({ notify: "off", person: "person:ben" });
  expect(await run([change])).toBe(2);
  expect(await run(['{"notify":"loud"}', "--said", "x"])).toBe(2);
  expect(rowsOf(OWNER_CHANGES, OwnerChange)).toStrictEqual([]);
  expect(await run([change, "--said", "Never notify me about Ben"])).toBe(0);
  expect(readChatMarks().people["person:ben"]).toStrictEqual({ notify: "off" });
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange).map((c) => [
      c.act,
      c.allowedBy,
      c.from,
      c.ref,
    ])
  ).toStrictEqual([
    ["chat-marks", "Never notify me about Ben", "terminal", "person:ben"],
  ]);
});

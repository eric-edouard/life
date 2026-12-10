import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { rowsOf } from "../core/files";
import { OwnerChange } from "../records/owner-change";
import { CHAT_MARKS, CHAT_READ_THROUGH, readChatMarks } from "./chat-marks";
import { buildChatMarksCommand } from "./chat-marks-command";
import { runCommander } from "./cli-output";
import { chatMarksCommand } from "./chat-marks-command";
import { OWNER_CHANGES } from "./owner-changes";

// chat-marks-his-words: `bun life chat-marks` writes through `changeChatMarks` on his words. Made-up people.

afterEach(() => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

test("chat-marks-his-words: the terminal's door marks on his words, and refuses without them", async () => {
  const run = (args: string[]) => runCommander(buildChatMarksCommand, args);
  const change = JSON.stringify({ notify: "off", person: "person:ben" });
  expect(await run([change])).toBe(2);
  expect(await run(['{"notify":"loud"}', "--said", "x"])).toBe(2);
  expect(rowsOf(OWNER_CHANGES, OwnerChange)).toEqual([]);
  expect(await run([change, "--said", "Never notify me about Ben"])).toBe(0);
  expect(readChatMarks().people["person:ben"]).toEqual({ notify: "off" });
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange).map((c) => [
      c.act,
      c.allowedBy,
      c.from,
      c.ref,
    ])
  ).toEqual([
    ["chat-marks", "Never notify me about Ben", "terminal", "person:ben"],
  ]);
});

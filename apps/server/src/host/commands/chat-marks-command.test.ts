import { afterEach, beforeEach, expect, test as it, spyOn } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import { rowsOf } from "../../core/jsonl";
import { OwnerChange } from "../../records/owner-change";
import { OWNER_CHANGES } from "../health/owner-changes";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../messaging/chat-marks";
import { buildChatMarksCommand } from "./chat-marks-command";
import { runCommander } from "./cli-output";

// chat-marks-his-words: `bun life chat-marks` writes through `changeLocalChatState` on his words. Made-up people.

const clean = () => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
};
beforeEach(clean);
afterEach(clean);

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

it("chat-marks-show: prints current chat marks, notify overrides, and default filters without --said", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildChatMarksCommand, args);
  await run([
    JSON.stringify({ notify: "quiet", source: "whatsapp" }),
    "--said",
    "Quiet WhatsApp drafts",
  ]);
  const out: string[] = [];
  const logSpy = spyOn(process.stdout, "write").mockImplementation(
    (chunk: string | Uint8Array): boolean => {
      out.push(String(chunk));
      return true;
    }
  );
  try {
    expect(await run(["show"])).toBe(0);
  } finally {
    logSpy.mockRestore();
  }
  const parsed = z
    .object({
      filters: z.array(z.unknown()),
      sources: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(out.join("")));
  expect(parsed.sources).toEqual({ whatsapp: { notify: "quiet" } });
  expect(parsed.filters).toEqual([
    { id: "cf_ads", on: true, words: "Ads, promotions and marketing" },
  ]);
});

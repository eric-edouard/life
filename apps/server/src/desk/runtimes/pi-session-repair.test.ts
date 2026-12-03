import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDanglingCalls } from "./pi-session-repair";

const sessionWith = (stopReason: string) => {
  const file = join(mkdtempSync(join(tmpdir(), "repair-")), "s.jsonl");
  const answer = {
    id: "a1",
    message: {
      content: [{ id: "call_1", name: "bash", type: "toolCall" }],
      role: "assistant",
      stopReason,
    },
    type: "message",
  };
  writeFileSync(file, `${JSON.stringify(answer)}\n`);
  return file;
};

test("a trailing call with no result is closed as interrupted", () => {
  const file = sessionWith("toolUse");
  expect(closeDanglingCalls(file)).toBe(1);
  expect(readFileSync(file, "utf8")).toContain('"toolCallId":"call_1"');
});

test("an answer cut by an abort or an error is left alone: pi drops it, so a result would answer no call (bug B)", () => {
  for (const stop of ["aborted", "error"]) {
    const file = sessionWith(stop);
    expect(closeDanglingCalls(file)).toBe(0);
    expect(readFileSync(file, "utf8").split("\n").filter(Boolean)).toHaveLength(
      1
    );
  }
});

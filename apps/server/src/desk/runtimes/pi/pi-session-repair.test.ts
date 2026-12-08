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

test("only pi's active branch counts: a call on an abandoned branch is never closed (round 2's session-repair bug)", () => {
  const file = join(mkdtempSync(join(tmpdir(), "repair-")), "s.jsonl");
  const call = (id: string, callId: string) => ({
    id,
    message: {
      content: [{ id: callId, name: "bash", type: "toolCall" }],
      role: "assistant",
      stopReason: "toolUse",
    },
    parentId: "u1",
    type: "message",
  });
  const lines = [
    {
      id: "u1",
      message: { content: "go", role: "user" },
      parentId: null,
      type: "message",
    },
    call("a1", "call_1"),
    // An answer on a branch pi left, written after the one it resumes.
    call("a2", "call_2"),
    {
      id: "r1",
      message: { role: "toolResult", toolCallId: "call_1" },
      parentId: "a1",
      type: "message",
    },
  ];
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect(closeDanglingCalls(file)).toBe(0);
});

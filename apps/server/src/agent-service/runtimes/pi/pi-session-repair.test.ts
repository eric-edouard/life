import { describe, expect, test as it, onTestFinished, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDanglingCalls, INTERRUPTED } from "./pi-session-repair";

const fs: typeof import("node:fs") = await import("node:fs");

const sessionWith = (stopReason: string): string => {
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

it("a trailing call with no result is closed as interrupted", () => {
  const file = sessionWith("toolUse");
  expect(closeDanglingCalls(file)).toBe(1);
  expect(readFileSync(file, "utf8")).toContain('"toolCallId":"call_1"');
});

it("an answer cut by an abort or an error is left alone: pi drops it, so a result would answer no call (bug B)", () => {
  for (const stop of ["aborted", "error"]) {
    const file = sessionWith(stop);
    expect(closeDanglingCalls(file)).toBe(0);
    expect(readFileSync(file, "utf8").split("\n").filter(Boolean)).toHaveLength(
      1
    );
  }
});

it("only pi's active branch counts: a call on an abandoned branch is never closed (round 2's session-repair bug)", () => {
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

const KIB = 1024;
const TAIL_KIB = 64;
const TAIL_BYTES: number = TAIL_KIB * KIB + 1;
const SMALL_HISTORY = 1000;
const LARGE_HISTORY: number = 10 * SMALL_HISTORY;
const LONG_NOTE_CHARS = 70_000;
const NOW = new Date("2026-11-18T09:00:00Z");
const tail = [
  {
    id: "a1",
    parentId: "old",
    type: "message",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { id: "done", type: "toolCall", name: "read" },
        { id: "dangling", type: "toolCall", name: "bash" },
      ],
    },
  },
  {
    id: "abandoned",
    parentId: "old",
    type: "message",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ id: "not-active", type: "toolCall", name: "bash" }],
    },
  },
  {
    id: "r1",
    parentId: "a1",
    type: "message",
    message: { role: "toolResult", toolCallId: "done" },
  },
]
  .map((entry) => JSON.stringify(entry))
  .join("\n");
const repairBytesOf = (
  file: string
): { bytes: number; closed: number; wholeReads: number } => {
  const read = spyOn(fs, "readSync");
  const whole = spyOn(fs, "readFileSync");
  try {
    const closed = closeDanglingCalls(file, NOW);
    const bytes = read.mock.calls.reduce(
      (sum, call) => sum + Number(Reflect.get(call, "3")),
      0
    );
    return { bytes, closed, wholeReads: whole.mock.calls.length };
  } finally {
    read.mockRestore();
    whole.mockRestore();
  }
};

const tempSession = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "repair-tail-"));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return join(dir, "session.jsonl");
};

const measureHistory = async (
  history: number
): Promise<{
  bytes: number;
  closed: number;
  wholeReads: number;
  repaired: unknown;
  again: number;
}> => {
  const file = await tempSession();
  const old = JSON.stringify({
    type: "message",
    id: "old",
    message: { role: "user", content: "history" },
  });
  const prefix = `${old}\n`.repeat(history);
  await writeFile(file, `${prefix}${tail}\n{"torn":`);
  const measured = repairBytesOf(file);
  const repaired = JSON.parse(
    (await readFile(file, "utf8")).trim().split("\n").at(-1) ?? ""
  );
  return { ...measured, repaired, again: closeDanglingCalls(file, NOW) };
};

describe("pi-session-repair-tail-bounded", () => {
  it("10x older history reads the same tail bytes and repairs only unanswered active calls", async () => {
    const few = await measureHistory(SMALL_HISTORY);
    const many = await measureHistory(LARGE_HISTORY);
    expect(few.bytes).toBeGreaterThan(0);
    expect(few.bytes).toBeLessThanOrEqual(TAIL_BYTES);
    expect(many.bytes).toBe(few.bytes);
    for (const result of [few, many]) {
      expect(result).toMatchObject({
        closed: 1,
        wholeReads: 0,
        again: 0,
        repaired: {
          parentId: "r1",
          message: {
            content: [{ text: INTERRUPTED, type: "text" }],
            isError: true,
            role: "toolResult",
            timestamp: NOW.getTime(),
            toolCallId: "dangling",
            toolName: "bash",
          },
        },
      });
    }
  });

  it("follows older active parents across chunks and handles an unended valid line", async () => {
    const file = await tempSession();
    const answer = tail.split("\n")[0] ?? "";
    await writeFile(file, answer);
    expect(closeDanglingCalls(file)).toBe(2);
    const note = {
      id: "n1",
      parentId: "a1",
      type: "custom",
      text: "x".repeat(LONG_NOTE_CHARS),
    };
    await writeFile(file, `${answer}\n${JSON.stringify(note)}\n`);
    expect(closeDanglingCalls(file)).toBe(2);
    const result = JSON.parse(
      (await readFile(file, "utf8")).trim().split("\n").at(-1) ?? ""
    );
    expect(result.message.toolCallId).toBe("dangling");
  });

  it("stops after later talk without repairing an older call", async () => {
    const file = await tempSession();
    await writeFile(
      file,
      `${tail}\n${JSON.stringify({
        id: "u1",
        parentId: "r1",
        type: "message",
        message: { role: "user", content: "Next" },
      })}\n`
    );
    expect(closeDanglingCalls(file)).toBe(0);
  });
});

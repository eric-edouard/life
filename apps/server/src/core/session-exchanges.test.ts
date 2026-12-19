import { describe, expect, it, spyOn, test } from "bun:test";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readLinePage } from "./file-lines";
import type { Exchange } from "./session-exchanges";
import { piExchangesOf, turnsOf } from "./session-exchanges";

// Pi session files read as exchanges for replay logs. Made-up lines in pi's shape.

const AT = "2026-11-18T09:00:00.000Z";
const line = (x: unknown) => JSON.stringify(x);

test("pi's session: user and assistant messages with tool calls; a long text is cut", () => {
  const long = "x".repeat(700);
  const out = piExchangesOf([
    line({
      message: { content: [{ text: long, type: "text" }], role: "user" },
      timestamp: AT,
      type: "message",
    }),
    line({
      message: {
        content: [
          { arguments: { path: "a.md" }, name: "read", type: "toolCall" },
        ],
        role: "assistant",
      },
      timestamp: AT,
      type: "message",
    }),
    line({
      message: { content: "ok", role: "toolResult" },
      timestamp: AT,
      type: "message",
    }),
  ]);
  expect(out).toHaveLength(2);
  expect(out[0]?.text).toHaveLength(601);
  expect(out[1]).toEqual({ at: AT, kind: "did", text: 'read {"path":"a.md"}' });
});

test("a tool call's changed files and command, read from pi's shape", () => {
  const pi = piExchangesOf([
    line({
      message: {
        content: [
          {
            arguments: { content: "y", path: "d.md" },
            name: "write",
            type: "toolCall",
          },
          { arguments: { command: "ls" }, name: "bash", type: "toolCall" },
        ],
        role: "assistant",
      },
      timestamp: AT,
      type: "message",
    }),
  ]);
  const changes = (xs: { command?: string; files?: string[] }[]) =>
    xs.map(({ command, files }) => ({ command, files }));
  expect(changes(pi)).toEqual([
    { command: undefined, files: ["d.md"] },
    { command: "ls", files: undefined },
  ]);
});

// delta-command-outcomes (#2167): a command's result carries its outcome and failing test paths.
test("delta-command-outcomes: pi's command result read as its outcome, with failing test paths", () => {
  const outcomes = (xs: Exchange[]) =>
    xs
      .filter((e) => e.kind === "did")
      .map(({ command, failing, files, outcome }) => ({
        command,
        failing,
        files,
        outcome,
      }));
  const pi = piExchangesOf([
    line({
      message: {
        content: [
          {
            arguments: { command: "bun test" },
            id: "p1",
            name: "bash",
            type: "toolCall",
          },
        ],
        role: "assistant",
      },
      timestamp: AT,
      type: "message",
    }),
    line({
      message: {
        content: [
          {
            text: "src/d.test.ts:\n\nCommand exited with code 1",
            type: "text",
          },
        ],
        isError: true,
        role: "toolResult",
        toolCallId: "p1",
      },
      timestamp: AT,
      type: "message",
    }),
  ]);
  expect(outcomes(pi)).toEqual([
    {
      command: "bun test",
      failing: ["src/d.test.ts"],
      files: undefined,
      outcome: "exit 1",
    },
  ]);
});

// replay-reason-of-its-turn (life#2086): a session's calls keep their own turn's last words, never a later turn's.
test("replay-reason-of-its-turn: a session's turns cut at each message it was told, each with its calls and last words", () => {
  expect(
    turnsOf([
      { at: AT, kind: "said", text: "Left from the turn before." },
      { at: AT, kind: "told", text: "Woken: the plumber." },
      { at: AT, kind: "did", text: 'replace_matter_work_notes {"text":"Kit"}' },
      { at: AT, kind: "said", text: "Waiting on Kit." },
      { at: AT, kind: "told", text: "Woken: the gift." },
      { at: AT, kind: "said", text: "The gift is bought." },
    ])
  ).toEqual([
    { calls: [], said: "Left from the turn before." },
    {
      calls: ['replace_matter_work_notes {"text":"Kit"}'],
      said: "Waiting on Kit.",
    },
    { calls: [], said: "The gift is bought." },
  ]);
});

const fs: typeof import("node:fs") = await import("node:fs");
const SESSION_ROWS = 10_000;
const PAGE_BYTES_MAX = 150_000;
const sessionRowOf = (n: number): string =>
  JSON.stringify({
    type: "message",
    timestamp: AT,
    message: { role: "user", content: `row ${n}` },
  });
const sessionFixtureOf = async (): Promise<{
  file: string;
  [Symbol.asyncDispose]: () => Promise<void>;
}> => {
  const dir = await mkdtemp(join(tmpdir(), "session-page-"));
  const file = join(dir, "session.jsonl");
  await writeFile(
    file,
    `${Array.from({ length: SESSION_ROWS }, (_, i) => sessionRowOf(i)).join("\n")}\n`
  );
  return {
    file,
    [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }),
  };
};

describe("desk-session-exchanges-bounded-page", () => {
  it("parses a tail page and only appended bytes plus its sparse block after growth", async () => {
    await using fixture = await sessionFixtureOf();
    const sessionFile = fixture.file;
    expect(
      piExchangesOf(readLinePage(sessionFile, { limit: 2 })).map((e) => e.text)
    ).toStrictEqual(["row 9998", "row 9999"]);
    const read = spyOn(fs, "readSync");
    try {
      await appendFile(sessionFile, `${sessionRowOf(SESSION_ROWS)}\n`);
      expect(
        piExchangesOf(readLinePage(sessionFile, { limit: 1 })).map(
          (e) => e.text
        )
      ).toStrictEqual([`row ${SESSION_ROWS}`]);
      expect(
        read.mock.calls.reduce(
          (sum, call): number => sum + Number(Reflect.get(call, "3")),
          0
        )
      ).toBeLessThan(PAGE_BYTES_MAX);
    } finally {
      read.mockRestore();
    }
  });
  it("reads an explicit cursor and ignores a torn tail", async () => {
    await using fixture = await sessionFixtureOf();
    const sessionFile = fixture.file;
    expect(
      piExchangesOf(readLinePage(sessionFile, { cursor: 100, limit: 2 })).map(
        (e) => e.text
      )
    ).toStrictEqual(["row 100", "row 101"]);
    await appendFile(sessionFile, sessionRowOf(SESSION_ROWS));
    expect(
      piExchangesOf(readLinePage(sessionFile, { limit: 1 }))[0]?.text
    ).toBe(`row ${SESSION_ROWS - 1}`);
  });
});

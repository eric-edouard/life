import { describe, expect, it, spyOn, test } from "bun:test";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLinePage } from "./file-lines";
import type { Exchange } from "./session-exchanges";
import {
  claudeExchangesOf,
  codexExchangesOf,
  piExchangesOf,
  turnsOf,
} from "./session-exchanges";

// Each runtime's own session file read as exchanges for a move's delta. Made-up lines, the shapes each runtime writes.

const AT = "2026-11-18T09:00:00.000Z";
const line = (x: unknown) => JSON.stringify(x);

test("Claude's transcript: his prompt, its words and tool calls; a sidechain, a tool result and a torn line skipped", () => {
  expect(
    claudeExchangesOf([
      line({
        message: { content: "Test: book the plumber" },
        timestamp: AT,
        type: "user",
      }),
      line({
        message: {
          content: [
            { text: "Booking it.", type: "text" },
            {
              input: { day: "Tuesday" },
              name: "call_plumber",
              type: "tool_use",
            },
          ],
        },
        timestamp: AT,
        type: "assistant",
      }),
      line({
        message: { content: [{ content: "ok", type: "tool_result" }] },
        timestamp: AT,
        type: "user",
      }),
      line({
        isSidechain: true,
        message: { content: "Test: a subagent's prompt" },
        timestamp: AT,
        type: "user",
      }),
      '{"type":"assistant","mess',
    ])
  ).toEqual([
    { at: AT, kind: "told", text: "Test: book the plumber" },
    { at: AT, kind: "said", text: "Booking it." },
    { at: AT, kind: "did", text: 'call_plumber {"day":"Tuesday"}' },
  ]);
});

test("Codex's rollout: messages and tool calls; the developer's and Codex's own context skipped", () => {
  const item = (payload: unknown) =>
    line({ payload, timestamp: AT, type: "response_item" });
  expect(
    codexExchangesOf([
      item({
        content: [{ text: "Test: rules", type: "input_text" }],
        role: "developer",
        type: "message",
      }),
      item({
        content: [{ text: "<environment_context>…", type: "input_text" }],
        role: "user",
        type: "message",
      }),
      item({
        content: [{ text: "Test: book the plumber", type: "input_text" }],
        role: "user",
        type: "message",
      }),
      item({ arguments: '{"cmd":"ls"}', name: "shell", type: "function_call" }),
      item({
        content: [{ text: "Booked.", type: "output_text" }],
        role: "assistant",
        type: "message",
      }),
      line({
        payload: { type: "token_count" },
        timestamp: AT,
        type: "event_msg",
      }),
    ])
  ).toEqual([
    { at: AT, kind: "told", text: "Test: book the plumber" },
    { at: AT, command: "ls", kind: "did", text: 'shell {"cmd":"ls"}' },
    { at: AT, kind: "said", text: "Booked." },
  ]);
});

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

test("a tool call's changed files and command, read the same way from each runtime's shapes", () => {
  const claude = claudeExchangesOf([
    line({
      message: {
        content: [
          {
            input: { file_path: "src/a.ts", new_string: "x" },
            name: "Edit",
            type: "tool_use",
          },
          { input: { command: "bun test" }, name: "Bash", type: "tool_use" },
          { input: { file_path: "src/a.ts" }, name: "Read", type: "tool_use" },
        ],
      },
      timestamp: AT,
      type: "assistant",
    }),
  ]);
  const item = (payload: unknown) =>
    line({ payload, timestamp: AT, type: "response_item" });
  const codex = codexExchangesOf([
    item({
      input:
        "*** Begin Patch\n*** Update File: src/b.ts\n@@\n*** Add File: src/c.ts\n*** End Patch",
      name: "apply_patch",
      type: "custom_tool_call",
    }),
    item({
      arguments: '{"command":["bash","-lc","git status"]}',
      name: "shell",
      type: "function_call",
    }),
  ]);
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
  expect(changes(claude)).toEqual([
    { command: undefined, files: ["src/a.ts"] },
    { command: "bun test", files: undefined },
    { command: undefined, files: undefined },
  ]);
  expect(changes(codex)).toEqual([
    { command: undefined, files: ["src/b.ts", "src/c.ts"] },
    { command: "bash -lc git status", files: undefined },
  ]);
  expect(changes(pi)).toEqual([
    { command: undefined, files: ["d.md"] },
    { command: "ls", files: undefined },
  ]);
});

// delta-command-outcomes (#2167): a handoff carries each command's outcome and failing test paths, Codex's
// `local_shell_call` included; a tool is known by its runtime's own name for it, so the door's `replace_matter_work_notes` and a
// `execute_sql` change no file and run no command.
test("delta-command-outcomes: each runtime's command result read as its outcome, with failing test paths", () => {
  const outcomes = (xs: Exchange[]) =>
    xs
      .filter((e) => e.kind === "did")
      .map(({ command, failing, files, outcome }) => ({
        command,
        failing,
        files,
        outcome,
      }));
  const claude = claudeExchangesOf([
    line({
      message: {
        content: [
          {
            id: "t1",
            input: { command: "bun test" },
            name: "Bash",
            type: "tool_use",
          },
          {
            id: "t2",
            input: { command: "ls" },
            name: "Bash",
            type: "tool_use",
          },
          {
            id: "t3",
            input: { text: "Kit" },
            name: "mcp__desk__replace_matter_work_notes",
            type: "tool_use",
          },
        ],
      },
      timestamp: AT,
      type: "assistant",
    }),
    line({
      message: {
        content: [
          {
            content:
              "Exit code 1\n(fail) parses a date\nsrc/a.test.ts:\nFAIL src/b.test.ts",
            is_error: true,
            tool_use_id: "t1",
            type: "tool_result",
          },
          {
            // A clean command whose output prints an exit line and a test path is still ok.
            content: [{ text: "Exit code 1\nsrc/e.test.ts", type: "text" }],
            is_error: false,
            tool_use_id: "t2",
            type: "tool_result",
          },
        ],
      },
      timestamp: AT,
      type: "user",
    }),
  ]);
  expect(outcomes(claude)).toEqual([
    {
      command: "bun test",
      failing: ["src/a.test.ts", "src/b.test.ts"],
      files: undefined,
      outcome: "exit 1",
    },
    { command: "ls", failing: undefined, files: undefined, outcome: "ok" },
    {
      command: undefined,
      failing: undefined,
      files: undefined,
      outcome: undefined,
    },
  ]);
  const item = (payload: unknown) =>
    line({ payload, timestamp: AT, type: "response_item" });
  const codex = codexExchangesOf([
    item({
      action: { command: ["bash", "-lc", "bun test"], type: "exec" },
      call_id: "c1",
      status: "completed",
      type: "local_shell_call",
    }),
    item({
      call_id: "c1",
      output: '{"output":"FAIL src/c.test.ts","metadata":{"exit_code":1}}',
      type: "function_call_output",
    }),
    item({
      arguments: '{"cmd":"git status"}',
      call_id: "c2",
      name: "exec_command",
      type: "function_call",
    }),
    item({
      call_id: "c2",
      output:
        "Chunk ID: 1\nWall time: 0.1 seconds\nProcess exited with code 0\nOutput:\nclean",
      type: "function_call_output",
    }),
    item({
      arguments: '{"query":"select 1"}',
      call_id: "c3",
      name: "execute_sql",
      type: "function_call",
    }),
  ]);
  expect(outcomes(codex)).toEqual([
    {
      command: "bash -lc bun test",
      failing: ["src/c.test.ts"],
      files: undefined,
      outcome: "exit 1",
    },
    {
      command: "git status",
      failing: undefined,
      files: undefined,
      outcome: "exit 0",
    },
    {
      command: undefined,
      failing: undefined,
      files: undefined,
      outcome: undefined,
    },
  ]);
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

// codex-code-mode-delta (life#2187): Codex 0.173 runs in code mode, every call one `exec` script calling
// `tools.<name>(…)`; the handoff reads the commands, edits and outcomes inside it as for bare tools.
test("codex-code-mode-delta: an exec script's commands, patches and outcomes read as bare tools'", () => {
  const item = (payload: unknown) =>
    line({ payload, timestamp: AT, type: "response_item" });
  const exec = (call_id: string, input: string) =>
    item({ call_id, input, name: "exec", type: "custom_tool_call" });
  const output = (call_id: string, head: string, body: string) =>
    item({
      call_id,
      output: [
        {
          text: `${head}\nWall time 0.1 seconds\nOutput:\n`,
          type: "input_text",
        },
        { text: body, type: "input_text" },
      ],
      type: "custom_tool_call_output",
    });
  const codex = codexExchangesOf([
    exec(
      "e1",
      'text(await tools.exec_command({cmd:"bun test src/a.test.ts"}))\n'
    ),
    output(
      "e1",
      "Script completed",
      '{"exit_code":1,"output":"FAIL src/a.test.ts"}'
    ),
    exec(
      "e2",
      'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: src/a.ts\\n@@\\n-x\\n+y\\n*** End Patch"))'
    ),
    output("e2", "Script completed", "Success."),
    // Two commands: the output can't say whose outcome it is; a command naming `tools.x(` is no call.
    exec(
      "e3",
      "const r=await Promise.allSettled([tools.exec_command({cmd:`rg 'tools.fake(' src`,workdir:'/w'}),tools.exec_command({'cmd':'git status'})]);text(r)"
    ),
    output("e3", "Script failed", "boom"),
    exec(
      "e4",
      'const r=await tools.exec_command({cmd:"ls nope"});text(r.output)'
    ),
    output("e4", "Script failed", "TypeError"),
    exec(
      "e5",
      "// check what's done (it's quick)\n/* tools.fake(1) */await tools.mcp__desk__finish_assignment({said:\"cmd: 'no'\"})"
    ),
    exec("e6", "text(ALL_TOOLS.length)"),
  ]);
  expect(
    codex.map(({ command, failing, files, outcome, text }) => ({
      command,
      failing,
      files,
      outcome,
      text: text.split(" ")[0],
    }))
  ).toEqual([
    {
      command: "bun test src/a.test.ts",
      failing: ["src/a.test.ts"],
      files: undefined,
      outcome: "exit 1",
      text: "exec_command",
    },
    {
      command: undefined,
      failing: undefined,
      files: ["src/a.ts"],
      outcome: undefined,
      text: "apply_patch",
    },
    {
      command: "rg 'tools.fake(' src",
      failing: undefined,
      files: undefined,
      outcome: undefined,
      text: "exec_command",
    },
    {
      command: "git status",
      failing: undefined,
      files: undefined,
      outcome: undefined,
      text: "exec_command",
    },
    {
      command: "ls nope",
      failing: undefined,
      files: undefined,
      outcome: "failed",
      text: "exec_command",
    },
    {
      command: undefined,
      failing: undefined,
      files: undefined,
      outcome: undefined,
      text: "mcp__desk__finish_assignment",
    },
    {
      command: undefined,
      failing: undefined,
      files: undefined,
      outcome: undefined,
      text: "exec",
    },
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

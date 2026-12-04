import { expect, test } from "bun:test";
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

// replay-reason-of-its-turn (life#2086): a session's calls keep their own turn's last words, never a later turn's.
test("replay-reason-of-its-turn: a session's turns cut at each message it was told, each with its calls and last words", () => {
  expect(
    turnsOf([
      { at: AT, kind: "said", text: "Left from the turn before." },
      { at: AT, kind: "told", text: "Woken: the plumber." },
      { at: AT, kind: "did", text: 'write_notes {"text":"Kit"}' },
      { at: AT, kind: "said", text: "Waiting on Kit." },
      { at: AT, kind: "told", text: "Woken: the gift." },
      { at: AT, kind: "said", text: "The gift is bought." },
    ])
  ).toEqual([
    { calls: [], said: "Left from the turn before." },
    { calls: ['write_notes {"text":"Kit"}'], said: "Waiting on Kit." },
    { calls: [], said: "The gift is bought." },
  ]);
});

import { expect, test } from "bun:test";
import {
  claudeExchangesOf,
  codexExchangesOf,
  piExchangesOf,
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
    { at: AT, kind: "did", text: 'shell {"cmd":"ls"}' },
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

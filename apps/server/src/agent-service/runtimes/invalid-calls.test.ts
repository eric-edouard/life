import { expect, test } from "bun:test";
import { invalidCallsOf } from "./invalid-calls";

/** Whether one wrong-call text counts, as five of it stop a turn. */
const counts = (text: string) => {
  const heard = invalidCallsOf();
  return [1, 2, 3, 4, 5].map(() => heard("t", true, text)).at(-1) !== undefined;
};

test("each runtime's refusal of a call it could not make counts; an answer the agent can act on never does", () => {
  for (const text of [
    'Validation failed for tool "bash":\n  - command: required',
    "Tool made_up not found",
    "<tool_use_error>InputValidationError: Read failed due to the following issue:\nThe required parameter `file_path` is missing</tool_use_error>",
    "<tool_use_error>Error: No such tool available: Made_up</tool_use_error>",
    "Input validation error: Invalid arguments for tool read_note: id: Invalid input",
    "MCP error -32602: Input validation error: Invalid arguments for tool read_note: id: Invalid input",
  ]) {
    expect([text, counts(text)]).toEqual([text, true]);
  }
  for (const text of [
    "Exit code 1\nls: made-up: No such file or directory",
    "Agents don't send messages or mail.",
    "Past the spending stop.",
  ]) {
    expect([text, counts(text)]).toEqual([text, false]);
  }
});

test("a tool's success clears its count; another tool's doesn't", () => {
  const heard = invalidCallsOf();
  const wrong = "Tool x not found";
  for (let i = 0; i < 4; i += 1) {
    heard("a", true, wrong);
  }
  heard("a", false, "ok");
  heard("b", false, "ok");
  for (let i = 0; i < 4; i += 1) {
    expect(heard("a", true, wrong)).toBeUndefined();
  }
  expect(heard("a", true, wrong)).toBe("a was called wrong 5 times");
});

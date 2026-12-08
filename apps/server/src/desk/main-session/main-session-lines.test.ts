import { expect, test } from "bun:test";
import type { MainSessionLine } from "../../records/main-session-wire";
import type { Desk } from "../store/desk-writes";
import { hearAnswer, stepOf } from "./main-session-lines";

test("a search step never shows its query (it may hold an address or a number)", () => {
  expect(
    stepOf("mcp__life__search", { query: "ana@example.com +33600000000" })
  ).toEqual({ kind: "step", verb: "Searching", what: "your life" });
  expect(stepOf("web_search", { query: "ana@example.com" })).toEqual({
    kind: "step",
    verb: "Searching",
    what: "the web",
  });
});

test("a step he already sees is said once, until words come between", async () => {
  const said: MainSessionLine[] = [];
  const h = hearAnswer(
    {} as Desk,
    1,
    undefined,
    (l) => said.push(l),
    () => undefined
  );
  const call = (id: string, state: string) =>
    h.hear({ id, kind: "working", state, title: "mcp__life__read_chats" });
  call("1", "pending");
  call("1", "in_progress");
  h.hear({ kind: "thinking" });
  call("2", "in_progress");
  h.hear({ kind: "words", text: "Kit wrote twice." });
  await h.text();
  call("3", "in_progress");
  expect(said.map((l) => l.kind)).toEqual([
    "step",
    "thinking",
    "words",
    "step",
  ]);
});

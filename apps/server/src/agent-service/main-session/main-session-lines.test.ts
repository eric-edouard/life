import { describe, expect, test } from "bun:test";

import type { MainSessionLine } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { checkedBlockOf, hearAnswer, stepOf } from "./main-session-lines";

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

const service = {} as AgentService;

test("a step he already sees is said once, until words come between", async () => {
  const said: MainSessionLine[] = [];
  const h = hearAnswer(
    service,
    1,
    undefined,
    (l) => {
      said.push(l);
    },
    () => undefined
  );
  const call = (id: string, state: string) =>
    h.hear({
      id,
      kind: "working",
      state,
      title: "mcp__life__read_chat_history",
    });
  call("1", "pending");
  call("1", "in_progress");
  h.hear({ kind: "thinking" });
  call("2", "in_progress");
  h.hear({ kind: "words", text: "Kit wrote twice." });
  await h.text();
  call("3", "in_progress");
  expect(said.map((l) => l.kind)).toEqual(["step", "words", "step"]);
});

test("main-block-check-throws: a block whose check throws is dropped with its reason, and the words after it still reach him; repeated settings offers stay allowed", async () => {
  const said: MainSessionLine[] = [];
  const h = hearAnswer(
    service,
    1,
    undefined,
    (l) => {
      said.push(l);
    },
    () => undefined
  );
  // Settings offer blocks are no longer suppressed permanently after first appearance.
  h.hear({
    kind: "words",
    text: '```life:settings\n{"offer":{"key":"quiet","label":"Keep Sam quiet?"}}\n```\nKit wrote twice.',
  });
  expect(await h.text()).toContain("Kit wrote twice.");
  expect(said.some((l) => l.kind === "block" && l.type === "settings")).toBe(
    true
  );
  // A block check that throws on a bad reads dependency returns `check: ...` without losing words.
  const c = await checkedBlockOf(
    {} as AgentService["db"],
    {
      json: '["life:matter_000000000001"]',
      kind: "items",
    },
    false,
    undefined,
    {
      book: () => {
        throw new Error("boom");
      },
    } as never
  );
  expect("why" in c && c.why.startsWith("check: ")).toBe(true);
});

describe("public progress", () => {
  test("public activities use categories across providers, never argument text or shell titles", () => {
    const hidden = "private__read_payments";
    for (const [title, args, what] of [
      [
        "mcp__life__read_chat_history",
        { before: "2020-01-01", who: hidden },
        "earlier messages",
      ],
      ["fetch", { id: "file:sample" }, "the attachment"],
      [
        "forward_owner_ask_to_agent",
        { kind: "booking", agent: hidden },
        "your booking request",
      ],
      [
        "forward_owner_ask_to_agent",
        { kind: "question", agent: hidden },
        "for an update",
      ],
      ["read_people_and_organizations", { name: hidden }, "your contacts"],
      ["webSearch", {}, "the web"],
      ["Read", {}, "a file"],
      ["read", {}, "a file"],
      ["Bash", { command: hidden }, "a command"],
      ["grep", {}, "files"],
      [hidden, {}, "on your request"],
    ] as const) {
      expect(stepOf(title, args).what).toBe(what);
    }
  });
});

describe("concurrent work", () => {
  test("a parallel read stays active, late finishes and reasoning never erase or interrupt words", async () => {
    const said: MainSessionLine[] = [];
    const h = hearAnswer(
      service,
      1,
      undefined,
      (l) => {
        said.push(l);
      },
      () => undefined
    );
    const call = (id: string, title: string, state = "in_progress"): void =>
      h.hear({ id, title, state, kind: "working" });
    h.hear({ kind: "thinking" });
    h.hear({ kind: "words", text: "Earlier." });
    call("1", "read_day");
    call("2", "read_payments");
    call("2", "read_payments", "failed");
    h.hear({ kind: "words", text: "An answer." });
    call("1", "read_day", "completed");
    h.hear({ kind: "thinking" });
    expect(await h.text()).toBe("An answer.");
    expect(
      said.map((l) => (l.kind === "step" ? l.what : l.kind))
    ).toStrictEqual([
      "words",
      "your schedule",
      "your payments",
      "your schedule",
      "words",
    ]);
  });
});

describe("matter read progress", () => {
  test("matter-read-progress: show the scope and a failed lookup without exposing its arguments or claiming success", async () => {
    const lines: MainSessionLine[] = [];
    const h = hearAnswer(
      service,
      1,
      undefined,
      (l) => {
        lines.push(l);
      },
      () => undefined
    );
    for (const state of ["in_progress", "failed"]) {
      h.hear({
        args: { state: "open", person: "hidden" },
        id: "read",
        kind: "working",
        state,
        title: "mcp__life_connector__read_matters",
      });
    }
    h.hear({ kind: "thinking" });
    expect(lines).toStrictEqual([
      { kind: "step", verb: "Reviewing", what: "open matters" },
      { kind: "step", verb: "Couldn’t load", what: "open matters" },
    ]);
    expect(stepOf("read_matters", { state: "closed" }).what).toBe(
      "closed matters"
    );
    expect(
      stepOf("change_directory_entry", {
        kind: "project",
        action: "add",
        name: "hidden",
      })
    ).toStrictEqual({ kind: "step", verb: "Creating", what: "a project" });
    expect(await h.text()).toBe("");
  });
});

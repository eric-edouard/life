import { describe, expect, test } from "bun:test";

import { readsOnce } from "../../memory/lookups/find-refs";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { openAgentServiceStore } from "../store/agent-service-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  checkedBlockOf,
  checkedTextOf,
  hearAnswer,
  stepOf,
} from "./main-session-lines";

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

const service: AgentService = {
  db: openAgentServiceStore(":memory:"),
  runtimes: {},
};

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

test("main-block-check-throws: a block whose check throws is dropped with its reason, and the words after it still reach him; repeated settings blocks stay allowed", async () => {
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
  // Settings blocks are not suppressed permanently after first appearance.
  h.hear({
    kind: "words",
    text: '```life:settings\n{"keys":["connection"]}\n```\nKit wrote twice.',
  });
  expect(await h.text()).toContain("Kit wrote twice.");
  expect(said.some((l) => l.kind === "block" && l.type === "settings")).toBe(
    true
  );
  // A block check that throws on a bad reads dependency returns `check: ...` without losing words.
  const c = await checkedBlockOf(
    service.db,
    {
      json: '["life:matter_000000000001"]',
      kind: "items",
    },
    false,
    undefined,
    {
      ...readsOnce(),
      book: () => {
        throw new Error("boom");
      },
    }
  );
  expect("why" in c && c.why.startsWith("check: ")).toBe(true);
});

test("question-block-wrong-fields: a question whose fields have other names is words he can read, never a tap, and never vanishes", async () => {
  // As the model wrote it on 23 Dec 2026: `label` and `detail` for `answer` and `why`, and no `name`.
  const questions = [
    {
      question: "Which train to Hamburg on Friday?",
      answers: [
        {
          label: "16:40, arriving 19:05",
          detail: "Earlier evening there, 24 euros more",
        },
        {
          label: "18:40, arriving 21:05",
          detail: "24 euros cheaper, arrive after nine",
        },
      ],
    },
    {
      question: "Which hotel for you and Sam?",
      answers: [
        {
          label: "Hafenblick",
          detail: "By the harbor, lively, 140 euros a night",
        },
        {
          label: "Stadtgarten",
          detail: "By the park, quiet, 115 euros a night",
        },
      ],
    },
    {
      question: "How full should Saturday be?",
      answers: [
        {
          label: "One plan, rest open",
          detail: "A single anchor and the rest of the day free",
        },
        { label: "Full day", detail: "Planned from morning through evening" },
      ],
    },
  ];
  const answer = `Three quick choices and I'll put the weekend plan together.\n\n\`\`\`life:question\n${JSON.stringify({ questions })}\n\`\`\``;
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
  h.hear({ kind: "words", text: answer });
  const heard = await h.text();
  expect(heard).toContain(
    "Which train to Hamburg on Friday?\n\n- 16:40, arriving 19:05: Earlier evening there, 24 euros more\n- 18:40, arriving 21:05"
  );
  expect(heard).toContain("Which hotel for you and Sam?");
  expect(heard).toContain("- Full day: Planned from morning through evening");
  expect(heard).not.toContain("life:");
  expect(said.every((l) => l.kind === "words")).toBe(true);
  // An agent's late reply says it the same way.
  expect((await checkedTextOf(service.db, answer)).text).toBe(heard);
  const textOf = async (json: string) =>
    (
      await checkedTextOf(
        service.db,
        `Two things.\n\n\`\`\`life:question\n${json}\n\`\`\``
      )
    ).text.replaceAll(/\n{3,}/gu, "\n\n");
  // Cut short: the questions that are whole.
  expect(
    await textOf('{"questions":[{"question":"Which van?","answers":[')
  ).toBe("Two things.\n\nWhich van?");
  expect(
    await textOf(
      '{"answers":["Mon","Tue","Wed","Thu","Fri"],"recommended":"Mon"}'
    )
  ).toBe("Two things.\n\n- Mon\n- Tue\n- Wed\n- Thu\n- Fri");
  // One that only settles older ones shows nothing, right or wrong.
  expect(await textOf('{"settles":[{"id":4,"how":"You told Sam"}]}')).toBe(
    "Two things."
  );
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

import { expect, test } from "bun:test";
import type { Intent } from "@life/server/src/core/replay";
import {
  baselineOf,
  isUsefulIntent,
  ReplayCases,
  scoresOf,
  timelineOf,
} from "./replay";

// Made-up cases: two outcomes, one his answers cover.
const cases = ReplayCases.parse({
  answeredAt: "2026-03-05T09:00:00.000Z",
  from: "2026-03-01T00:00:00.000Z",
  rows: [
    {
      answer: { act: "handle", group: "one", when: "now" },
      items: [
        {
          dates: ["2026-03-03"],
          evidence: ["obs_aaaaaaaaaaaa"],
          how: "by hand",
        },
      ],
      key: "plumber",
      life: { matters: [{ id: "matter_bbbbbbbbbbbb" }], verdict: "has it" },
    },
    {
      answer: {},
      items: [
        {
          dates: ["2026-03-02"],
          evidence: ["obs_cccccccccccc"],
          how: "not done",
        },
      ],
      key: "gift",
      life: { matters: [], verdict: "missing" },
    },
  ],
  to: "2026-03-06T00:00:00.000Z",
});

test("the baseline counts the cases as labelled", () => {
  expect(baselineOf(cases)).toEqual({
    act: { "-": 1, handle: 1 },
    acts: 1,
    coverage: { "has it": 1, missing: 1 },
    group: { "-": 1, one: 1 },
    rows: 2,
    when: { "-": 1, now: 1 },
  });
});

test("the timeline: the window's arrivals but the screen's, then his answers, in time order", () => {
  const unit = (id: string, end: string, source = "whatsapp") => ({
    end,
    id,
    people: ["person:a"],
    source,
  });
  const events = timelineOf(cases, [
    unit("unit_late", "2026-03-06T10:00:00.000Z"),
    unit("unit_2", "2026-03-04T10:00:00.000Z"),
    unit("unit_screen", "2026-03-02T10:00:00.000Z", "screen"),
    unit("unit_1", "2026-03-02T10:00:00.000Z"),
    { not: "a unit" },
  ]);
  expect(events.map((e) => (e.kind === "arrival" ? e.id : e.kind))).toEqual([
    "unit_1",
    "unit_2",
    "answers",
  ]);
});

const intent = (
  at: string,
  tool: string,
  args: unknown,
  agent = "orbit"
): Intent => ({
  agent,
  args,
  at,
  tool,
});

test("only a draft, a to-do item done or a closed matter earns credit; an offer or a reminder does not", () => {
  expect(
    [
      intent("2026-03-02T00:00:00.000Z", "request_decision", {
        draft: { text: "x" },
      }),
      intent("2026-03-02T00:00:00.000Z", "request_decision", {
        question: "Start?",
      }),
      intent("2026-03-02T00:00:00.000Z", "change_todo_item", {
        kind: "add",
      }),
      intent("2026-03-02T00:00:00.000Z", "change_todo_item", {
        kind: "done",
      }),
      intent("2026-03-02T00:00:00.000Z", "correct_memory", {
        correction: { kind: "outdated", matter: "matter_x" },
        kind: "memory",
      }),
      intent("2026-03-02T00:00:00.000Z", "correct_memory", {
        correction: { kind: "matter-icon", matter: "matter_x" },
        kind: "memory",
      }),
    ].map(isUsefulIntent)
  ).toEqual([true, false, false, true, true, false]);
});

test("each agent's first useful result on a row, against his first step by hand", () => {
  const [orbit, other] = scoresOf(cases.rows, [
    intent("2026-03-02T09:00:00.000Z", "request_decision", {
      question: "obs_aaaaaaaaaaaa",
    }),
    intent("2026-03-03T09:00:00.000Z", "request_decision", {
      draft: { text: "Hi" },
      sources: ["matter_bbbbbbbbbbbb"],
    }),
    intent(
      "2026-03-04T09:00:00.000Z",
      "change_todo_item",
      {
        kind: "done",
        ref: "obs_aaaaaaaaaaaa",
      },
      "late-agent"
    ),
  ]);
  expect(orbit?.agent).toBe("orbit");
  expect(orbit?.counts).toEqual({ ahead: 1, none: 1 });
  expect(orbit?.rows[0]).toMatchObject({ manual: "2026-03-03", mark: "ahead" });
  expect(other?.counts).toEqual({ late: 1, none: 1 });
});

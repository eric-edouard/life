import { expect, test } from "bun:test";

import { HOUR, MIN } from "../../core/clock";
import type { LogEvent } from "../../core/log";
import { setSettings, settings } from "../../core/settings";
import { redCards } from "../outputs/report";
import { spokenHealthCards, spokenProblemsOf } from "./spoken-health";

const at = new Date(0).toISOString();
const wake = { askId: "a", at, kind: "spoken.wake", step: "" };
const direct = { ...wake, entryId: 1, kind: "spoken.direct" };
const heard = { ...direct, kind: "thread.accepted", stage: "thread.heard" };
const answered = { ...heard, stage: "thread.answered" };
const entry = { id: 1, answered: at, deleted: null };
test("another entry's two acceptances cannot cover a missing outcome, but a successful retry clears it", () => {
  const events: LogEvent[] = [
    wake,
    { ...wake, askId: "b" },
    heard,
    answered,
    answered,
    { ...heard, entryId: 2 },
  ];
  const check = (now: number) =>
    spokenProblemsOf(
      events,
      now,
      (id) => ({ ...entry, id: id === "a" ? 1 : 2 }),
      Number.POSITIVE_INFINITY
    );
  expect(check(MIN)).toEqual([]);
  expect(check(5 * MIN)).toEqual(["outcome"]);
  events.push({ ...answered, entryId: 2 });
  expect(check(HOUR)).toEqual([]);
});

test("a refusal owes only an outcome, and its evidence never covers a later wake on its entry", () => {
  const events: LogEvent[] = [
    wake,
    direct,
    { ...answered, stage: "thread.failed" },
  ];
  expect(
    spokenProblemsOf(events, HOUR, () => entry, Number.POSITIVE_INFINITY)
  ).toEqual([]);
  const confirmed = [...events, { ...wake, at: new Date(MIN).toISOString() }];
  expect(
    spokenProblemsOf(confirmed, 2 * HOUR, () => entry, Number.POSITIVE_INFINITY)
  ).toEqual(["receipt", "answer"]);
  expect(
    spokenProblemsOf(
      confirmed,
      2 * HOUR,
      () => ({ ...entry, deleted: at }),
      Number.POSITIVE_INFINITY
    )
  ).toEqual([]);
});
test("an outage needs no ask, and a missing entry reaches the red alert without its id", () => {
  expect(spokenProblemsOf([], 15 * MIN, () => null, 0)).toEqual(["recording"]);
  const { agentService } = settings();
  try {
    setSettings({ agentService: { off: false } });
    const cards = redCards(
      spokenHealthCards([{ ...wake, askId: "private-id" }], HOUR)
    );
    expect(cards.map((c) => c.id)).toEqual(["spoken-entry"]);
    expect(JSON.stringify(cards)).not.toContain("private-id");
  } finally {
    setSettings({ agentService });
  }
});

test("a direct refusal belongs to its ask and entry even when events arrive out of order", () => {
  const events = [wake, { ...direct, askId: "elsewhere" }, answered];
  const check = () =>
    spokenProblemsOf(events, HOUR, () => entry, Number.POSITIVE_INFINITY);
  expect(check()).toEqual(["receipt"]);
  events.push(direct, { ...direct, at: new Date(-MIN).toISOString() });
  expect(check()).toEqual([]);
});

import { expect, test } from "bun:test";
import { matterEndOf } from "./matter-end";
import type { MatterStepNow, MatterView } from "./matter-read";
import { doneOf, doneOnOf } from "./read-open-items";

const step = (ref: string, at: string, over: Partial<MatterStepNow> = {}) =>
  ({
    at,
    day: at.slice(0, 10),
    kind: "to_do",
    quote: "",
    ref,
    text: "",
    ...over,
  }) as MatterStepNow;

test("a closed matter ends when its last step ended, or with its last step when done by quiet; open ones have no end", () => {
  const done = step("a", "2026-10-01T10:00:00.000Z", {
    ending: { at: "2026-10-03T10:00:00.000Z", by: "todo_item" },
  });
  const later = step("b", "2026-10-04T10:00:00.000Z", { kind: "episode" });
  const closed = { open: false, openSteps: [], status: "done" as const };
  expect(matterEndOf({ ...closed, steps: [done, later] })).toEqual({
    at: "2026-10-03T10:00:00.000Z",
    outcome: "done",
  });
  expect(matterEndOf({ ...closed, steps: [later] })).toEqual({
    at: "2026-10-04T10:00:00.000Z",
    outcome: "done",
  });
  expect(
    matterEndOf({ ...closed, open: true, status: "moving", steps: [later] })
  ).toBeUndefined();
  // Read over by Life with a step still open: it ends at its last step.
  const open = step("c", "2026-10-02T10:00:00.000Z");
  expect(
    matterEndOf({
      ...closed,
      openSteps: [open],
      status: "probably_done",
      steps: [done, open, later],
    })
  ).toEqual({ at: "2026-10-04T10:00:00.000Z", outcome: "probably_done" });
});

test("a resolved follow-up ends a matter on its evidence, unless a step ends later", () => {
  const meeting = step("meeting", "2026-10-01T10:00:00.000Z", {
    ending: { at: "2026-10-03T10:00:00.000Z", by: "todo_item" },
  });
  const followupEnd = {
    at: "2026-10-07T10:00:00.000Z",
    text: "All repairs completed",
  };
  const closed: MatterView = {
    areas: [],
    followupEnd,
    hasOwnOpenStep: false,
    id: "matter_repair",
    important: false,
    lone: false,
    name: "Repair",
    open: false,
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "done",
    steps: [meeting],
    waitingOn: [],
    with: [],
  };
  expect(matterEndOf(closed)).toEqual({ at: followupEnd.at, outcome: "done" });
  expect(
    matterEndOf({ ...closed, followupEnd: { ...followupEnd, dropped: true } })
  ).toEqual({ at: followupEnd.at, outcome: "dropped" });
  expect(doneOnOf([closed], "2026-10-03", (at) => at.slice(0, 10))).toEqual([]);
  expect(doneOf([closed], "2026-10-07")[0]?.how).toBe(
    "All repairs completed (ended 2026-10-07)"
  );
  const later = step("repair", followupEnd.at, {
    ending: { at: "2026-10-08T10:00:00.000Z", by: "todo_item" },
  });
  expect(matterEndOf({ ...closed, steps: [meeting, later] })).toEqual({
    at: "2026-10-08T10:00:00.000Z",
    outcome: "done",
  });
});

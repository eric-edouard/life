import { expect, spyOn, test } from "bun:test";

import { clock, DAY } from "../../core/clock";
import type { MatterSeed } from "../../test-data/test-matters";
import { matterNowFixture } from "../../test-data/test-matters";
import { rankedMatters } from "../needs-owner/matter-list";
import { asleepUntilOf, isAsleep } from "./matter-asleep";

// Asleep (plan 2026-12-22-quiet-attention, PR 2): waiting on an event until a date, with nothing due before it.

const NOW = new Date("2026-12-10T09:00:00Z");
const UNTIL = "2026-12-20T09:00:00Z";
const sleeping = (over: Partial<MatterSeed> = {}) =>
  matterNowFixture({
    at: "2026-12-01T09:00:00Z",
    id: "matter_00000000a51e",
    nextStep: {
      kind: "wait_event",
      text: "The parcel comes",
      waitsOn: "The shop",
    },
    watch: {
      ends: false,
      expects: "The parcel",
      triggers: [{ from_me: false, person: "person:test-sam" }],
      until: UNTIL,
    },
    ...over,
  });
const isSleeping = (over: Partial<MatterSeed> = {}, now = NOW) =>
  isAsleep(sleeping(over), now);

test("asleep-until-its-date: a wait with a date ahead sleeps, and wakes at that date", () => {
  expect(asleepUntilOf(sleeping())).toBe(UNTIL);
  expect(isSleeping()).toBe(true);
  expect(isSleeping({}, new Date(UNTIL))).toBe(false);
});

test("asleep-needs-a-date: a wait with only a trigger is awake", () => {
  expect(
    isSleeping({
      watch: {
        ends: false,
        expects: "The parcel",
        triggers: [{ from_me: false, person: "person:test-sam" }],
      },
    })
  ).toBe(false);
});

test("asleep-only-on-an-event: a next step to do, or his, is awake", () => {
  for (const kind of ["do", "wait_owner"] as const) {
    expect(
      isSleeping({
        nextStep: { kind, text: "Call the shop", waitsOn: "The call" },
      })
    ).toBe(false);
  }
});

test("due-before-its-date-is-awake: a deadline or an open step due sooner keeps it awake, a later one does not", () => {
  const step = (due: string) => ({
    steps: [{ due, kind: "to_do" as const, ref: "msg:whatsapp|a5" }],
  });
  expect(isSleeping({ deadline: "2026-12-15T09:00:00Z" })).toBe(false);
  expect(isSleeping({ deadline: "2026-12-25T09:00:00Z" })).toBe(true);
  expect(isSleeping(step("2026-12-15"))).toBe(false);
  expect(isSleeping(step("2026-12-25"))).toBe(true);
});

test("closed-is-not-asleep: only an open matter sleeps", () => {
  expect(isSleeping({ closed: { ending: "done" } })).toBe(false);
});

test("asleep-leaves-the-running-list: `running` leaves it out until its date, `open` keeps it", async () => {
  const items = await import("../lookups/read-open-items");
  const rank = spyOn(items, "rankContextOf").mockReturnValue({
    goals: [],
    levels: new Map(),
  });
  const at = clock().getTime();
  const view = (id: string, asleepUntil?: number) => ({
    areas: [],
    ...(asleepUntil && { asleepUntil: new Date(asleepUntil).toISOString() }),
    id,
    lifecycle: "open",
    name: id,
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [],
    waitingOn: [],
    with: [],
  });
  const book = [
    view("matter_00000000a501", at + DAY),
    view("matter_00000000a502", at - DAY),
    view("matter_00000000a503"),
  ] as never;
  const people = {
    nameOf: (r: string) => r,
    truth: { areas: [], me: { goals: "", text: "" }, projects: [] },
  } as never;
  const idsIn = async (state: "running" | "open") =>
    (
      await rankedMatters({ state }, () => Promise.resolve({ book }), people)
    ).ranked
      .map((m) => m.id)
      .toSorted((a, b) => a.localeCompare(b));
  try {
    expect(await idsIn("running")).toEqual([
      "matter_00000000a502",
      "matter_00000000a503",
    ]);
    expect(await idsIn("open")).toHaveLength(3);
  } finally {
    rank.mockRestore();
  }
});

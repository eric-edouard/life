import { expect, test } from "bun:test";

import { clock, DAY, HOUR } from "../../core/clock";
import type { MatterSeed } from "../../test-data/test-matters";
import { matterNowFixture } from "../../test-data/test-matters";
import { rankedMatters } from "../needs-owner/matter-list";
import { dayNow } from "../time/zone-store";
import { asleepUntilOf, isAsleep } from "./matter-asleep";
import { matterBookOf } from "./matters";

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
  expect(asleepUntilOf(sleeping(), NOW)).toBe(UNTIL);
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

test("several-waits-wake-at-the-first: the earliest date still ahead counts, a past one does not", () => {
  const m = sleeping();
  const wait = (until: string) => ({
    ends: false,
    expects: "The parcel",
    since: "2026-12-01T09:00:00Z",
    triggers: [{ from_me: false, person: "person:test-sam" }],
    until,
  });
  const soon = "2026-12-12T09:00:00Z";
  const waits = {
    late: wait(UNTIL),
    past: wait("2026-12-05T09:00:00Z"),
    soon: wait(soon),
  };
  expect(asleepUntilOf({ ...m, waits }, NOW)).toBe(soon);
  expect(asleepUntilOf({ ...m, waits }, new Date(soon))).toBe(UNTIL);
  expect(
    asleepUntilOf({ ...m, deadline: "2026-12-15T09:00:00Z", waits }, NOW)
  ).toBe(soon);
});

test("asleep-leaves-the-running-list: `running` leaves it out until its date, `open` keeps it", async () => {
  const now = clock();
  const iso = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const matter = (id: string, until: string) =>
    sleeping({
      at: iso(-HOUR),
      id,
      primary: { at: iso(-HOUR), ref: `msg:whatsapp|${id}` },
      steps: [
        { kind: "waiting_on_someone", ref: `msg:whatsapp|${id}`, text: "It" },
      ],
      watch: {
        ends: false,
        expects: "The parcel",
        triggers: [{ from_me: false, person: "person:test-sam" }],
        until,
      },
    });
  const book = matterBookOf(
    [
      matter("matter_00000000a501", iso(DAY)),
      matter("matter_00000000a502", iso(-HOUR / 2)),
    ],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: [],
      refOf: (r) => r,
      retired: new Map(),
      todoItems: [],
    },
    dayNow(now)
  );
  const idsIn = async (state: "running" | "open") => {
    const { ranked } = await rankedMatters({ state }, () =>
      Promise.resolve({ book })
    );
    return ranked.map((m) => m.id).toSorted((a, b) => a.localeCompare(b));
  };
  expect(await idsIn("running")).toEqual(["matter_00000000a502"]);
  expect(await idsIn("open")).toEqual([
    "matter_00000000a501",
    "matter_00000000a502",
  ]);
});

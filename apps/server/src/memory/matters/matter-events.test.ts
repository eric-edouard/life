import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MatterEvent } from "../../records/matter-event";
import { Matter } from "../../records/matter-version";
import { NO_DELETIONS } from "../deletions";
import {
  appendMatterEvent,
  displayStatusOf,
  matterNowOfLegacy,
  projectMatterEvents,
  readMattersNow,
  uncarriedOpenMattersOf,
} from "./matter-events";
import { appendMatter } from "./matter-store";

const ID = "matter_00000000000a";
const RAW = "msg:whatsapp|w1";
const RAW_LATER = "msg:whatsapp|w2";
const READING = "obs_000000000010";

let n = 0;
/** One event, parsed, its id the next in order. */
const ev = (e: Record<string, unknown>) => {
  n += 1;
  return MatterEvent.parse({
    by: "model",
    id: `mev_${n.toString(16).padStart(12, "0")}`,
    matterId: ID,
    ...e,
  });
};

const opened = () =>
  ev({
    at: "2026-12-01T09:00:00Z",
    by: "owner",
    goal: "Get the deposit back from the landlord",
    kind: "opened",
    origin: "ask",
    primary: { at: "2026-12-01T08:00:00Z", ref: RAW },
    said: "get my deposit back",
  });

const watch = (at: string, until?: string) =>
  ev({
    at,
    kind: "watch",
    watch: {
      ends: true,
      expects: "The landlord's transfer of the deposit",
      triggers: [{ person: "person:landlord-one" }],
      ...(until && { until }),
    },
  });

const fold = (events: MatterEvent[]) => {
  const { matters, refused } = projectMatterEvents(events);
  return { m: matters[0], refused };
};

test("matter-event-reopen-beats-stale-model-close: a model close after his reopen needs a raw ref newer than it", () => {
  const close = (at: string, ref: string, refAt: string) =>
    ev({ at, ending: "done", kind: "closed", refs: [{ at: refAt, ref }] });
  const first = close("2026-12-02T09:00:00Z", RAW, "2026-12-02T08:00:00Z");
  const reopen = ev({
    at: "2026-12-03T09:00:00Z",
    by: "owner",
    kind: "reopened",
  });
  const stale = close("2026-12-04T09:00:00Z", RAW, "2026-12-02T08:00:00Z");
  const reading = close(
    "2026-12-04T10:00:00Z",
    READING,
    "2026-12-04T08:00:00Z"
  );
  const fresh = close(
    "2026-12-05T09:00:00Z",
    RAW_LATER,
    "2026-12-05T08:00:00Z"
  );

  const reopened = fold([opened(), first, reopen, stale, reading]);
  expect(reopened.m?.lifecycle).toBe("open");
  expect(reopened.refused).toEqual([stale.id, reading.id]);

  const closed = fold([opened(), first, reopen, stale, fresh]);
  expect(closed.m?.lifecycle).toBe("closed");
  expect(closed.m?.closed).toEqual({
    at: "2026-12-05T09:00:00Z",
    ending: "done",
    proof: "model",
    refs: [{ at: "2026-12-05T08:00:00Z", ref: RAW_LATER }],
  });
});

test("matter-event-owner-control-beats-model: his event on a field beats Life's later ones until his next", () => {
  const mode = (at: string, by: string, value: string) =>
    ev({ action: "mode", at, by, kind: "control", mode: value });
  const goal = (at: string, by: string, value: string) =>
    ev({ at, by, kind: "pin", pin: { field: "goal", value } });
  const lateMode = mode("2026-12-03T09:00:00Z", "model", "handle");
  const lateGoal = goal("2026-12-03T10:00:00Z", "model", "Model's goal");
  const { m, refused } = fold([
    opened(),
    mode("2026-12-02T09:00:00Z", "owner", "out"),
    goal("2026-12-02T10:00:00Z", "owner", "His goal"),
    lateMode,
    lateGoal,
    mode("2026-12-04T09:00:00Z", "owner", "tell"),
  ]);
  expect(refused).toEqual([lateMode.id, lateGoal.id]);
  expect(m?.mode).toBe("tell");
  expect(m?.goal).toBe("His goal");

  // His close holds the lifecycle: a model reopen is refused; his hand-back gives control back.
  const reopen = ev({
    at: "2026-12-05T09:00:00Z",
    kind: "reopened",
    refs: [{ at: "2026-12-05T08:00:00Z", ref: RAW_LATER }],
  });
  const held = fold([
    opened(),
    ev({
      action: "take",
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      kind: "control",
    }),
    ev({
      action: "hand_back",
      at: "2026-12-03T09:00:00Z",
      by: "owner",
      kind: "control",
    }),
    ev({
      at: "2026-12-04T09:00:00Z",
      by: "owner",
      ending: "dropped",
      kind: "closed",
    }),
    reopen,
  ]);
  expect(held.refused).toEqual([reopen.id]);
  expect(held.m).toMatchObject({
    closed: { ending: "dropped", proof: "owner", refs: [] },
    control: "life",
    lifecycle: "closed",
  });
});

test("a matter's events fold its steps and watch; refused: events before it opens, a second open, Life on a reading alone", () => {
  const early = watch("2026-11-30T09:00:00Z");
  const again = opened();
  const onReading = ev({
    at: "2026-12-01T11:00:00Z",
    kind: "step",
    owes: "life",
    refs: [{ at: "2026-12-01T10:00:00Z", ref: READING }],
    text: "Ask the landlord for the date",
  });
  const step = ev({
    at: "2026-12-01T10:00:00Z",
    by: "owner",
    kind: "step",
    owes: "owner",
    text: "Send the landlord the inventory",
  });
  const { m, refused } = fold([
    early,
    opened(),
    again,
    step,
    onReading,
    watch("2026-12-01T12:00:00Z", "2026-12-20T00:00:00Z"),
    ev({
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      ending: "done",
      kind: "step_ended",
      step: step.id,
    }),
  ]);
  expect(refused).toEqual([early.id, again.id, onReading.id]);
  expect(m?.steps).toEqual([
    {
      ending: "done",
      id: step.id,
      owes: "owner",
      refs: [],
      text: "Send the landlord the inventory",
    },
  ]);
  expect(m?.watch).toMatchObject({
    since: "2026-12-01T12:00:00Z",
    until: "2026-12-20T00:00:00Z",
  });
  expect(m?.lastEventAt).toBe("2026-12-02T09:00:00Z");
});

test("the schema: Life cites a ref, only his events carry `said`, an ending watch is narrow", () => {
  const base = {
    at: "2026-12-01T09:00:00Z",
    id: "mev_000000000fff",
    matterId: ID,
  };
  const isValid = (e: Record<string, unknown>) =>
    MatterEvent.safeParse({ ...base, ...e }).success;
  expect(isValid({ by: "model", ending: "done", kind: "closed" })).toBe(false);
  expect(isValid({ by: "owner", ending: "done", kind: "closed" })).toBe(true);
  expect(
    isValid({
      by: "model",
      kind: "reopened",
      refs: [{ at: base.at, ref: RAW }],
      said: "reopen it",
    })
  ).toBe(false);
  expect(isValid({ action: "snooze", by: "owner", kind: "control" })).toBe(
    false
  );
  expect(
    isValid({
      by: "model",
      kind: "watch",
      watch: {
        ends: true,
        expects: "Any mail",
        triggers: [{ channels: ["gmail"] }],
      },
    })
  ).toBe(false);
});

test("display status and the open-matter invariant come from the matter's own events", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const bare = fold([opened()]).m;
  const waiting = fold([
    opened(),
    watch("2026-12-09T00:00:00Z", "2026-12-20T00:00:00Z"),
  ]).m;
  const stuck = fold([
    opened(),
    watch("2026-12-02T00:00:00Z", "2026-12-05T00:00:00Z"),
  ]).m;
  const closing = fold([
    opened(),
    ev({
      at: "2026-12-09T00:00:00Z",
      kind: "closing",
      refs: [{ at: "2026-12-08T00:00:00Z", ref: RAW_LATER }],
    }),
  ]).m;
  if (!(bare && waiting && stuck && closing)) {
    throw new Error("expected four matters");
  }
  expect(displayStatusOf(bare, now)).toBe("moving");
  expect(displayStatusOf(bare, new Date("2026-12-30T00:00:00Z"))).toBe(
    "dormant"
  );
  expect(displayStatusOf(waiting, now)).toBe("waiting");
  expect(displayStatusOf(stuck, now)).toBe("stuck");
  expect(displayStatusOf(closing, now)).toBe("closing");

  expect(uncarriedOpenMattersOf([bare, waiting, closing], () => false)).toEqual(
    [bare]
  );
  expect(uncarriedOpenMattersOf([bare], (id) => id === ID)).toEqual([]);
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const legacy = Matter.parse({
  areas: [],
  at: "2026-12-01T09:00:00Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Get the deposit back from the landlord",
  id: ID,
  impact: "high",
  matterKey: "deposit-back",
  people: ["person:landlord-one"],
  policyHash: "abcdef0123456789",
  primarySource: RAW,
  projects: [],
  rev: 1,
  schemaVersion: 1,
  sources: [
    { at: "2026-12-01T08:00:00Z", channel: "whatsapp", sourceRef: RAW },
  ],
  state: "open",
  steps: [
    { kind: "promise", ref: READING },
    { kind: "news", ref: RAW },
  ],
  title: "Deposit back",
});

test("the adapter reads a legacy version as MatterNow and writes his controls through today's store", () => {
  expect(matterNowOfLegacy(legacy)).toEqual({
    control: "life",
    goal: "Get the deposit back from the landlord",
    id: ID,
    lastEventAt: "2026-12-01T09:00:00Z",
    legacy: { file: "matter-versions.jsonl", rev: 1 },
    lifecycle: "open",
    origin: "inferred",
    people: ["person:landlord-one"],
    primary: { at: "2026-12-01T08:00:00Z", ref: RAW },
    projects: [],
    splitInto: [],
    steps: [
      {
        id: READING,
        owes: "owner",
        refs: [{ at: "2026-12-01T09:00:00Z", ref: READING }],
      },
    ],
  });

  const dir = mkdtempSync(join(tmpdir(), "life-matter-events-"));
  dirs.push(dir);
  const file = join(dir, "matter-versions.jsonl");
  appendMatter(legacy, file);

  const take = appendMatterEvent(
    {
      action: "take",
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      kind: "control",
      matterId: ID,
    },
    file
  );
  expect(take).toMatchObject({ isWritten: true, matter: { control: "owner" } });
  const done = appendMatterEvent(
    {
      at: "2026-12-03T09:00:00Z",
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: ID,
      refs: [],
    },
    file
  );
  expect(done).toMatchObject({
    matter: { closed: { ending: "done", proof: "owner" }, lifecycle: "closed" },
  });
  expect(readMattersNow(NO_DELETIONS, file)[0]?.lifecycle).toBe("closed");

  expect(
    appendMatterEvent(
      {
        at: "2026-12-03T10:00:00Z",
        by: "model",
        kind: "closing",
        matterId: ID,
        refs: [{ at: "2026-12-03T08:00:00Z", ref: RAW_LATER }],
      },
      file
    )
  ).toEqual({ refused: "not_in_legacy_store" });
  expect(
    appendMatterEvent(
      {
        at: "2026-12-03T10:00:00Z",
        by: "owner",
        kind: "reopened",
        matterId: "matter_00000000000b",
        refs: [],
      },
      file
    )
  ).toEqual({ refused: "no_such_matter" });
});

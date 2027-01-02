import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MatterEvent, matterKeyOf } from "../../records/matter-event";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  eventsOfSeed,
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { recordMatterControl } from "./matter-controls";
import {
  isClosedMatterNow,
  isClosingMatter,
  isEventDeleted,
  isOpenMatter,
  projectMatterEvents,
  readMatterLog,
  recordInstantsNow,
  uncarriedOpenMattersOf,
} from "./matter-events";
import { appendMatterEvent, appendMatterEvents } from "./matter-writer";

const ID = "matter_00000000000a";
const RAW = "msg:whatsapp|w1";
const RAW_MID = "msg:whatsapp|w3";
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

/** Any reply of the landlord's wakes a reread; only the transfer itself would end it. */
const watchOf = (at: string, until?: string) =>
  ev({
    at,
    kind: "watch",
    watch: {
      ends: false,
      expects: "The landlord's transfer of the deposit",
      triggers: [{ person: "person:landlord-one" }],
      ...(typeof until === "string" && until !== "" && { until }),
    },
  });

/** Each record's own instant, as the caller reads it from the record. */
const INSTANTS: Record<string, string> = {
  [RAW]: "2026-12-01T08:00:00Z",
  [RAW_MID]: "2026-12-02T08:00:00Z",
  [RAW_LATER]: "2026-12-05T08:00:00Z",
};

const fold = (events: MatterEvent[]) => {
  const { matters, refused } = projectMatterEvents(
    events,
    (ref) => INSTANTS[ref],
    NO_DELETIONS
  );
  return { m: matters[0], refused };
};

test("matter-event-reopen-beats-stale-model-close: a model close after his reopen needs a raw record newer than it, by the record's own instant", () => {
  const close = (at: string, ref: string, refAt: string) =>
    ev({ at, ending: "done", kind: "closed", refs: [{ at: refAt, ref }] });
  const first = close("2026-12-02T09:00:00Z", RAW_MID, "2026-12-02T08:00:00Z");
  const reopen = ev({
    at: "2026-12-03T09:00:00Z",
    by: "owner",
    kind: "reopened",
  });
  // Re-dated: the event claims the old record is newer than the reopen; its own instant says otherwise.
  const stale = close("2026-12-04T09:00:00Z", RAW_MID, "2026-12-04T08:00:00Z");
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
  const snooze = (at: string, by: string, until: string) =>
    ev({ action: "snooze", at, by, kind: "control", until });
  const feedback = (at: string, by: string, value: string | null) =>
    ev({ action: "feedback", at, by, feedback: value, kind: "control" });
  const lateSnooze = snooze(
    "2026-12-03T09:00:00Z",
    "model",
    "2026-12-20T09:00:00Z"
  );
  const lateFeedback = feedback("2026-12-03T10:00:00Z", "model", "useful");
  const { m, refused } = fold([
    opened(),
    snooze("2026-12-02T09:00:00Z", "owner", "2026-12-06T09:00:00Z"),
    feedback("2026-12-02T10:00:00Z", "owner", "not_useful"),
    lateSnooze,
    lateFeedback,
    snooze("2026-12-04T09:00:00Z", "owner", "2026-12-08T09:00:00Z"),
  ]);
  expect(refused).toEqual([lateSnooze.id, lateFeedback.id]);
  expect(m?.snoozedUntil).toBe("2026-12-08T09:00:00Z");
  expect(m?.feedback).toBe("not_useful");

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

test("matter-event-owner-goal-and-ending-win: reject_close unions rejectedClosures without clearing snooze; his ending corrects Life's", () => {
  const firstReject = ev({
    action: "reject_close",
    at: "2026-12-02T10:00:00Z",
    by: "owner",
    kind: "control",
    rejectedRefs: ["msg:whatsapp|old-close"],
  });
  const snooze = ev({
    action: "snooze",
    at: "2026-12-02T11:00:00Z",
    by: "owner",
    kind: "control",
    until: "2026-12-10T09:00:00Z",
  });
  const rejectClose = ev({
    action: "reject_close",
    at: "2026-12-03T09:00:00Z",
    by: "owner",
    kind: "control",
    rejectedRefs: ["msg:whatsapp|new-close"],
  });
  const dismissed = ev({
    action: "dismissed",
    at: "2026-12-03T10:00:00Z",
    by: "owner",
    kind: "control",
  });
  const folded = fold([opened(), firstReject, snooze, rejectClose, dismissed]);
  expect(folded.refused).toEqual([]);
  expect(folded.m?.goal).toBe("Get the deposit back from the landlord");
  expect(folded.m?.rejectedClosures).toEqual([
    "msg:whatsapp|old-close",
    "msg:whatsapp|new-close",
  ]);
  expect(folded.m?.snoozedUntil).toBe("2026-12-10T09:00:00Z");
  expect(folded.m?.dismissedAt).toBe("2026-12-03T10:00:00Z");

  const cites = [{ at: "2026-12-05T08:00:00Z", ref: RAW_LATER }];
  const close = (by: string, ending: string, at: string) =>
    ev({ at, by, ending, kind: "closed", refs: by === "owner" ? [] : cites });
  const modelFirst = fold([
    opened(),
    close("model", "done", "2026-12-05T09:00:00Z"),
    close("owner", "dropped", "2026-12-06T09:00:00Z"),
  ]);
  expect(modelFirst.m?.closed).toMatchObject({
    ending: "dropped",
    proof: "owner",
  });
  const late = close("model", "done", "2026-12-06T09:00:00Z");
  const ownerFirst = fold([
    opened(),
    close("owner", "dropped", "2026-12-05T09:00:00Z"),
    late,
  ]);
  expect(ownerFirst.refused).toEqual([late.id]);
  expect(ownerFirst.m?.closed).toMatchObject({
    ending: "dropped",
    proof: "owner",
  });

  const step = ev({
    at: "2026-12-02T09:00:00Z",
    by: "owner",
    kind: "step",
    owes: "owner",
    text: "Send the landlord the inventory",
  });
  const end = (by: string, ending: string, at: string) =>
    ev({
      at,
      by,
      ending,
      kind: "step_ended",
      refs: by === "owner" ? [] : cites,
      step: step.id,
    });
  const stepModelFirst = fold([
    opened(),
    step,
    end("model", "done", "2026-12-05T09:00:00Z"),
    end("owner", "dropped", "2026-12-06T09:00:00Z"),
  ]);
  expect(stepModelFirst.m?.steps[0]).toMatchObject({
    endedBy: "owner",
    ending: "dropped",
  });
  const lateEnd = end("model", "done", "2026-12-06T09:00:00Z");
  const stepOwnerFirst = fold([
    opened(),
    step,
    end("owner", "dropped", "2026-12-05T09:00:00Z"),
    lateEnd,
  ]);
  expect(stepOwnerFirst.refused).toEqual([lateEnd.id]);
  expect(stepOwnerFirst.m?.steps[0]).toMatchObject({ ending: "dropped" });
});

test("matter-event-merge-split-guards: a merged matter is never reopened; none merges or splits into itself", () => {
  const reopen = ev({
    at: "2026-12-03T09:00:00Z",
    by: "owner",
    kind: "reopened",
  });
  const merged = fold([
    opened(),
    ev({
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      into: "matter_00000000000b",
      kind: "merged_into",
    }),
    reopen,
  ]);
  expect(merged.refused).toEqual([reopen.id]);
  expect(merged.m).toMatchObject({
    lifecycle: "closed",
    mergedInto: "matter_00000000000b",
  });
  const base = {
    at: "2026-12-01T09:00:00Z",
    by: "owner",
    id: "mev_000000000ffe",
    matterId: ID,
  };
  expect(
    MatterEvent.safeParse({ ...base, into: ID, kind: "merged_into" }).success
  ).toBe(false);
  expect(
    MatterEvent.safeParse({
      ...base,
      into: ["matter_00000000000b", ID],
      kind: "split",
    }).success
  ).toBe(false);
});

// Regression case: matter-watch-unchanged-preserves-since: the same watch again keeps its `since`, so a reply between
// the two is still heard; Life's re-emit changes nothing and is refused, his own is kept; a changed watch moves it.
describe("matter-watch-unchanged-preserves-since", () => {
  it("keeps since on the same watch again and moves it on a changed one", () => {
    const first = watchOf("2026-12-01T12:00:00Z");
    const again = watchOf("2026-12-01T14:00:00Z");
    const hisAgain = {
      ...watchOf("2026-12-01T15:00:00Z"),
      by: "owner" as const,
    };
    const { m, refused } = fold([opened(), first, again, hisAgain]);
    expect(refused).toStrictEqual([again.id]);
    expect(m?.watch?.since).toBe("2026-12-01T12:00:00Z");
    const moved = watchOf("2026-12-01T16:00:00Z", "2026-12-20T00:00:00Z");
    expect(fold([opened(), first, moved]).m?.watch?.since).toBe(
      "2026-12-01T16:00:00Z"
    );
  });
});

test("a matter's events fold its steps and watch; refused: events before it opens, a second open, Life on a reading alone", () => {
  const early = watchOf("2026-11-30T09:00:00Z");
  const again = opened();
  const onReadingOpen = ev({
    at: "2026-12-01T09:00:00Z",
    goal: "Pay the landlord",
    kind: "opened",
    matterId: "matter_00000000000c",
    origin: "inferred",
    primary: { at: "2026-12-01T08:00:00Z", ref: READING },
  });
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
  const withWatch = [
    early,
    opened(),
    onReadingOpen,
    again,
    step,
    onReading,
    watchOf("2026-12-01T12:00:00Z", "2026-12-20T00:00:00Z"),
  ];
  expect(fold(withWatch).m?.watch).toMatchObject({
    since: "2026-12-01T12:00:00Z",
    until: "2026-12-20T00:00:00Z",
  });
  const { m, refused } = fold([
    ...withWatch,
    ev({
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      ending: "done",
      kind: "step_ended",
      step: step.id,
    }),
  ]);
  expect(refused).toEqual([early.id, onReadingOpen.id, again.id, onReading.id]);
  expect(m?.steps).toEqual([
    {
      endedBy: "owner",
      ending: "done",
      id: step.id,
      owes: "owner",
      refs: [],
      text: "Send the landlord the inventory",
    },
  ]);
  expect(m?.lifecycle).toBe("closed");
  expect(m?.watch).toBeUndefined();
  expect(m?.lastEventAt).toBe("2026-12-02T09:00:00Z");
});

test("matter-event-ending-watch-needs-ending-filter: Life cites a ref, only his events carry `said`, a watch ends a matter only on the ending itself", () => {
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
  const deposit = (ends: boolean, trigger: Record<string, unknown>) =>
    isValid({
      by: "model",
      kind: "watch",
      watch: { ends, expects: "The deposit back", triggers: [trigger] },
    });
  const landlord = { person: "person:landlord-one" };
  // Any reply of the landlord's (an unrelated one too) only wakes a reread.
  expect(deposit(true, landlord)).toBe(false);
  expect(deposit(false, landlord)).toBe(true);
  // The transfer itself, within its bounds, or the landlord's words saying it was sent, may end it.
  expect(
    deposit(true, {
      above: 900,
      below: 1100,
      channels: ["payments"],
      quantity: "amount",
    })
  ).toBe(true);
  expect(
    deposit(true, { ...landlord, text_matches: "deposit (sent|transferred)" })
  ).toBe(true);
  // Blank or match-all words match any reply ("Hello" too): no ending.
  for (const text_matches of ["", "  ", ".*", "deposit|", "x?"]) {
    expect(deposit(true, { ...landlord, text_matches })).toBe(false);
  }
});

test("the open-matter invariant comes from the matter's own events", () => {
  const bare = fold([opened()]).m;
  const waiting = fold([
    opened(),
    watchOf("2026-12-09T00:00:00Z", "2026-12-20T00:00:00Z"),
  ]).m;
  const stuck = fold([
    opened(),
    watchOf("2026-12-02T00:00:00Z", "2026-12-05T00:00:00Z"),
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

const seedDeposit: MatterSeed = {
  at: "2026-12-01T09:00:00Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Get the deposit back from the landlord",
  id: ID,
  impact: "high",
  matterKey: "deposit-back",
  people: ["person:landlord-one"],
  policyHash: "abcdef0123456789",
  primary: { at: "2026-12-01T08:00:00Z", channel: "whatsapp", ref: RAW },
  steps: [{ kind: "promise", ref: READING }],
  title: "Deposit back",
};

test("his controls on a seeded matter are his events; reopening a missing matter is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-events-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  seedMatterEvents([seedDeposit], file);
  const opts = { file };
  const logged = () =>
    projectMatterEvents(
      readMatterLog(opts.file),
      recordInstantsNow(),
      NO_DELETIONS
    ).matters[0];

  recordMatterControl(
    ID,
    { kind: "take" },
    { file, now: new Date("2026-12-02T09:00:00Z") }
  );
  expect(logged()).toMatchObject({ control: "owner", lifecycle: "open" });
  // Parity check: matterNowFixture matches projectMatterEvents(eventsOfSeed(seed)).
  const fixture = matterNowFixture(seedDeposit);
  const folded = projectMatterEvents(
    eventsOfSeed(seedDeposit),
    recordInstantsNow(),
    NO_DELETIONS
  ).matters[0];
  if (folded === undefined) {
    throw new Error("expected folded matter");
  }
  expect({
    ...fixture,
    steps: fixture.steps.map(({ id: _, ...s }) => s),
  }).toEqual({ ...folded, steps: folded.steps.map(({ id: _, ...s }) => s) });
  recordMatterControl(
    ID,
    { kind: "handled" },
    { file, now: new Date("2026-12-06T09:00:00Z") }
  );
  expect(logged()).toMatchObject({
    closed: { ending: "done", proof: "owner" },
    lifecycle: "closed",
  });

  expect(
    appendMatterEvent(
      {
        at: "2026-12-03T10:00:00Z",
        by: "owner",
        kind: "reopened",
        matterId: "matter_00000000000b",
        refs: [],
      },
      opts
    )
  ).toEqual({ refused: "no_such_matter" });
});

// Re-homed live fold/guard regression cases:
// - attention-deletion-freezes-matter: a deleted ref's opening drops the matter; a later non-owner event cannot resurrect it.
// - attention-stale-write-over-his-control: his close stands against a model's later revision without new evidence.
// - ending-asked-on-own-line: Life's close or closing on the raising line alone is refused; done-on-a-line-of-its-day allows another raw line of the same day.
// - links-2-late-answer: an answer arriving after opening closes it when citing the later raw line.
test("rehomed fold guards: attention-deletion-freezes-matter, attention-stale-write-over-his-control, ending-asked-on-own-line, done-on-a-line-of-its-day, links-2-late-answer", () => {
  const open = ev({
    at: "2026-12-01T09:00:00Z",
    goal: "Get the deposit back",
    kind: "opened",
    origin: "inferred",
    people: ["person:landlord-one"],
    primary: { at: "2026-12-01T08:00:00Z", channel: "whatsapp", ref: RAW },
    projects: [],
  });
  // attention-deletion-freezes-matter
  const del = { ...NO_DELETIONS, refs: new Set([RAW]) };
  const deleted = projectMatterEvents(
    [
      open,
      ev({
        at: "2026-12-02T09:00:00Z",
        kind: "revised",
        refs: [{ at: "2026-12-02T08:00:00Z", ref: RAW_MID }],
        title: "Still here",
      }),
    ].filter((e) => !isEventDeleted(e, del)),
    () => undefined,
    del
  );
  expect(deleted.matters).toEqual([]);
  // ending-asked-on-own-line: closing on raising line alone is refused
  const onOwn = ev({
    at: "2026-12-01T10:00:00Z",
    kind: "closing",
    refs: [{ at: "2026-12-01T08:00:00Z", ref: RAW }],
  });
  const ownFold = projectMatterEvents(
    [open, onOwn],
    () => undefined,
    NO_DELETIONS
  );
  expect(ownFold.refused).toContain(onOwn.id);
  // done-on-a-line-of-its-day & links-2-late-answer: another raw line on the same day or later closes cleanly
  const closeSameDay = ev({
    at: "2026-12-01T12:00:00Z",
    ending: "done",
    kind: "closed",
    refs: [{ at: "2026-12-01T08:00:00Z", ref: RAW_LATER }],
  });
  const closedFold = projectMatterEvents(
    [open, closeSameDay],
    () => undefined,
    NO_DELETIONS
  );
  expect(closedFold.refused).toEqual([]);
  expect(closedFold.matters[0]?.lifecycle).toBe("closed");
  // attention-stale-write-over-his-control: owner's drop is not overwritten by a model's later revise
  const hisDrop = ev({
    at: "2026-12-02T10:00:00Z",
    by: "owner",
    ending: "dropped",
    kind: "closed",
    refs: [],
  });
  const staleRevise = ev({
    at: "2026-12-02T11:00:00Z",
    by: "model",
    kind: "revised",
    refs: [{ at: "2026-12-01T08:00:00Z", ref: RAW }],
    title: "Stale overwrite",
  });
  const ctrlFold = projectMatterEvents(
    [open, hisDrop, staleRevise],
    () => undefined,
    NO_DELETIONS
  );
  expect(ctrlFold.matters[0]?.lifecycle).toBe("closed");
  expect(ctrlFold.matters[0]?.closed?.ending).toBe("dropped");
});

test("matter-event-raising-line-plus-reading: Life's close citing the raising line beside its own reading is refused", () => {
  const onRaisingAndReading = (kind: "closed" | "closing") =>
    ev({
      at: "2026-12-03T10:00:00Z",
      kind,
      ...(kind === "closed" && { ending: "done" }),
      refs: [
        { at: "2026-12-01T08:00:00Z", ref: RAW },
        { at: "2026-12-02T08:00:00Z", ref: READING },
      ],
    });
  const closing = onRaisingAndReading("closing");
  const closed = onRaisingAndReading("closed");
  const { m, refused } = fold([opened(), closing, closed]);
  expect(refused).toEqual([closing.id, closed.id]);
  expect(m?.lifecycle).toBe("open");
  // Another raw line beside them proves it.
  const proved = ev({
    at: "2026-12-03T10:00:00Z",
    ending: "done",
    kind: "closed",
    refs: [
      { at: "2026-12-01T08:00:00Z", ref: RAW },
      { at: "2026-12-02T08:00:00Z", ref: RAW_MID },
    ],
  });
  expect(fold([opened(), proved]).m?.lifecycle).toBe("closed");
});

test("isOpenMatter and isClosingMatter: one lifecycle rule", () => {
  const open = fold([opened()]).m;
  const closing = fold([
    opened(),
    ev({
      at: "2026-12-03T10:00:00Z",
      kind: "closing",
      refs: [{ at: "2026-12-02T08:00:00Z", ref: RAW_MID }],
    }),
  ]).m;
  const closed = fold([
    opened(),
    ev({
      at: "2026-12-03T10:00:00Z",
      by: "owner",
      ending: "done",
      kind: "closed",
    }),
  ]).m;
  const merged = fold([
    opened(),
    ev({
      at: "2026-12-03T10:00:00Z",
      by: "owner",
      into: "matter_00000000000b",
      kind: "merged_into",
    }),
  ]).m;
  if (!(open && closing && closed && merged)) {
    throw new Error("expected four matters");
  }
  expect(isOpenMatter(open)).toBe(true);
  expect(isOpenMatter(closing)).toBe(false);
  expect(isOpenMatter(closed)).toBe(false);
  expect(isOpenMatter(merged)).toBe(false);
  expect(isClosingMatter(open)).toBe(false);
  expect(isClosingMatter(closing)).toBe(true);
  expect(isClosingMatter(closed)).toBe(false);
  expect(isClosingMatter(merged)).toBe(false);
  expect(isClosedMatterNow(open)).toBe(false);
  expect(isClosedMatterNow(closing)).toBe(false);
  expect(isClosedMatterNow(closed)).toBe(true);
  expect(isClosedMatterNow(merged)).toBe(false);
  expect(isClosedMatterNow(undefined)).toBe(false);
  expect(isClosedMatterNow(null)).toBe(false);
});

// Regression case: matter-key-shared-fallback
test("matter-key-shared-fallback: matterKeyOf uses the shared identity for explicit and absent keys", () => {
  const { m } = fold([opened()]);
  if (!m) {
    throw new Error("expected opened matter");
  }
  for (const matterKey of [undefined, "refund"]) {
    const reading = { ...m, matterKey };
    const key = matterKey ?? `matter:${m.id}`;
    expect(matterKeyOf(reading)).toBe(key);
  }
});

// Regression case: batch-folds-once, carried-check-on-every-write, owner-event-never-refused
test("batch-folds-once & carried-check-on-every-write: appendMatterEvents validates revisions, carriers, and never refuses owner events", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-batch-"));
  const file = join(dir, "matter-log.jsonl");
  try {
    const raw = { at: "2026-12-01T09:00:00Z", ref: RAW };
    const evidence = new Map([[RAW, { text: "Pay deposit 250 EUR" }]]);
    // Model batch without carrier (no watch, no owner step, no lease) is refused as uncarried.
    const uncarried = appendMatterEvents(
      [
        {
          at: "2026-12-01T10:00:00Z",
          by: "model",
          goal: "Deposit",
          kind: "opened",
          matterId: ID,
          origin: "inferred",
          people: [],
          primary: raw,
          projects: [],
        },
      ],
      { d: NO_DELETIONS, evidence, file, hasLiveLease: () => false }
    );
    expect(uncarried.events).toEqual([]);
    expect(uncarried.refused[0]?.reason).toBe("uncarried");

    // Owner event without carrier is never refused (owner-event-never-refused).
    const ownerRes = appendMatterEvents(
      [
        {
          at: "2026-12-01T10:00:00Z",
          by: "owner",
          goal: "Deposit",
          kind: "opened",
          matterId: ID,
          origin: "ask",
          people: [],
          primary: raw,
          projects: [],
        },
      ],
      { d: NO_DELETIONS, file, hasLiveLease: () => false }
    );
    expect(ownerRes.events).toHaveLength(1);

    // Stale expectedRevision is refused cleanly.
    const stale = appendMatterEvents(
      [
        {
          at: "2026-12-01T11:00:00Z",
          by: "owner",
          kind: "step",
          matterId: ID,
          owes: "owner",
          refs: [raw],
          stepKind: "to_do",
          text: "Chase deposit",
        },
      ],
      {
        d: NO_DELETIONS,
        expectedRevisions: new Map([[ID, 99]]),
        file,
      }
    );
    expect(stale.refused[0]?.reason).toBe("stale");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

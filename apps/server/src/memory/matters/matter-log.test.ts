import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJsonl } from "../../core/files";
import { LedgerEntry } from "../../records/ledger-entry";
import type { MatterNow } from "../../records/matter-event";
import { Matter } from "../../records/matter-version";
import { action } from "../../test-data/record-fixtures";
import { copyMatchOf } from "../delete-from-memory";
import { type HoldsDeleted, NO_DELETIONS } from "../deletions";
import { LEDGER } from "../memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as messageById from "../message-by-id";
import { appendMatterAsEvents } from "./matter-carry";
import {
  endMatterSteps,
  endStepsOnRecords,
  recordMatterControl,
  restoreMatter,
} from "./matter-controls";
import {
  appendMatterEvent,
  matterEventsReachedOf,
  projectMatterLog,
  readMatterLog,
} from "./matter-events";
import { readOpenMattersIndexed } from "./matter-index";
import { matterOfNow } from "./matter-legacy";
import type { FreshRead } from "./matter-support";

// The matter log (`memory/matter-log.jsonl`): its writer, its incremental read, deletions per event, and the legacy
// store's versions carried into it.

const ID = "matter_00000000000a";
const RAISED = "msg:whatsapp|w1";
const PAID = "msg:whatsapp|w2";
const LATER = "msg:whatsapp|w3";
const READING = "obs_000000000010";

/** Each record's own instant: a recording's turns can share one. */
const INSTANTS: Record<string, string> = {
  [LATER]: "2026-12-05T08:00:00Z",
  [PAID]: "2026-12-01T08:00:00Z",
  [RAISED]: "2026-12-01T08:00:00Z",
};
const instantOf = (ref: string) => INSTANTS[ref];

/** What a run read: someone's own words for each message. */
const evidence = new Map<string, FreshRead>([
  [RAISED, { text: "I'll give you the 20 euros back tomorrow" }],
  [PAID, { text: "Here are your 20 euros, thanks!" }],
  [LATER, { text: "All settled between us" }],
  [READING, { record: "derived", summary: "He owes Ana 20 euros" }],
]);

const dirs: string[] = [];
afterEach(() => {
  rmSync(LEDGER, { force: true });
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-log-"));
  dirs.push(dir);
  return dir;
};

/** A log in a fresh folder, with the opening of his ask on `RAISED`. */
function openedLog() {
  const dir = tempDir();
  const opts = {
    d: NO_DELETIONS,
    evidence,
    file: join(dir, "matter-log.jsonl"),
    instantOf,
  };
  const opened = appendMatterEvent(
    {
      at: "2026-12-01T09:00:00Z",
      by: "owner",
      goal: "Give Ana her 20 euros back",
      kind: "opened",
      matterId: ID,
      origin: "ask",
      people: [],
      primary: { at: "2026-12-01T08:00:00Z", ref: RAISED },
      projects: [],
      said: "remind me to pay Ana back",
    },
    opts
  );
  expect(opened).toMatchObject({ matter: { lifecycle: "open" } });
  return { dir, opts };
}

const step = (at: string, ref: string, text = "Pay Ana back") => ({
  at,
  by: "model" as const,
  kind: "step" as const,
  matterId: ID,
  owes: "owner" as const,
  refs: [{ at: INSTANTS[ref] ?? at, ref }],
  text,
});

const close = (at: string, ref: string) => ({
  at,
  by: "model" as const,
  ending: "done" as const,
  kind: "closed" as const,
  matterId: ID,
  refs: [{ at: INSTANTS[ref] ?? at, ref }],
});

test("matter-log-append-read: one line per event, re-read only when the file grew", () => {
  const { opts } = openedLog();
  const first = readMatterLog(opts.file);
  expect(readMatterLog(opts.file)).toBe(first);
  expect(
    appendMatterEvent(step("2026-12-01T10:00:00Z", RAISED), opts)
  ).toMatchObject({
    matter: { steps: [{ owes: "owner", text: "Pay Ana back" }] },
  });
  const grown = readMatterLog(opts.file);
  expect(grown).not.toBe(first);
  expect(first).toHaveLength(1);
  expect(grown.map((e) => e.kind)).toEqual(["opened", "step"]);
  expect(readFileSync(opts.file, "utf8").trim().split("\n")).toHaveLength(2);
});

test("matter-log-model-write-rests-on-its-run: no evidence, Life's reading alone, or a made-up number is refused, nothing written", () => {
  const { opts } = openedLog();
  const at = "2026-12-01T10:00:00Z";
  expect(
    appendMatterEvent(step(at, PAID), { ...opts, evidence: undefined })
  ).toEqual({
    refused: "unverified",
  });
  expect(appendMatterEvent(step(at, READING), opts)).toEqual({
    refused: "derived_only",
  });
  expect(appendMatterEvent(step(at, PAID, "Pay Ana 250 euros"), opts)).toEqual({
    refused: "number_not_in_source",
  });
  expect(readMatterLog(opts.file)).toHaveLength(1);
  expect(
    appendMatterEvent(
      { ...step(at, PAID), matterId: "matter_00000000000b" },
      opts
    )
  ).toEqual({ refused: "no_such_matter" });
});

test("matter-log-close-on-a-line-of-its-day: Life closes on another line of the raising instant, never on the raising line alone", () => {
  const { opts } = openedLog();
  expect(
    appendMatterEvent(close("2026-12-01T11:00:00Z", RAISED), opts)
  ).toEqual({
    refused: "not_accepted",
  });
  expect(
    appendMatterEvent(close("2026-12-01T11:00:00Z", PAID), opts)
  ).toMatchObject({
    matter: { closed: { ending: "done", proof: "model" }, lifecycle: "closed" },
  });
});

test("matter-log-owner-beats-model: legacy goal pin is ignored; his snooze holds against Life's; after his reopen Life closes only on a newer record", () => {
  const { opts } = openedLog();
  expect(
    appendMatterEvent(
      {
        at: "2026-12-02T08:00:00Z",
        by: "owner",
        kind: "pin",
        matterId: ID,
        pin: { field: "goal", value: "Ignored goal pin" },
      },
      opts
    )
  ).toMatchObject({ matter: { goal: "Give Ana her 20 euros back" } });
  expect(
    appendMatterEvent(
      {
        action: "snooze",
        at: "2026-12-02T08:30:00Z",
        by: "owner",
        kind: "control",
        matterId: ID,
        until: "2026-12-06T09:00:00Z",
      },
      opts
    )
  ).toMatchObject({ matter: { snoozedUntil: "2026-12-06T09:00:00Z" } });
  expect(
    appendMatterEvent(
      {
        action: "snooze",
        at: "2026-12-02T09:00:00Z",
        by: "model",
        kind: "control",
        matterId: ID,
        until: "2026-12-20T09:00:00Z",
      },
      opts
    )
  ).toEqual({
    refused: "not_accepted",
  });
  expect(
    appendMatterEvent(close("2026-12-02T10:00:00Z", PAID), opts)
  ).toMatchObject({
    matter: { lifecycle: "closed" },
  });
  expect(
    appendMatterEvent(
      {
        at: "2026-12-03T09:00:00Z",
        by: "owner",
        kind: "reopened",
        matterId: ID,
        refs: [],
      },
      opts
    )
  ).toMatchObject({ matter: { lifecycle: "open" } });
  expect(appendMatterEvent(close("2026-12-04T09:00:00Z", PAID), opts)).toEqual({
    refused: "not_accepted",
  });
  const fresh = appendMatterEvent(close("2026-12-05T09:00:00Z", LATER), opts);
  expect(fresh).toMatchObject({ matter: { lifecycle: "closed" } });
  // The read agrees with the writer; with no record instants known, Life's close after his reopen never holds.
  const [read] = projectMatterLog(NO_DELETIONS, instantOf, opts.file).matters;
  expect(read).toEqual("matter" in fresh ? fresh.matter : undefined);
  expect(
    projectMatterLog(NO_DELETIONS, undefined, opts.file).matters[0]?.lifecycle
  ).toBe("open");
});

test("matter-log-deletion-drops-one-event: a deleted record takes only the events citing it; the raising line takes the matter", () => {
  const { opts } = openedLog();
  appendMatterEvent(step("2026-12-01T10:00:00Z", PAID, "Pay Ana back"), opts);
  appendMatterEvent(step("2026-12-05T10:00:00Z", LATER, "Thank Ana"), opts);
  const gone = (refs: string[]) => ({ ...NO_DELETIONS, refs: new Set(refs) });

  const [kept] = projectMatterLog(gone([PAID]), instantOf, opts.file).matters;
  expect(kept?.steps.map((s) => s.text)).toEqual(["Thank Ana"]);
  const cut = {
    ...NO_DELETIONS,
    cuts: new Map([
      [LATER, [{ digest: "0".repeat(16), from: 0, ref: LATER, to: 3 }]],
    ]),
  };
  expect(
    projectMatterLog(cut, instantOf, opts.file).matters[0]?.steps
  ).toHaveLength(1);
  expect(
    projectMatterLog(gone([RAISED]), instantOf, opts.file).matters
  ).toEqual([]);

  const holdsThanks: HoldsDeleted = (texts) =>
    texts.some((t) => t?.includes("Thank Ana"));
  // The door takes by id the events citing what it reaches, or holding the deleted words in their own.
  const events = readMatterLog(opts.file);
  const idOf = (text: string) =>
    events.find((e) => e.kind === "step" && e.text === text)?.id ?? "";
  expect(
    matterEventsReachedOf((ref) => ref === PAID, holdsThanks, opts.file)
  ).toEqual([idOf("Pay Ana back"), idOf("Thank Ana")]);
  const byId = gone([idOf("Thank Ana")]);
  expect(
    projectMatterLog(byId, instantOf, opts.file).matters[0]?.steps
  ).toHaveLength(1);
});

test("matter-log-carry: a version of a matter the log holds carries in as narrow events; his control is his event", () => {
  const { opts } = openedLog();
  const carry = (m: Matter) =>
    appendMatterAsEvents(m, { by: "model", file: opts.file });
  const legacy = Matter.parse({
    areas: [],
    at: "2026-12-01T09:00:00Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Give Ana her 20 euros back",
    id: ID,
    impact: "low",
    matterKey: "pay-ana-back",
    people: [],
    policyHash: "abcdef0123456789",
    primarySource: RAISED,
    projects: [],
    rev: 1,
    schemaVersion: 1,
    sources: [
      { at: "2026-12-01T08:00:00Z", channel: "whatsapp", sourceRef: RAISED },
    ],
    state: "open",
    steps: [{ kind: "promise", ref: RAISED }],
    title: "Pay Ana back",
  });
  carry(legacy);
  const logged = () =>
    projectMatterLog(NO_DELETIONS, instantOf, opts.file).matters[0];
  expect(logged()?.steps.map((s) => s.refs[0]?.ref)).toEqual([RAISED]);
  const take = appendMatterEvent(
    {
      action: "take",
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      kind: "control",
      matterId: ID,
    },
    opts
  );
  expect(take).toMatchObject({ matter: { control: "owner" } });

  recordMatterControl(
    ID,
    { kind: "defer" },
    {
      file: opts.file,
      now: new Date("2026-12-03T09:00:00Z"),
    }
  );
  expect(logged()?.deferredAt).toBe("2026-12-03T09:00:00.000Z");
  // The same version carried again writes nothing new.
  const lines = readFileSync(opts.file, "utf8").split("\n").length;
  carry({ ...legacy, rev: 3 });
  expect(readFileSync(opts.file, "utf8").split("\n").length).toBe(lines);
});

// Regression step-ending-written-same-minute (audit 9 Dec 2026, Matters 3): a ticked to-do item or his `outdated` ended
// its matter's step in the log only at night, so the matter index read the step owed for up to a day.
test("step-ending-written-same-minute: an item's ending writes code's step_ended citing it; his ending is left alone; no close", () => {
  const { dir, opts } = openedLog();
  const index = join(dir, "matter-index.sqlite");
  const ITEM = "entry_000000000b01";
  const OTHER = "entry_000000000b02";
  const at = "2026-12-02T10:00:00Z";
  for (const ref of [ITEM, OTHER]) {
    appendMatterEvent(
      { ...step(at, ref, `Item ${ref}`), by: "code", refs: [{ at, ref }] },
      opts
    );
  }
  const stepOf = (ref: string) =>
    projectMatterLog(NO_DELETIONS, undefined, opts.file).matters[0]?.steps.find(
      (s) => s.refs[0]?.ref === ref
    );
  const other = stepOf(OTHER)?.id as string;
  appendMatterEvent(
    {
      at,
      by: "owner",
      ending: "dropped",
      kind: "step_ended",
      matterId: ID,
      refs: [],
      step: other,
    },
    opts
  );
  const ended = [ITEM, OTHER].map((ref) => ({ at, dropped: false, ref }));
  expect(
    endStepsOnRecords(ended, { by: "code", file: opts.file, index })
  ).toEqual([ID]);
  expect(stepOf(ITEM)).toMatchObject({ endedBy: "code", ending: "done" });
  expect(stepOf(OTHER)).toMatchObject({ endedBy: "owner", ending: "dropped" });
  expect(readMatterLog(opts.file).at(-1)).toMatchObject({
    by: "code",
    kind: "step_ended",
    refs: [{ at, ref: ITEM }],
  });
  // Every step ended, still open: the close is the night's (`closeRetiredMatters`).
  expect(
    projectMatterLog(NO_DELETIONS, undefined, opts.file).matters[0]?.lifecycle
  ).toBe("open");
  expect(
    endStepsOnRecords(ended, { by: "code", file: opts.file, index })
  ).toEqual([]);
});

// Regression case undo-then-retick-ends-step (#2751): his Undo of a step's ending (`step_reopened`) held that step against
// every later ending by code, so ticking the item again in his list app left the step owed in the log and the index.
test("undo-then-retick-ends-step: a re-tick after his Undo ends the step; an ending resting on the close before his Undo stays refused", () => {
  const { dir, opts } = openedLog();
  const index = join(dir, "matter-index.sqlite");
  const ITEM = "entry_000000000c01";
  /** His list app's line on the item at `at`: ticked or not. */
  const tick = (at: string, completed: boolean) =>
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { completed },
        at,
        id: `entry_00000000c${at.slice(11, 13)}${at.slice(14, 15)}`,
        kind: "edit",
        target: "reminder:c01",
      }),
    ]);
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-12-02T09:00:00Z", id: ITEM, target: "reminder:c01" }),
  ]);
  const added = "2026-12-02T09:00:00Z";
  appendMatterEvent(
    { ...step(added, ITEM), by: "code", refs: [{ at: added, ref: ITEM }] },
    opts
  );
  const stepOf = () =>
    projectMatterLog(NO_DELETIONS, undefined, opts.file).matters[0]?.steps[0];
  const indexed = () =>
    readOpenMattersIndexed(NO_DELETIONS, opts.file, index)[0]?.steps[0];
  const id = stepOf()?.id as string;
  // His tick, his Mark as done, then his Undo of it.
  tick("2026-12-02T10:00:00Z", true);
  const his = { by: "owner" as const, matterId: ID, step: id };
  appendMatterEvent(
    {
      ...his,
      at: "2026-12-02T10:01:00Z",
      ending: "done",
      kind: "step_ended",
      refs: [],
    },
    opts
  );
  appendMatterEvent(
    { ...his, at: "2026-12-02T11:00:00Z", kind: "step_reopened" },
    opts
  );
  const ended = (closedAt: string) =>
    endStepsOnRecords([{ at: closedAt, dropped: false, ref: ITEM }], {
      by: "code",
      file: opts.file,
      index,
    });
  // Code citing the close before his Undo: still his hold.
  expect(ended("2026-12-02T10:00:00Z")).toEqual([]);
  expect(stepOf()?.ending).toBeUndefined();
  // His Undo unticks it; he ticks it again in his list app.
  tick("2026-12-02T11:30:00Z", false);
  tick("2026-12-02T12:00:00Z", true);
  expect(ended("2026-12-02T12:00:00Z")).toEqual([ID]);
  expect(stepOf()).toMatchObject({ endedBy: "code", ending: "done" });
  expect(indexed()).toMatchObject({ endedBy: "code", ending: "done" });
  // Its legacy version carried in folds the log as every read does: no second step_ended.
  const endings = () =>
    readMatterLog(opts.file).filter((e) => e.kind === "step_ended").length;
  const before = endings();
  const [now] = projectMatterLog(NO_DELETIONS, undefined, opts.file).matters;
  expect(
    appendMatterAsEvents(matterOfNow(now as MatterNow), {
      by: "model",
      file: opts.file,
    }).events.filter((e) => e.kind === "step_ended")
  ).toEqual([]);
  expect(endings()).toBe(before);
});

// Regression case undo-revision-counts-retick: his Undo counted the log's accepted events without the records' own
// instants, so a re-tick after his Undo, accepted on read, went uncounted: his first tap's Undo stayed offered and a
// later tap's Undo was refused.
test("undo-revision-counts-retick: after Mark as done, Undo and a re-tick, the first tap's Undo is spent and a later tap's Undo works", () => {
  const { dir, opts } = openedLog();
  const index = join(dir, "matter-index.sqlite");
  const ITEM = "entry_000000000d01";
  const tick = (at: string, completed: boolean) =>
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { completed },
        at,
        id: `entry_00000000d${at.slice(11, 13)}${at.slice(14, 15)}`,
        kind: "edit",
        target: "reminder:d01",
      }),
    ]);
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-12-02T09:00:00Z", id: ITEM, target: "reminder:d01" }),
    action({
      at: "2026-12-02T09:00:00Z",
      id: "entry_000000000d02",
      target: "reminder:d02",
    }),
  ]);
  const added = "2026-12-02T09:00:00Z";
  for (const ref of [ITEM, "entry_000000000d02"]) {
    appendMatterEvent(
      { ...step(added, ref, ref), by: "code", refs: [{ at: added, ref }] },
      opts
    );
  }
  const file = { file: opts.file };
  const tap = (at: string) => {
    let anchor = "";
    endMatterSteps(ID, [ITEM], false, {
      ...file,
      now: new Date(at),
      onAccepted: (id) => {
        anchor = id;
      },
    });
    return anchor;
  };
  const first = tap("2026-12-02T10:00:00Z");
  tick("2026-12-02T10:00:00Z", true);
  expect(
    restoreMatter(ID, first, [ITEM], {
      ...file,
      now: new Date("2026-12-02T11:00:00Z"),
    })
  ).toBeDefined();
  tick("2026-12-02T11:30:00Z", false);
  tick("2026-12-02T12:00:00Z", true);
  expect(
    endStepsOnRecords(
      [{ at: "2026-12-02T12:00:00Z", dropped: false, ref: ITEM }],
      {
        by: "code",
        file: opts.file,
        index,
      }
    )
  ).toEqual([ID]);
  expect(restoreMatter(ID, first, [ITEM], file)).toBeUndefined();
  const later = tap("2026-12-02T13:00:00Z");
  expect(restoreMatter(ID, later, [ITEM], file)).toBeDefined();
  expect(
    projectMatterLog(NO_DELETIONS, undefined, opts.file).matters[0]?.steps[0]
      ?.ending
  ).toBeUndefined();
});

test("matter-log-senders (#2532): each message a written event or a carried version cites takes its sender, once; carried again, nothing new, even when its message can't be opened then", () => {
  const senders = spyOn(messageById, "messageSenderOf").mockImplementation(
    (ref) => (ref.startsWith("msg:") ? "unknown:Ana" : undefined)
  );
  try {
    const { opts } = openedLog();
    const carry = (m: Matter) =>
      appendMatterAsEvents(m, { by: "model", file: opts.file });
    const legacy = Matter.parse({
      areas: [],
      at: "2026-12-01T09:00:00Z",
      delivery: "offer",
      evidence: "strong",
      goal: "Give Ana her 20 euros back",
      id: ID,
      impact: "low",
      matterKey: "pay-ana-back",
      people: [],
      policyHash: "abcdef0123456789",
      primarySource: RAISED,
      projects: [],
      rev: 1,
      schemaVersion: 1,
      sources: [
        { at: "2026-12-01T08:00:00Z", channel: "whatsapp", sourceRef: RAISED },
      ],
      state: "open",
      steps: [{ kind: "promise", ref: RAISED }],
      title: "Pay Ana back",
    });
    carry(legacy);
    const [now] = projectMatterLog(NO_DELETIONS, instantOf, opts.file).matters;
    expect(now?.primary.by).toBe("unknown:Ana");
    expect(now?.steps[0]?.refs[0]?.by).toBe("unknown:Ana");
    expect(matterOfNow(now as MatterNow).sources[0]?.by).toBe("unknown:Ana");
    const lines = readFileSync(opts.file, "utf8");
    carry({ ...legacy, rev: 2 });
    carry(matterOfNow(now as MatterNow));
    expect(readFileSync(opts.file, "utf8")).toBe(lines);
    // Its message can't be opened on a later carry: the log's sender stands, nothing is revised.
    senders.mockImplementation(() => undefined);
    expect(carry({ ...legacy, rev: 3 }).outcome).toBe("unchanged");
    expect(readFileSync(opts.file, "utf8")).toBe(lines);
  } finally {
    senders.mockRestore();
  }
});

test("matter-writer-number-check-ignores-quotes: quoted numbers stay out of written-word validation but deletion still matches the quote", () => {
  const { opts } = openedLog();
  const draft = {
    ...step("2026-12-01T10:00:00Z", PAID),
    refs: [
      {
        at: "2026-12-01T08:00:00Z",
        quote: "invoice reference 987654",
        ref: PAID,
      },
    ],
  };
  const written = appendMatterEvent(draft, opts);
  expect(written.isWritten).toBe(true);
  expect(
    appendMatterEvent({ ...draft, text: "Pay 987654 euros" }, opts)
  ).toEqual({ refused: "number_not_in_source" });
  expect(
    matterEventsReachedOf(
      () => false,
      copyMatchOf(["invoice reference 987654"], []),
      opts.file
    )
  ).toEqual([written.event?.id ?? ""]);
});

import { afterEach, expect, test as it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { LedgerEntry } from "../../records/ledger-entry";
import type { RawRef } from "../../records/matter-event";
import { action } from "../../test-data/record-fixtures";
import { NO_DELETIONS } from "../corrections/deletions";
import { copyMatchOf } from "../delete-from-memory";
import { LEDGER } from "../store/memory-paths";
import * as messageById from "../units/message-by-id";
import type { OwnerInstruction } from "./instructions";
import {
  endMatterSteps,
  endStepsOnRecords,
  matterOpsOf,
  recordMatterControl,
  restoreMatter,
} from "./matter-controls";
import { readGateMatters } from "./matter-delivery";
import {
  matterEventsReachedOf,
  projectMatterEvents,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";
import { readMatterById, readUnmergedMatters } from "./matter-index-reads";
import type { MatterRecords } from "./matter-steps";
import type { FreshRead } from "./matter-support";
import { appendMatterEvent } from "./matter-writer";
import { matterBookOf } from "./matters";
import { applyRuleToOpenMatters } from "./rule-matches";

// matter-readers-on-log (#2443, E2b-1): every reader reads the matter log alone, with no `matter-versions.jsonl`:
// the title, quotes, steps' kinds, evidence, impact, delivery, deadline, next step, hold and watch all come from its
// events. Made-up people and chats.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const store = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-log-reads-"));
  dirs.push(dir);
  return {
    file: join(dir, "matter-versions.jsonl"),
    log: join(dir, "matter-log.jsonl"),
  };
};

const ID = "matter_00000000e2b1";
const ANA = "person:test-ana";
const ASKED: RawRef = {
  at: "2026-12-01T08:00:00.000Z",
  channel: "whatsapp",
  quote: "I'll send the deposit back Friday",
  ref: "msg:whatsapp|d1",
};
const LATER: RawRef = {
  at: "2026-12-02T08:00:00.000Z",
  channel: "whatsapp",
  quote: "Call me about the account",
  ref: "msg:whatsapp|d2",
};

/** A matter only the log holds: opened with Life's reading, read again, a promise he owes, a watch, his take. */
function openDeposit(log: string) {
  const at = (h: number) =>
    `2026-12-02T${String(h).padStart(2, "0")}:00:00.000Z`;
  const write = (e: Parameters<typeof appendMatterEvent>[0]) => {
    const r = appendMatterEvent(e, { file: log });
    expect(r.refused).toBeUndefined();
  };
  write({
    at: at(9),
    by: "code",
    deadline: "2026-12-12T18:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Get the deposit back from Ana",
    impact: "high",
    kind: "opened",
    matterId: ID,
    origin: "inferred",
    people: [ANA],
    primary: ASKED,
    projects: [],
    title: "Deposit back",
  });
  write({
    areas: ["finance"],
    at: at(10),
    by: "code",
    kind: "revised",
    matterId: ID,
    nextStep: { kind: "wait_event", text: "Ana sends it", waitsOn: "Ana" },
    refs: [ASKED, LATER],
    title: "Deposit back from Ana",
    unknowns: ["Which account it goes to"],
  });
  write({
    at: at(11),
    by: "code",
    due: "2026-12-10",
    kind: "step",
    matterId: ID,
    owes: "owner",
    refs: [LATER],
    stepKind: "promise",
    text: "Call Ana",
  });
  write({
    at: at(12),
    by: "code",
    kind: "watch",
    matterId: ID,
    watch: {
      ends: false,
      expects: "Ana's transfer",
      triggers: [{ from_me: false, person: ANA }],
      until: "2026-12-12T09:00:00.000Z",
    },
  });
  write({
    action: "take",
    at: at(13),
    by: "owner",
    kind: "control",
    matterId: ID,
  });
}

it("matter-readers-on-log: readUnmergedMatters serves the whole matter from the event log without a snapshot file", () => {
  const { file, log } = store();
  openDeposit(log);
  const [m] = readUnmergedMatters(NO_DELETIONS, log);
  expect(existsSync(file)).toBe(false);
  expect(m).toMatchObject({
    areas: ["finance"],
    control: "owner",
    deadline: "2026-12-12T18:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Get the deposit back from Ana",
    heldSince: "2026-12-02T13:00:00.000Z",
    id: ID,
    impact: "high",
    lifecycle: "open",
    nextStep: { kind: "wait_event", text: "Ana sends it", waitsOn: "Ana" },
    people: [ANA],
    primary: ASKED,
    title: "Deposit back from Ana",
    unknowns: ["Which account it goes to"],
    watch: {
      ends: false,
      expects: "Ana's transfer",
      since: "2026-12-02T12:00:00.000Z",
      until: "2026-12-12T09:00:00.000Z",
    },
  });
  expect(m?.steps).toMatchObject([
    { due: "2026-12-10", kind: "promise", refs: [LATER] },
  ]);
  expect(m?.sources).toEqual([ASKED, LATER]);
});

it("matter-readers-on-log: the book shows the log's name, next step, quote and step kind", () => {
  const { log } = store();
  openDeposit(log);
  const records: MatterRecords = {
    episodeOf: new Map(),
    isMailer: () => false,
    ledger: [],
    observations: [],
    refOf: (r) => r,
    retired: new Map(),
    todoItems: [],
  };
  const [v] = matterBookOf(
    readUnmergedMatters(NO_DELETIONS, log),
    records,
    "2026-12-03"
  );
  expect(v).toMatchObject({
    areas: ["finance"],
    id: ID,
    lifecycle: "open",
    name: "Deposit back from Ana",
    nextStep: { kind: "wait_event", text: "Ana sends it" },
  });
  expect(v?.steps).toMatchObject([
    { kind: "promise", quote: LATER.quote, ref: LATER.ref },
  ]);
});

it("matter-readers-on-log: the gate reads a matter he closed, taken whole by a deletion, as quieting its echo", () => {
  const { log } = store();
  const closedId = "matter_00000000e2b2";
  const raised: RawRef = {
    at: "2026-12-01T08:00:00.000Z",
    channel: "whatsapp",
    ref: "msg:whatsapp|q1",
  };
  appendMatterEvent(
    {
      at: "2026-12-01T09:00:00.000Z",
      by: "owner",
      goal: "Answer Ana about the flat",
      kind: "opened",
      matterId: closedId,
      origin: "ask",
      people: [ANA],
      primary: raised,
      projects: [],
    },
    { file: log }
  );
  appendMatterEvent(
    {
      at: "2026-12-01T10:00:00.000Z",
      by: "owner",
      ending: "dropped",
      kind: "closed",
      matterId: closedId,
      refs: [],
    },
    { file: log }
  );
  openDeposit(log);
  const echoId = "matter_00000000e2b3";
  appendMatterEvent(
    {
      at: "2026-12-03T09:00:00.000Z",
      by: "code",
      delivery: "offer",
      evidence: "strong",
      goal: "Answer Ana about the flat again",
      impact: "medium",
      kind: "opened",
      matterId: echoId,
      origin: "inferred",
      people: [ANA],
      primary: {
        ...raised,
        at: "2026-12-03T08:00:00.000Z",
        ref: "msg:whatsapp|q2",
      },
      projects: [],
    },
    { file: log }
  );
  const deliveryOf = (d: typeof NO_DELETIONS) =>
    readGateMatters(d, undefined, log).map((m) => [m.id, m.delivery]);
  // His own opening holds no reading of Life's: private until one says otherwise.
  expect(deliveryOf(NO_DELETIONS)).toEqual([
    [ID, "offer"],
    [echoId, "offer"],
  ]);
  const deleted = { ...NO_DELETIONS, refs: new Set([raised.ref]) };
  // The echo on its chat with its people reads quiet; the deposit is strong, high impact and dated: urgent, never.
  expect(deliveryOf(deleted)).toEqual([
    [ID, "offer"],
    [echoId, "private"],
  ]);
});

it("matter-readers-on-log: a standing rule reads the open matters from the log", async () => {
  const { log } = store();
  openDeposit(log);
  const seen: string[] = [];
  const rule: OwnerInstruction = {
    at: "2026-12-05T09:00:00.000Z",
    id: "ins_00000000e2b1",
    said: "Stop telling me about Ana's deposit",
    schemaVersion: 2,
    scope: "Ana's deposit",
    text: "Ana's deposit is handled",
  };
  await applyRuleToOpenMatters(rule, {
    ...matterOpsOf(undefined, log),
    match: (_r, live) => {
      seen.push(...live.map((m) => m.title ?? m.goal));
      return Promise.resolve([]);
    },
    refOf: (r) => r,
  });
  expect(seen).toEqual(["Deposit back from Ana"]);
});

// Regression case: no-pin-writer (#2905): no live writer emits `kind: "pin"`; feedback and rejected closures go as `control`.
it("no-pin-writer: recordMatterControl emits control events for feedback and reopen, never kind: pin", () => {
  const { log } = store();
  openDeposit(log);
  appendMatterEvent(
    {
      at: "2026-12-03T10:00:00.000Z",
      by: "code",
      kind: "closing",
      matterId: ID,
      refs: [LATER],
    },
    { file: log }
  );
  recordMatterControl(
    ID,
    { feedback: "useful", kind: "feedback" },
    { file: log }
  );
  recordMatterControl(ID, { kind: "reopen" }, { file: log });
  const written = readMatterLog(log);
  expect(written.filter((e) => (e.kind as string) === "pin")).toEqual([]);
  expect(
    written.some((e) => e.kind === "control" && e.action === "feedback")
  ).toBe(true);
  expect(
    written.some((e) => e.kind === "control" && e.action === "reject_close")
  ).toBe(true);
});

const RAISED = "msg:whatsapp|log-r1";
const PAID = "msg:whatsapp|log-r2";
const AFTER = "msg:whatsapp|log-r3";
const INSTANTS: Record<string, string> = {
  [AFTER]: "2026-12-05T08:00:00Z",
  [PAID]: "2026-12-01T08:00:00Z",
  [RAISED]: "2026-12-01T08:00:00Z",
};
const instantOf = (ref: string) => INSTANTS[ref];

function openedLog() {
  const { log } = store();
  const dir = dirname(log);
  const evidence = new Map<string, FreshRead>([
    [RAISED, { text: "Pay Ana 20 euros" }],
    [PAID, { text: "Sent Ana the money" }],
    [AFTER, { text: "Thanks for the 20 euros" }],
  ]);
  const opts = { evidence, file: log, instantOf };
  appendMatterEvent(
    {
      at: "2026-12-01T09:00:00Z",
      by: "model",
      goal: "Give Ana her 20 euros back",
      kind: "opened",
      matterId: ID,
      origin: "inferred",
      people: [ANA],
      primary: { at: "2026-12-01T08:00:00Z", ref: RAISED },
      projects: [],
    },
    opts
  );
  return { dir, log, opts };
}

const logStep = (at: string, ref: string, text = "Pay Ana") => ({
  at,
  by: "model" as const,
  kind: "step" as const,
  matterId: ID,
  owes: "owner" as const,
  refs: [{ at: instantOf(ref) ?? at, ref }],
  stepKind: "promise" as const,
  text,
});

it("matter-log-append-read: one line per event, re-read only when the file grew", () => {
  const { opts } = openedLog();
  const first = readMatterLog(opts.file);
  expect(readMatterLog(opts.file)).toBe(first);
  expect(
    appendMatterEvent(logStep("2026-12-01T10:00:00Z", RAISED), opts)
  ).toMatchObject({
    isWritten: true,
  });
  expect(readMatterLog(opts.file)).toHaveLength(2);
});

it("matter-log-model-write-rests-on-its-run: no evidence, Life's reading alone, or a made-up number is refused", () => {
  const { opts } = openedLog();
  const at = "2026-12-01T10:00:00Z";
  expect(
    appendMatterEvent(logStep(at, PAID), { ...opts, evidence: undefined })
  ).toEqual({ refused: "unverified" });
  expect(
    appendMatterEvent(logStep(at, "ep_000000000001"), {
      ...opts,
      evidence: new Map([["ep_000000000001", { record: "derived" }]]),
    })
  ).toEqual({ refused: "derived_only" });
  expect(
    appendMatterEvent(logStep(at, PAID, "Pay Ana 987654 euros"), opts)
  ).toEqual({ refused: "number_not_in_source" });
});

it("matter-log-close-on-a-line-of-its-day: Life closes on another line of the raising instant, never on the raising line alone", () => {
  const { opts } = openedLog();
  const close = (ref: string) => ({
    at: "2026-12-01T11:00:00Z",
    by: "model" as const,
    ending: "done" as const,
    kind: "closed" as const,
    matterId: ID,
    refs: [{ at: instantOf(ref) ?? "2026-12-01T08:00:00Z", ref }],
  });
  expect(appendMatterEvent(close(RAISED), opts)).toEqual({
    refused: "not_accepted",
  });
  expect(appendMatterEvent(close(PAID), opts).isWritten).toBe(true);
});

it("matter-log-owner-beats-model: his snooze holds against Life's; after his reopen Life closes only on a newer record", () => {
  const { opts } = openedLog();
  expect(
    appendMatterEvent(
      {
        action: "snooze",
        at: "2026-12-02T08:00:00Z",
        by: "owner",
        kind: "control",
        matterId: ID,
        until: "2026-12-10T08:00:00Z",
      },
      opts
    ).isWritten
  ).toBe(true);
  expect(
    appendMatterEvent(
      {
        action: "snooze",
        at: "2026-12-02T09:00:00Z",
        by: "model",
        kind: "control",
        matterId: ID,
        until: "2026-12-03T08:00:00Z",
      },
      opts
    )
  ).toEqual({ refused: "not_accepted" });
  appendMatterEvent(
    {
      at: "2026-12-02T10:00:00Z",
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: ID,
      refs: [],
    },
    opts
  );
  appendMatterEvent(
    {
      at: "2026-12-03T10:00:00Z",
      by: "owner",
      kind: "reopened",
      matterId: ID,
      refs: [],
    },
    opts
  );
  expect(
    appendMatterEvent(
      {
        at: "2026-12-04T10:00:00Z",
        by: "model",
        ending: "done",
        kind: "closed",
        matterId: ID,
        refs: [{ at: "2026-12-01T08:00:00Z", ref: PAID }],
      },
      opts
    )
  ).toEqual({ refused: "not_accepted" });
  expect(
    appendMatterEvent(
      {
        at: "2026-12-05T10:00:00Z",
        by: "model",
        ending: "done",
        kind: "closed",
        matterId: ID,
        refs: [{ at: "2026-12-05T08:00:00Z", ref: AFTER }],
      },
      opts
    ).isWritten
  ).toBe(true);
});

it("matter-log-deletion-drops-one-event: a deleted record takes only the events citing it; the raising line takes the matter", () => {
  const { opts } = openedLog();
  appendMatterEvent(
    logStep("2026-12-01T10:00:00Z", PAID, "Pay Ana back"),
    opts
  );
  appendMatterEvent(logStep("2026-12-05T10:00:00Z", AFTER, "Thank Ana"), opts);
  const gone = (refs: string[]) => ({ ...NO_DELETIONS, refs: new Set(refs) });
  const [kept] = projectMatterEvents(
    readMatterLog(opts.file),
    instantOf,
    gone([PAID])
  ).matters;
  expect(kept?.steps.map((s) => s.text)).toEqual(["Thank Ana"]);
  expect(
    projectMatterEvents(readMatterLog(opts.file), instantOf, gone([RAISED]))
      .matters
  ).toEqual([]);
});

it("undo-then-retick-ends-step: a re-tick after his Undo ends the step; an ending before his Undo stays refused", () => {
  const { dir, opts } = openedLog();
  const index = join(dir, "matter-index.sqlite");
  const Item = "entry_000000000c01";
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
  rmSync(LEDGER, { force: true });
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-12-02T09:00:00Z", id: Item, target: "reminder:c01" }),
  ]);
  const added = "2026-12-02T09:00:00Z";
  appendMatterEvent(
    { ...logStep(added, Item), by: "code", refs: [{ at: added, ref: Item }] },
    opts
  );
  const stepOf = () =>
    projectMatterEvents(
      readMatterLog(opts.file),
      recordInstantsNow(),
      NO_DELETIONS
    ).matters[0]?.steps[0];
  const indexed = () =>
    readMatterById(ID, NO_DELETIONS, opts.file, index)?.steps[0];
  const stepId = stepOf()?.id;
  if (stepId === undefined) {
    throw new Error("missing step");
  }
  tick("2026-12-02T10:00:00Z", true);
  const his = { by: "owner" as const, matterId: ID, step: stepId };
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
  appendMatterEvent(
    {
      at: "2026-12-02T11:00:00Z",
      by: "owner",
      kind: "reopened",
      matterId: ID,
      refs: [],
    },
    opts
  );
  const ended = (closedAt: string) =>
    endStepsOnRecords([{ at: closedAt, dropped: false, ref: Item }], {
      by: "code",
      file: opts.file,
      index,
    });
  expect(ended("2026-12-02T10:00:00Z")).toEqual([]);
  expect(stepOf()?.ending).toBeUndefined();
  tick("2026-12-02T11:30:00Z", false);
  tick("2026-12-02T12:00:00Z", true);
  expect(ended("2026-12-02T12:00:00Z")).toEqual([ID]);
  expect(stepOf()).toMatchObject({ endedBy: "code", ending: "done" });
  expect(indexed()).toMatchObject({ endedBy: "code", ending: "done" });
});

it("undo-revision-counts-retick: after Mark step done, Undo and a re-tick, first tap's Undo is spent and a later tap's Undo works", () => {
  const { dir, opts } = openedLog();
  const index = join(dir, "matter-index.sqlite");
  const Item = "entry_000000000d01";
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
  rmSync(LEDGER, { force: true });
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: "2026-12-02T09:00:00Z", id: Item, target: "reminder:d01" }),
    action({
      at: "2026-12-02T09:00:00Z",
      id: "entry_000000000d02",
      target: "reminder:d02",
    }),
  ]);
  const added = "2026-12-02T09:00:00Z";
  for (const ref of [Item, "entry_000000000d02"]) {
    appendMatterEvent(
      { ...logStep(added, ref, ref), by: "code", refs: [{ at: added, ref }] },
      opts
    );
  }
  const file = { file: opts.file };
  const tap = (at: string) =>
    endMatterSteps(ID, [Item], false, { ...file, now: new Date(at) })
      ?.eventId ?? "";
  const first = tap("2026-12-02T10:00:00Z");
  tick("2026-12-02T10:00:00Z", true);
  expect(
    restoreMatter(ID, first, [Item], {
      ...file,
      now: new Date("2026-12-02T11:00:00Z"),
    })
  ).toBeDefined();
  tick("2026-12-02T11:30:00Z", false);
  tick("2026-12-02T12:00:00Z", true);
  expect(
    endStepsOnRecords(
      [{ at: "2026-12-02T12:00:00Z", dropped: false, ref: Item }],
      {
        by: "code",
        file: opts.file,
        index,
      }
    )
  ).toEqual([ID]);
  expect(restoreMatter(ID, first, [Item], file)).toBeUndefined();
  const later = tap("2026-12-02T13:00:00Z");
  expect(restoreMatter(ID, later, [Item], file)).toBeDefined();
  expect(
    projectMatterEvents(
      readMatterLog(opts.file),
      recordInstantsNow(),
      NO_DELETIONS
    ).matters[0]?.steps[0]?.ending
  ).toBeUndefined();
});

it("matter-log-senders (#2532): each message a written event cites takes its sender once", () => {
  const senders = spyOn(messageById, "messageSenderOf").mockImplementation(
    (ref) => (ref.startsWith("msg:") ? "unknown:Ana" : undefined)
  );
  try {
    const { opts } = openedLog();
    appendMatterEvent(logStep("2026-12-01T10:00:00Z", RAISED), opts);
    const [now] = projectMatterEvents(
      readMatterLog(opts.file),
      instantOf,
      NO_DELETIONS
    ).matters;
    expect(now?.primary.by).toBe("unknown:Ana");
    expect(now?.steps[0]?.refs[0]?.by).toBe("unknown:Ana");
  } finally {
    senders.mockRestore();
  }
});

it("matter-log-sender-not-a-models: a sender a model's event gives is dropped for the message's own, or the one its matter keeps", () => {
  const sentBy = new Map([["msg:line|line:!c/1", "unknown:Leo"]]);
  const senders = spyOn(messageById, "messageSenderOf").mockImplementation(
    (ref) => sentBy.get(ref)
  );
  try {
    const { opts } = openedLog();
    const cite = (n: number): string | undefined => {
      const ref = `msg:line|line:!c/${n}`;
      const { event } = appendMatterEvent(
        {
          at: "2026-12-01T10:00:00Z",
          by: "model",
          kind: "revised",
          matterId: ID,
          refs: [
            { at: "2026-12-01T09:00:00Z", by: "person:ana", quote: "Hi", ref },
          ],
          title: `Reading ${n} ${sentBy.size === 0 ? "again" : ""}`,
        },
        { ...opts, evidence: new Map([[ref, { text: "Hi" }]]) }
      );
      return event && "refs" in event ? event.refs[0]?.by : "not written";
    };
    expect(cite(1)).toBe("unknown:Leo");
    // Its message gone since, its matter still keeps who wrote it.
    sentBy.clear();
    expect(cite(1)).toBe("unknown:Leo");
    expect(cite(2)).toBeUndefined();
  } finally {
    senders.mockRestore();
  }
});

it("matter-writer-number-check-ignores-quotes: quoted numbers stay out of written-word validation but deletion still matches the quote", () => {
  const { opts } = openedLog();
  const draft = {
    ...logStep("2026-12-01T10:00:00Z", PAID),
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
    ).map((e) => e.id)
  ).toEqual([written.event?.id ?? ""]);
});

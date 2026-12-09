import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RawRef } from "../../records/matter-event";
import { NO_DELETIONS } from "../deletions";
import type { OwnerInstruction } from "../instructions";
import { applyRuleToOpenMatters } from "../rule-matches";
import { recordMatterControl } from "./matter-controls";
import { appendMatterEvent, readMatterLog } from "./matter-events";
import type { MatterRecords } from "./matter-steps";
import {
  matterDeletionLayers,
  readMattersForGateNow,
  readMattersNow,
} from "./matter-store";
import { matterBookOf } from "./matters";

// matter-readers-on-log (#2443, E2b-1): every reader reads the matter log alone, with no `matter-versions.jsonl`:
// the title, quotes, steps' kinds, evidence, impact, delivery, deadline, next step, hold and watch all come from its
// events. Made-up people and chats.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

/** A fresh memory folder: its legacy store's path (never written) and the log beside it. */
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
  const write = (e: Record<string, unknown>) => {
    const r = appendMatterEvent(
      { by: "code", matterId: ID, ...e } as Parameters<
        typeof appendMatterEvent
      >[0],
      { file: log }
    );
    expect(r.refused).toBeUndefined();
  };
  write({
    at: at(9),
    deadline: "2026-12-12T18:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Get the deposit back from Ana",
    impact: "high",
    kind: "opened",
    origin: "inferred",
    people: [ANA],
    primary: ASKED,
    projects: [],
    title: "Deposit back",
  });
  write({
    areas: ["finance"],
    at: at(10),
    kind: "revised",
    nextStep: { kind: "wait_event", text: "Ana sends it", waitsOn: "Ana" },
    refs: [ASKED, LATER],
    title: "Deposit back from Ana",
    unknowns: ["Which account it goes to"],
  });
  write({
    at: at(11),
    due: "2026-12-10",
    kind: "step",
    owes: "owner",
    refs: [LATER],
    stepKind: "promise",
    text: "Call Ana",
  });
  write({
    at: at(12),
    kind: "watch",
    watch: {
      expects: "Ana's transfer",
      triggers: [{ from_me: false, person: ANA }],
      until: "2026-12-12T09:00:00.000Z",
    },
  });
  write({ action: "take", at: at(13), by: "owner", kind: "control" });
}

test("matter-readers-on-log: readMattersNow serves the whole matter from the log, with no legacy store", () => {
  const { file, log } = store();
  openDeposit(log);
  const [m] = readMattersNow(NO_DELETIONS, undefined, log);
  expect(existsSync(file)).toBe(false);
  expect(m).toMatchObject({
    areas: ["finance"],
    deadline: "2026-12-12T18:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Get the deposit back from Ana",
    id: ID,
    impact: "high",
    nextLook: "2026-12-12T09:00:00.000Z",
    nextStep: { kind: "wait_event", text: "Ana sends it", waitsOn: "Ana" },
    ownerHoldsSince: "2026-12-02T13:00:00.000Z",
    people: [ANA],
    primarySource: ASKED.ref,
    state: "open",
    steps: [{ due: "2026-12-10", kind: "promise", ref: LATER.ref }],
    title: "Deposit back from Ana",
    unknowns: ["Which account it goes to"],
    wait: { expects: "Ana's transfer", since: "2026-12-02T12:00:00.000Z" },
  });
  expect(m?.sources).toEqual([
    {
      at: ASKED.at,
      channel: "whatsapp",
      quote: ASKED.quote,
      sourceRef: ASKED.ref,
    },
    {
      at: LATER.at,
      channel: "whatsapp",
      quote: LATER.quote,
      sourceRef: LATER.ref,
    },
  ]);
  // The deletion preview's layer reads the same matter.
  expect(matterDeletionLayers(NO_DELETIONS, log)).toEqual([
    { id: ID, steps: [LATER.ref, ASKED.ref] },
  ]);
});

test("matter-readers-on-log: the book shows the log's name, next step, quote and step kind", () => {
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
    readMattersNow(NO_DELETIONS, undefined, log),
    records,
    "2026-12-03"
  );
  expect(v).toMatchObject({
    areas: ["finance"],
    id: ID,
    name: "Deposit back from Ana",
    nextStep: { kind: "wait_event", text: "Ana sends it" },
    open: true,
  });
  expect(v?.steps).toMatchObject([
    { kind: "promise", quote: LATER.quote, ref: LATER.ref },
  ]);
});

test("matter-readers-on-log: the gate reads a matter he closed, taken whole by a deletion, as quieting its echo", () => {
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
    readMattersForGateNow(d, undefined, log).map((m) => [m.id, m.delivery]);
  // His own opening holds no reading of Life's: private until one says otherwise.
  expect(deliveryOf(NO_DELETIONS)).toEqual([
    [closedId, "private"],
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

test("matter-readers-on-log: a standing rule reads the open matters from the log", async () => {
  const { log } = store();
  openDeposit(log);
  const seen: string[] = [];
  const rule: OwnerInstruction = {
    at: "2026-12-05T09:00:00.000Z",
    effect: "suppress",
    id: "ins_00000000e2b1",
    said: "Stop telling me about Ana's deposit",
    schemaVersion: 1,
    scope: "all",
    text: "Ana's deposit is handled",
  };
  await applyRuleToOpenMatters(rule, {
    file: log,
    match: (_r, live) => {
      seen.push(...live.map((m) => m.title ?? m.goal));
      return Promise.resolve([]);
    },
    refOf: (r) => r,
  });
  expect(seen).toEqual(["Deposit back from Ana"]);
});

// Regression case: no-pin-writer (#2905): no live writer emits `kind: "pin"`; feedback and rejected closures go as `control`.
test("no-pin-writer: recordMatterControl emits control events for feedback and reopen, never kind: pin", () => {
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
  expect(written.filter((e) => e.kind === "pin")).toEqual([]);
  expect(
    written.some((e) => e.kind === "control" && e.action === "feedback")
  ).toBe(true);
  expect(
    written.some((e) => e.kind === "control" && e.action === "reject_close")
  ).toBe(true);
});

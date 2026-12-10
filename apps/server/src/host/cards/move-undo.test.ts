import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { readCorrections } from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as files from "../../memory/corrections/record-corrections";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { outdatedBy } from "../../memory/corrections/status-folds";
import { readLedger } from "../../memory/ledger/read-ledger";
import {
  endMatterSteps,
  endStepsOnRecords,
  isMoveEndBack,
  isStoreBack,
  recordMatterControl,
} from "../../memory/matters/matter-controls";
import {
  projectMatterLog,
  readMatterLog,
} from "../../memory/matters/matter-events";
// biome-ignore lint/performance/noNamespaceImport: spies on the combined index query.
import * as matterIndex from "../../memory/matters/matter-index-reads";
import { readMatterByIdIndexed } from "../../memory/matters/matter-index-reads";
import { oneMatter } from "../../memory/matters/matter-list";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { matterBookOf } from "../../memory/matters/matters";
import { moveEndToUndoOf } from "../../memory/matters/move-ended";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as backend from "../../todo-list/backend";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as todo from "../acts/change-todo-item";
import { endByHisWord, recordHisCorrection } from "../matters/correct-matter";
import { undoAnswer } from "./answer-undo";
import { readThread } from "./life-thread";

// Regression undo-step-done (7 Dec 2026): he marked a step done on its your move card and asked for an Undo; `undo` on a
// `move:` ref threw "has no answer of his to undo", as a your move card stores no answer. His tap now leaves one
// `move-ended` line of what it closed, and his Undo takes back exactly that while nothing moved since. Made-up matter.

const M = "matter_0000000a0d01";
const ITEM = "entry_000000000a01";
const OBS = "obs_000000000a01";
const REF = `move:${M}/${ITEM}`;
const matter = (): MatterSeed => ({
  at: clock().toISOString(),
  goal: "The gate is fixed",
  id: M,
  matterKey: M,
  primary: { at: clock().toISOString(), ref: "msg:gmail|a0d01" },
  steps: [
    { kind: "todo_item", ref: ITEM },
    { kind: "promise", ref: OBS },
  ],
  title: "Garden gate",
});
const now = (ref: string, kind: string) => ({
  at: "2026-12-01T10:00:00.000Z",
  day: "2026-12-01",
  kind: kind as "todo_item",
  quote: "Fix the gate",
  ref,
  text: "Fix the gate",
});
/** The item as his list holds it: added, then ticked by his tap (or `after`, what changed on his list since). */
const ledger = (...after: Record<string, unknown>[]) =>
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Fix the gate" },
      id: ITEM,
      target: "reminder:a01",
    }),
    ...after.map((a, i) =>
      action({
        after: a,
        at: `2026-12-01T11:0${i}:00.000Z`,
        id: `entry_00000000ab0${i}`,
        kind: "edit",
        target: "reminder:a01",
      })
    ),
  ]);
/** His Mark as done on the card: the step and the fact it holds, the matter closed with them (its last open steps). */
const tap = () =>
  endByHisWord(
    [now(ITEM, "todo_item"), now(OBS, "promise")],
    '"Mark as done" on "Fix the gate"',
    undefined,
    false,
    M,
    true,
    {
      context: "Your move.",
      ref: REF,
      said: {
        at: "2026-12-01",
        by: null,
        channel: null,
        text: "Fix the gate",
        to: null,
      },
      title: "Fix the gate",
    }
  );

let tick: ReturnType<typeof spyOn>;
const clear = () => {
  for (const f of [CORRECTIONS, LEDGER, MATTER_LOG]) {
    rmSync(f, { force: true });
  }
};
beforeEach(() => {
  clear();
  mkdirSync(dirname(LEDGER), { recursive: true });
  seedMatterEvents([matter()]);
  setSettings({ todoList: { backend: "reminders" } });
  tick = spyOn(todo, "changeMatterTodoItems").mockResolvedValue([]);
});
afterEach(() => {
  tick.mockRestore();
  setSettings({ todoList: null });
  clear();
});

// Regression undo-reopens-matter-log (#2482): his Undo of Mark as done opened the matter in the legacy store only; the
// matter log kept it closed.
test("undo-reopens-matter-log: his Undo of Mark as done opens the matter in the matter log too, as his word", async () => {
  ledger({ completed: true });
  await tap();
  const logged = () =>
    projectMatterLog(NO_DELETIONS, undefined, MATTER_LOG).matters.find(
      (m) => m.id === M
    );
  expect(logged()).toMatchObject({
    closed: { ending: "done", proof: "owner" },
    lifecycle: "closed",
  });
  await undoAnswer(REF);
  expect(readMatterByIdIndexed(M)).toMatchObject({ lifecycle: "open" });
  expect(logged()).toMatchObject({ lifecycle: "open" });
  expect(logged()?.closed).toBeUndefined();
});

// Regression move-ended-right-after-close (#2479): the close went to the matter log before his `outdated`, so a failure of
// that write left the matter closed with no `move-ended` line and no Undo. `outdated` now goes first, and the close is
// followed at once by its `move-ended`.
test("move-ended-right-after-close: a failure before the close leaves the matter log open", async () => {
  ledger({ completed: true });
  const write = spyOn(files, "recordCorrection").mockImplementation((said) => {
    if ((said as { kind?: string }).kind === "outdated") {
      throw new Error("disk full");
    }
    return Promise.resolve(said as never);
  });
  try {
    await expect(tap()).rejects.toThrow("disk full");
  } finally {
    write.mockRestore();
  }
  expect(
    projectMatterLog(NO_DELETIONS, undefined, MATTER_LOG).matters.find(
      (m) => m.id === M
    )
  ).toMatchObject({ lifecycle: "open" });
  expect(readCorrections()).toEqual([]);
});

// Regression step-ending-written-same-minute: a to-do item's ending reaches the log only on an open matter, so his close
// stays the matter's last revision and his Undo is still offered.
test("step-ending-written-same-minute: his tick ends the item's step in the log at once; after his close, nothing; his Undo stays offered", async () => {
  ledger({ completed: true });
  todo.endStepsOfTodoLines(readLedger().slice(-1));
  const logged = projectMatterLog(NO_DELETIONS, undefined, MATTER_LOG).matters;
  expect(logged.find((m) => m.id === M)).toMatchObject({
    lifecycle: "open",
    steps: expect.arrayContaining([
      expect.objectContaining({ endedBy: "code", ending: "done" }),
    ]),
  });
  await tap();
  expect(
    endStepsOnRecords(
      [{ at: clock().toISOString(), dropped: false, ref: ITEM }],
      { by: "code" }
    )
  ).toEqual([]);
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set())
  ).toBeDefined();
});

test("undo-step-done: his Undo of Mark as done unticks its item, puts the matter back as it was and lifts his outdated", async () => {
  ledger({ completed: true });
  await tap();
  const tapped = readMatterByIdIndexed(M)?.revision;
  expect(readMatterByIdIndexed(M)).toMatchObject({
    closed: { ending: "done" },
    lifecycle: "closed",
  });
  const [outdated, ended] = readCorrections();
  expect(outdated).toMatchObject({ kind: "outdated", observations: [OBS] });
  expect(ended).toMatchObject({
    items: [ITEM],
    kind: "move-ended",
    matter: M,
    matterEventId: expect.any(String),
    ref: REF,
    steps: [ITEM, OBS],
    title: "Fix the gate",
  });
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set())
  ).toBeDefined();
  // His opening screen keeps the card, settled, with its Undo.
  const shown = await readThread();
  expect("opening" in shown && shown.opening?.asks).toContainEqual(
    expect.objectContaining({
      decision: expect.objectContaining({
        answer: expect.objectContaining({ options: ["done"] }),
        context: "Your move.",
        options: [
          { icon: "done", id: "done", label: "Mark as done" },
          { icon: "drop", id: "drop", label: "Drop" },
        ],
        said: expect.objectContaining({ text: "Fix the gate" }),
        title: "Fix the gate",
        undo: { line: null },
      }),
      isOpen: false,
      ref: REF,
      state: "settled",
    })
  );
  // A deletion since his tap hides the words it stored.
  await recordCorrection({
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["unit_00000000a0d1"],
    said: "that goes",
    shown: [],
    withSources: false,
  });
  const hidden = await readThread();
  expect("opening" in hidden && hidden.opening?.asks).toContainEqual(
    expect.objectContaining({
      decision: expect.objectContaining({ context: null, said: null }),
      ref: REF,
    })
  );

  const undone = await undoAnswer(REF);
  expect(undone).toMatchObject({
    changed: { state: "open" },
    kind: "your move",
  });
  expect(tick).toHaveBeenLastCalledWith(
    [ITEM],
    `Undo of Mark as done (${REF}).`,
    "undone"
  );
  // The version before his tap, written again: open, its steps with no ending.
  expect(readMatterByIdIndexed(M)?.revision).toBeGreaterThan(tapped ?? 0);
  const restored = readMatterByIdIndexed(M);
  expect(restored?.lifecycle).toBe("open");
  expect(restored?.steps.map((s) => [s.refs[0]?.ref, s.ending])).toEqual([
    [ITEM, undefined],
    [OBS, undefined],
  ]);
  expect(readCorrections().at(-1)).toMatchObject({
    kind: "observations-restored",
    observations: [OBS],
  });
  expect(outdatedBy(readCorrections())).toEqual([]);
  ledger({ completed: false });
  // Taken back once: a second Undo has nothing to take back.
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set())
  ).toBeUndefined();
  const after = await readThread();
  expect(
    "opening" in after &&
      after.opening?.asks.some((a) => "ref" in a && a.ref === REF && !a.isOpen)
  ).toBe(false);
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer of his to undo");
});

// Regression undo-item-changed-hidden (#2480): an item changed on his list since his tap still showed Undo on read_thread
// and read_matter, which then refused.
test("undo-step-done: an item deleted from his list since, or a matter Life changed since, refuses his Undo with nothing written", async () => {
  await tap();
  const tapped = readMatterByIdIndexed(M)?.revision;
  ledger({ completed: true }, { deleted: true });
  const lines = readCorrections().length;
  // undo-item-changed-hidden: neither read offers the Undo that would refuse.
  expect(
    moveEndToUndoOf(readCorrections(), REF, isMoveEndBack, new Set())
  ).toBeUndefined();
  const shown = await readThread();
  expect(
    "opening" in shown &&
      shown.opening?.asks.some((a) => "ref" in a && a.ref === REF)
  ).toBe(false);
  expect((await oneMatter([M]))?.steps.some((s) => "undo" in s)).toBe(false);
  await expect(undoAnswer(REF)).rejects.toThrow("changed on your list since");
  // Only his tap's tick: the Undo changed nothing.
  expect(tick).toHaveBeenCalledTimes(1);
  expect(readCorrections()).toHaveLength(lines);
  expect(readMatterByIdIndexed(M)?.revision).toBe(tapped);

  // A version newer than his tap's: putting back the one before would undo it too.
  recordMatterControl(M, { feedback: "useful", kind: "feedback" });
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set())
  ).toBeUndefined();
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer of his to undo");
});

test("undo-step-done: an item already back on his list is skipped, so an Undo that failed after it finishes on retry", async () => {
  await tap();
  ledger({ completed: true }, { completed: false });
  await undoAnswer(REF);
  // Only his tap's tick: nothing left to change on his list, so the Undo asks for no item.
  expect(tick).toHaveBeenCalledTimes(2);
  expect(tick.mock.lastCall?.[0]).toEqual([]);
  expect(readMatterByIdIndexed(M)).toMatchObject({ lifecycle: "open" });
});

// Regression undo-list-app-gone (#2698): his Undo of a tap that closed no to-do item threw once his list was off, after
// the matter log was already written back; one whose items his list app closed showed Undo after he turned it off or
// switched to another, then refused after that write.
test("undo-list-app-gone: no item needs no list app; items of a list app since turned off or switched offer no Undo, nothing written", async () => {
  tick.mockRestore();
  setSettings({ todoList: null });
  await endByHisWord([now(OBS, "promise")], "tap", undefined, false, M, true, {
    ref: REF,
    title: "Fix the gate",
  });
  expect(await undoAnswer(REF)).toMatchObject({ changed: { state: "open" } });

  rmSync(CORRECTIONS, { force: true });
  tick = spyOn(todo, "changeMatterTodoItems").mockResolvedValue([]);
  setSettings({ todoList: { backend: "reminders" } });
  ledger({ completed: true });
  await tap();
  const tapped = readMatterByIdIndexed(M)?.revision;
  const lines = readCorrections().length;
  for (const todoList of [
    null,
    { account: "owner@example.test", backend: "google" as const },
  ]) {
    setSettings({ todoList });
    expect(
      moveEndToUndoOf(readCorrections(), REF, isMoveEndBack, new Set())
    ).toBeUndefined();
    // biome-ignore lint/performance/noAwaitInLoops: each list app in turn
    await expect(undoAnswer(REF)).rejects.toThrow("changed on your list since");
  }
  expect(tick).toHaveBeenCalledTimes(1);
  expect(readCorrections()).toHaveLength(lines);
  expect(readMatterByIdIndexed(M)?.revision).toBe(tapped);
});

test("undo-step-done: a later word of his on its steps blocks his Undo, and one that failed after the store finishes on retry", async () => {
  await tap();
  ledger({ completed: true });
  tick.mockRejectedValueOnce(new Error("list app down"));
  await expect(undoAnswer(REF)).rejects.toThrow("list app down");
  // The store went back first; the retry finds it back and finishes.
  const back = readMatterByIdIndexed(M)?.revision;
  expect(readMatterByIdIndexed(M)).toMatchObject({ lifecycle: "open" });
  await undoAnswer(REF);
  expect(readMatterByIdIndexed(M)?.revision).toBe(back);
  expect(readCorrections().at(-1)).toMatchObject({
    kind: "observations-restored",
  });

  // Ended again, then marked outdated by his later word: lifting it would undo that word too.
  rmSync(CORRECTIONS, { force: true });
  await tap();
  await recordCorrection({
    kind: "outdated",
    note: "his",
    observations: [OBS],
  });
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set())
  ).toBeUndefined();
});

test("undo-step-done: his Undo of Drop puts its items back where his list can, and none is offered where it can't", async () => {
  const drop = () =>
    endByHisWord(
      [now(ITEM, "todo_item")],
      '"Drop" on "Fix the gate"',
      undefined,
      true,
      M,
      false,
      {
        ref: REF,
        title: "Fix the gate",
      }
    );
  const can = spyOn(backend, "canRestoreTodoItems").mockReturnValue(false);
  await drop();
  expect(readCorrections().some((c) => c.kind === "move-ended")).toBe(false);

  rmSync(CORRECTIONS, { force: true });
  can.mockReturnValue(true);
  rmSync(MATTER_LOG, { force: true });
  seedMatterEvents([matter()]);
  await drop();
  ledger({ deleted: true });
  await undoAnswer(REF);
  expect(tick).toHaveBeenLastCalledWith(
    [ITEM],
    `Undo of Drop (${REF}).`,
    "restore"
  );
  can.mockRestore();
});

test("undo-step-done: a dropped item he put back and ticked himself refuses his Undo, and a deleted step offers none", async () => {
  const can = spyOn(backend, "canRestoreTodoItems").mockReturnValue(true);
  await endByHisWord(
    [now(ITEM, "todo_item")],
    '"Drop" on "Fix the gate"',
    undefined,
    true,
    M,
    false,
    {
      ref: REF,
      title: "Fix the gate",
    }
  );
  const dropped = readMatterByIdIndexed(M)?.revision;
  ledger({ deleted: true }, { completed: true, deleted: false });
  await expect(undoAnswer(REF)).rejects.toThrow("changed on your list since");
  expect(readMatterByIdIndexed(M)?.revision).toBe(dropped);
  expect(
    moveEndToUndoOf(readCorrections(), REF, isStoreBack, new Set([ITEM]))
  ).toBeUndefined();
  can.mockRestore();
});

test("undo-step-done: a deletion while his tap ran, after its words were read, hides them too", async () => {
  ledger({ completed: true });
  await endByHisWord(
    [now(ITEM, "todo_item"), now(OBS, "promise")],
    "tap",
    undefined,
    false,
    M,
    true,
    {
      context: "Your move.",
      ref: REF,
      said: {
        at: "2026-12-01",
        by: null,
        channel: null,
        text: "Fix the gate",
        to: null,
      },
      title: "Fix the gate",
      // Read before the deletion below, as if it landed during the tap.
      wordsReadAt: "2000-01-01T00:00:00.000Z",
    }
  );
  const shown = await readThread();
  expect("opening" in shown && shown.opening?.asks).toContainEqual(
    expect.objectContaining({
      decision: expect.objectContaining({ said: expect.anything() }),
      ref: REF,
    })
  );
  await recordCorrection({
    at: "2000-01-01T00:00:00.000Z",
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["unit_00000000a0d1"],
    said: "that goes",
    shown: [],
    withSources: false,
  });
  const hidden = await readThread();
  expect("opening" in hidden && hidden.opening?.asks).toContainEqual(
    expect.objectContaining({
      decision: expect.objectContaining({ context: null, said: null }),
      ref: REF,
    })
  );
});

// Regression step-ending-written-same-minute: his `outdated` said in words (no tap) ends its step in the log at once, as his.
test("step-ending-written-same-minute: his outdated on an open matter's observation writes the owner's step_ended to the log", async () => {
  await recordHisCorrection({
    kind: "outdated",
    observations: [OBS],
    outcome: "dropped",
  });
  expect(readMatterLog(MATTER_LOG).at(-1)).toMatchObject({
    by: "owner",
    ending: "dropped",
    kind: "step_ended",
    matterId: M,
  });
  expect(
    projectMatterLog(NO_DELETIONS, undefined, MATTER_LOG)
      .matters.find((m) => m.id === M)
      ?.steps.find((s) => s.refs[0]?.ref === OBS)
  ).toMatchObject({ endedBy: "owner", ending: "dropped" });
});

test("undo-completed-once: every completion condition is required, including the observation lift", async () => {
  ledger({ completed: true });
  const anchor = endMatterSteps(M, [ITEM, OBS], false)?.eventId ?? "";
  const end = await recordCorrection({
    items: [ITEM],
    kind: "move-ended",
    matter: M,
    matterEventId: anchor,
    ref: REF,
    steps: [ITEM, OBS],
    title: "Gate",
  });
  if (end.kind !== "move-ended") {
    throw new Error("expected tap");
  }
  expect(isStoreBack(end)).toBe(true); // no suffix
  const undoEvent = (kind: "reopened" | "step_reopened", step?: string) =>
    appendMatterEvent({
      at: clock().toISOString(),
      by: "owner",
      kind,
      matterId: M,
      undoes: anchor,
      ...(kind === "reopened"
        ? { refs: [] }
        : {
            step: readMatterByIdIndexed(M)?.steps.find((s) =>
              s.refs.some((r) => r.ref === step)
            )?.id,
          }),
    } as Parameters<typeof appendMatterEvent>[0]);
  undoEvent("step_reopened", ITEM);
  expect(isStoreBack(end)).toBe(true); // matter still closed
  undoEvent("reopened");
  expect(isStoreBack(end)).toBe(true); // observation step still ended
  undoEvent("step_reopened", OBS);
  expect(isStoreBack(end)).toBe(true); // item still completed
  ledger({ completed: false });
  expect(isStoreBack(end)).toBe(true); // no observation lift
  await recordCorrection({
    kind: "observations-restored",
    observations: [OBS],
  });
  expect(isStoreBack(end)).toBe(false);
  const before = readMatterLog().length;
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer");
  expect(readMatterLog()).toHaveLength(before);
  expect(
    moveEndToUndoOf(readCorrections(), REF, isMoveEndBack, new Set())
  ).toBeUndefined();
});

test("undo-completed-once: no-item completed Undo cannot run a second time", async () => {
  await endByHisWord([now(OBS, "promise")], "done", undefined, false, M, true, {
    ref: REF,
    title: "Gate",
  });
  await undoAnswer(REF);
  const before = [readMatterLog().length, readCorrections().length];
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer");
  expect([readMatterLog().length, readCorrections().length]).toEqual(before);
});

test("explicit-reopen-settles-tap: its uncited reopens never authorize an Undo retry", async () => {
  await tap();
  recordMatterControl(M, { kind: "reopen" });
  expect(
    moveEndToUndoOf(readCorrections(), REF, isMoveEndBack, new Set())
  ).toBeUndefined();
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer");
});

test("undo-reads-log-event-ids: a replaced anchor with the same count, missing anchor and wrong citation all refuse", async () => {
  await tap();
  const end = readCorrections().find((c) => c.kind === "move-ended");
  if (end?.kind !== "move-ended" || !end.matterEventId) {
    throw new Error("expected anchor");
  }
  expect(isStoreBack({ ...end, matterEventId: undefined })).toBe(false);
  expect(isStoreBack({ ...end, matterEventId: "mev_00000000ffff" })).toBe(
    false
  );
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    kind: "reopened",
    matterId: M,
    refs: [],
    undoes: "mev_00000000ffff",
  });
  expect(isStoreBack(end)).toBe(false);
  expect(isMoveEndBack(end)).toBe(false);
});

test("undo-reads-log-event-ids: a new tap with no accepted end has no settled row", async () => {
  await tap();
  await tap(); // already closed: the second tap writes no accepted matter end
  const last = readCorrections().findLast((c) => c.kind === "move-ended");
  expect(last?.kind === "move-ended" && last.matterEventId).toBeUndefined();
  expect(
    moveEndToUndoOf(readCorrections(), REF, isMoveEndBack, new Set())
  ).toBeUndefined();
  const thread = await readThread();
  expect(
    "opening" in thread &&
      thread.opening?.asks.some((a) => "ref" in a && a.ref === REF && !a.isOpen)
  ).toBe(false);
});

test("undo-book-resolved-steps: closeWhole Done on synthesized unit refs can be undone without stored log steps", async () => {
  const source = { at: clock().toISOString(), ref: "unit_000000000ccc" };
  const snapshot = matterNowFixture({
    ...matter(),
    primary: source,
    sources: [source],
    steps: [],
  });
  const [view] = matterBookOf(
    [snapshot],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: [],
      refOf: (ref) => ref,
      retired: new Map(),
      todoItems: [],
    },
    "2026-12-01"
  );
  if (!view) {
    throw new Error("expected resolved book view");
  }
  expect(view.steps.map((s) => s.ref)).toEqual([source.ref]);
  rmSync(MATTER_LOG, { force: true });
  appendMatterEvent({
    at: source.at,
    by: "owner",
    goal: snapshot.goal,
    kind: "opened",
    matterId: M,
    origin: "ask",
    people: [],
    primary: source,
    projects: [],
  });
  await endByHisWord(view.steps, "done", undefined, false, M, true, {
    ref: REF,
    title: "Gate",
  });
  expect(readMatterByIdIndexed(M)?.steps).toEqual([]);
  expect(await undoAnswer(REF)).toMatchObject({
    changed: { state: "open" },
    kind: "your move",
  });
  await expect(undoAnswer(REF)).rejects.toThrow("has no answer");
});

test("Undo eligibility and completion use one indexed matter-plus-events snapshot per check", async () => {
  await tap();
  const end = readCorrections().find((c) => c.kind === "move-ended");
  if (end?.kind !== "move-ended") {
    throw new Error("expected tap");
  }
  const read = spyOn(matterIndex, "readMatterWithEventsIndexed");
  try {
    for (const check of [isStoreBack, isMoveEndBack]) {
      read.mockClear();
      check(end);
      expect(read).toHaveBeenCalledTimes(1);
    }
  } finally {
    read.mockRestore();
  }
});

test("a closing matter with a cited step restoration is not already undone until reopened", async () => {
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    kind: "closing",
    matterId: M,
    refs: [],
  });
  const anchor = endMatterSteps(M, [ITEM], false)?.eventId;
  const end = await recordCorrection({
    items: [],
    kind: "move-ended",
    matter: M,
    matterEventId: anchor,
    ref: REF,
    steps: [ITEM],
    title: "Gate",
  });
  if (end.kind !== "move-ended" || !anchor) {
    throw new Error("expected tap");
  }
  const step = readMatterByIdIndexed(M)?.steps.find((s) =>
    s.refs.some((r) => r.ref === ITEM)
  );
  if (!step) {
    throw new Error("expected step");
  }
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    kind: "step_reopened",
    matterId: M,
    step: step.id,
    undoes: anchor,
  });
  expect(readMatterByIdIndexed(M)?.lifecycle).toBe("closing");
  expect(isStoreBack(end)).toBe(true);
  expect(isStoreBack(end)).toBe(true);
});

test("step-owner-ref-only: a sibling's evidence cannot authorize its restoration or affect completion", async () => {
  const raising = "msg:gmail|a0d01";
  rmSync(MATTER_LOG, { force: true });
  const at = clock().toISOString();
  seedMatterEvents([
    {
      ...matter(),
      steps: [
        {
          kind: "todo_item",
          ref: ITEM,
          refs: [
            { at, ref: ITEM },
            { at, ref: raising },
          ],
        },
        { kind: "promise", ref: OBS },
      ],
    },
  ]);
  const sibling = readMatterByIdIndexed(M)?.steps.find(
    (s) => s.refs[0]?.ref === ITEM
  );
  if (!sibling) {
    throw new Error("expected carried step");
  }
  expect(sibling.refs[1]?.ref).toBe(raising);
  const ended = endMatterSteps(M, [ITEM], false);
  const anchor = ended?.eventId ?? "";
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    kind: "step_reopened",
    matterId: M,
    step: sibling.id,
    undoes: anchor,
  });
  const end = await recordCorrection({
    items: [],
    kind: "move-ended",
    matter: M,
    matterEventId: anchor,
    ref: REF,
    steps: [raising],
    title: "Gate",
  });
  if (end.kind !== "move-ended") {
    throw new Error("expected tap");
  }
  expect(isStoreBack(end)).toBe(false);
  expect(isMoveEndBack(end)).toBe(false);
});

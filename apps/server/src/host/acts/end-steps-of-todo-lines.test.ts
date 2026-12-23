import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { recordInstantsNow } from "../../memory/matters/matter-events";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { LEDGER, MATTER_LOG } from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { endStepsOfTodoLines } from "./change-todo-item";

// His tick or removal of a to-do item is his act: it closes the matter that item raised, a protected one too, once
// nothing else is left to do (plan 2026-12-22-quiet-attention, PR 2). Made-up items.

const ID = "matter_00000000d001";
const ITEM = "entry_00000000d001";
const TARGET = "reminder:d001";
const ADDED = "2026-12-01T09:00:00.000Z";

const clear = () => {
  for (const f of [LEDGER, MATTER_LOG]) {
    rmSync(f, { force: true });
  }
};
beforeEach(() => {
  clear();
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay the water bill" },
      at: ADDED,
      id: ITEM,
      target: TARGET,
    }),
  ]);
});
afterEach(clear);

const seed = (steps: { kind: "to_do" | "todo_item"; ref: string }[]) =>
  seedMatterEvents([
    {
      at: ADDED,
      followedFor: "money",
      goal: "The water bill is paid",
      id: ID,
      origin: "inferred",
      primary: { at: ADDED, ref: ITEM },
      steps,
    },
  ]);
const list = (id: string, at: string, after: Record<string, unknown>) => {
  const line = action({ after, at, id, kind: "edit", target: TARGET });
  appendJsonl(LEDGER, LedgerEntry, [line]);
  endStepsOfTodoLines([line]);
  return readMatterById(ID);
};
const ticked = () =>
  list("entry_00000000d002", "2026-12-02T09:00:00.000Z", { completed: true });
const removed = () =>
  list("entry_00000000d003", "2026-12-02T09:00:00.000Z", { deleted: true });

test("typed-item-ticked-closes: his tick of the item that raised a protected matter closes it, with a step on it or none", () => {
  seed([]);
  expect(ticked()).toMatchObject({
    closed: { ending: "done" },
    lifecycle: "closed",
  });
});

test("typed-item-ticked-closes: the item is its step", () => {
  seed([{ kind: "todo_item", ref: ITEM }]);
  expect(ticked()).toMatchObject({
    closed: { ending: "done" },
    lifecycle: "closed",
  });
});

test("typed-item-removed-closes: his removal of it drops a protected matter, with a step on it or none", () => {
  seed([]);
  expect(removed()).toMatchObject({
    closed: { ending: "dropped" },
    lifecycle: "closed",
  });
  clear();
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay the water bill" },
      at: ADDED,
      id: ITEM,
      target: TARGET,
    }),
  ]);
  seed([{ kind: "todo_item", ref: ITEM }]);
  expect(removed()).toMatchObject({
    closed: { ending: "dropped" },
    lifecycle: "closed",
  });
});

test("typed-item-ticked-with-another-step: it stays open while another step is", () => {
  seed([
    { kind: "todo_item", ref: ITEM },
    { kind: "to_do", ref: "msg:whatsapp|d9" },
  ]);
  expect(ticked()?.lifecycle).toBe("open");
});

const lost = () =>
  list("entry_00000000d004", "2026-12-02T09:00:00.000Z", { lost: true });

test("typed-item-lost: a list that lost the item is not his act, nor proof of one", () => {
  seed([]);
  expect(lost()?.lifecycle).toBe("open");
  expect(recordInstantsNow()(ITEM)).toBeUndefined();
});

test("lost-item-ends-no-step: a message's matter whose only step is a lost item stays open, its step too", () => {
  seedMatterEvents([
    {
      at: ADDED,
      followedFor: "money",
      goal: "The water bill is paid",
      id: ID,
      origin: "inferred",
      primary: { at: ADDED, ref: "msg:whatsapp|d1" },
      steps: [{ kind: "todo_item", ref: ITEM }],
    },
  ]);
  const m = lost();
  expect(m?.lifecycle).toBe("open");
  expect(m?.steps[0]?.ending).toBeUndefined();
  expect(ticked()).toMatchObject({
    closed: { ending: "done" },
    lifecycle: "closed",
  });
});

test("closing-matter-closes-on-his-tick: raised by the item or holding it as a step, and not while another step is open", () => {
  const closing = (
    ref: string,
    steps: { kind: "to_do" | "todo_item"; ref: string }[]
  ) => {
    rmSync(MATTER_LOG, { force: true });
    seedMatterEvents([
      {
        at: ADDED,
        closingRefs: [{ at: ADDED, ref: "msg:whatsapp|d5" }],
        followedFor: "money",
        goal: "The water bill is paid",
        id: ID,
        origin: "inferred",
        primary: { at: ADDED, ref },
        steps,
      },
    ]);
    expect(readMatterById(ID)?.lifecycle).toBe("closing");
    return ticked()?.lifecycle;
  };
  const step = { kind: "todo_item" as const, ref: ITEM };
  expect(closing(ITEM, [])).toBe("closed");
  expect(closing("msg:whatsapp|d1", [step])).toBe("closed");
  expect(
    closing("msg:whatsapp|d1", [
      step,
      { kind: "to_do", ref: "msg:whatsapp|d9" },
    ])
  ).toBe("closing");
});

import { expect, test } from "bun:test";

import { LedgerEntry } from "../../../records/ledger-entry";
import { receiptOf } from "../../../wire/main-session-wire";
import type { DirectoryEntryChange } from "../../acts/change-directory-entry";
import {
  directoryReceiptOf,
  directoryRefOf,
} from "../../acts/change-directory-entry";
import { correctionReceiptOf } from "./memory-correction-tools";
import { todoReceiptOf } from "./todo-list-tools";

// Each confirmed write's receipt line is its writer's, from what landed (plan 2026-12-17-write-receipts).

test("a correction's receipt names what it did, a matter's drop apart from its close", () => {
  expect(
    [
      { kind: "outdated", matter: "matter_x", outcome: "dropped" },
      { kind: "outdated", matter: "matter_x" },
      { kind: "outdated", observations: ["obs_x"] },
      { kind: "wrong" },
      { kind: "matter-reopened", matter: "matter_x" },
      { holder: "owner", kind: "matter-holder", matter: "matter_x" },
      { holder: "life", kind: "matter-holder", matter: "matter_x" },
      { kind: "matter-later", matter: "matter_x" },
      { kind: "deferred" },
      { kind: "owner-request-dismissed" },
      { kind: "same-person" },
    ].map(correctionReceiptOf)
  ).toEqual([
    "Dropped a matter",
    "Closed a matter as done",
    "Marked a fact as no longer true",
    "Corrected a fact",
    "Reopened a matter",
    "Marked a matter as yours to handle",
    "Handed a matter back to Life",
    "Put a matter off",
    "Put a card off",
    "Dismissed a question",
    "Corrected your memory",
  ]);
});

test("a directory change's receipt and the ref it opens", () => {
  const said = "made-up words";
  const changes: DirectoryEntryChange[] = [
    { action: "add", kind: "project", name: "Tidy cards", said },
    { action: "remove", id: "tidy-cards", kind: "project", said },
    { action: "edit", id: "sam", kind: "person", said },
    { action: "reorder", kind: "goal", order: [2, 1], said },
    { action: "edit", kind: "me", said, text: "x" },
  ];
  expect(
    changes.map((a) => [directoryReceiptOf(a), directoryRefOf(a)])
  ).toEqual([
    ['Added project "Tidy cards"', "project:tidy-cards"],
    ['Removed project "tidy-cards"', undefined],
    ['Changed person "sam"', "person:sam"],
    ["Reordered your goals", undefined],
    ["Changed who you are", undefined],
  ]);
});

test("a receipt has a row per confirmed change, in order, with the words it kept and what it opens; none without one", () => {
  expect(
    receiptOf([
      {
        kind: "done",
        ref: "ins_000000000001",
        savedWords: "Only tell me about a test parcel on its day",
        what: "New instruction",
      },
      { kind: "done", what: 'Added project "Tidy cards"' },
      // Stored before each write named itself, and before an instruction's row had its words.
      { kind: "done", savedWords: "the test boiler is fixed" },
      { kind: "done", what: "Updated your instructions" },
      { kind: "done" },
      { kind: "setting" },
    ])
  ).toEqual({
    rows: [
      {
        ref: "ins_000000000001",
        savedWords: "Only tell me about a test parcel on its day",
        what: "New instruction",
      },
      { what: 'Added project "Tidy cards"' },
      { savedWords: "the test boiler is fixed", what: "Saved to memory" },
      { what: "Updated your instructions" },
    ],
  });
  expect(receiptOf([{ kind: "setting" }, { kind: "done" }])).toBeUndefined();
});

test("a to-do receipt names the change and the item, never his quote", () => {
  const entry = (kind: string, after: object, before?: object) =>
    LedgerEntry.parse({
      after,
      at: "2026-12-17T10:00:00Z",
      ...(before ? { before } : {}),
      id: "entry_0123456789ab",
      kind,
      result: "ok",
      schemaVersion: 1,
      target: "reminders:1",
      via: "connector",
      why: "test",
    });
  expect(
    todoReceiptOf(entry("add", { list: "Groceries", title: "Milk" }))
  ).toBe('Added to-do "Milk"');
  expect(todoReceiptOf(entry("done", {}, { title: "Milk" }))).toBe(
    'Ticked off to-do "Milk"'
  );
  expect(todoReceiptOf(entry("restore", {}))).toBe("Restored a to-do");
});

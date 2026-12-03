import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { clock, DAY } from "../core/clock";
import { appendJsonl } from "../core/files";
import { LedgerEntry } from "../records/ledger-entry";
import { readActionLog } from "./action-log";
import { DECISIONS } from "./decision-lines";
import { answerDecision, requestDecision } from "./decisions";
import { INSTRUCTIONS, recordInstruction } from "./instructions";
import { LEDGER } from "./memory-files";
import { action } from "./record-fixtures";

// The action log: each act with the owner's words that allowed it. Made-up people.

afterEach(() => {
  for (const f of [LEDGER, INSTRUCTIONS, DECISIONS]) {
    rmSync(f, { force: true });
  }
});

test("each act carries his words, newest first; a failed change or a card that did nothing is no act", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action(),
    action({
      at: "2026-10-16T10:00:00.000Z",
      id: "entry_bbbbbbbbbbbb",
      result: "failed",
    }),
  ]);
  const rule = recordInstruction({
    effect: "no-drafts",
    said: "never draft to Kit",
    scope: "person:kit",
    text: "No drafts to Kit",
  });
  const card = await requestDecision("planner", {
    context: "Kit asked.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Yes" },
      { id: "wait", label: "Wait" },
    ],
    question: "Call Kit?",
    title: "Kit",
  });
  await answerDecision(card.id, ["yes"]);

  const { acts, more } = readActionLog();
  expect(more).toBe(false);
  expect(acts).toEqual([
    {
      act: "instruction",
      allowedBy: "never draft to Kit",
      at: rule.at,
      ref: rule.id,
      what: "no-drafts on person:kit: No drafts to Kit",
    },
    {
      act: "todo add",
      allowedBy: "write that down in the to-dos",
      at: "2026-10-15T10:00:00.000Z",
      ref: "entry_0123456789ab",
      what: "he asked",
    },
  ]);
  expect(readActionLog({ limit: 1 })).toMatchObject({
    acts: [{ act: "instruction" }],
    more: true,
  });
  expect(readActionLog({ before: rule.at }).acts.map((a) => a.ref)).toEqual([
    "entry_0123456789ab",
  ]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { clock, DAY } from "../core/clock";
import { appendJsonl } from "../core/files";
import { OWNER_CHANGES } from "../core/owner-changes";
import { changeSetting } from "../core/settings";
import { DECISIONS } from "../memory/decision-lines";
import { answerDecision, requestDecision } from "../memory/decisions";
import { cutOf, deletionsOf } from "../memory/deletions";
import { INSTRUCTIONS, recordInstruction } from "../memory/instructions";
import {
  APPOINTMENT_EVENTS,
  CORRECTIONS,
  LEDGER,
  readCorrections,
} from "../memory/memory-files";
import { action } from "../memory/record-fixtures";
import { AppointmentEvent } from "../records/appointment";
import { LedgerEntry } from "../records/ledger-entry";
import { Correction } from "../records/observation";
import { readActionLog } from "./action-log";

// The action log: each act with the owner's words that allowed it. Made-up people.

const clear = () => {
  for (const f of [
    LEDGER,
    INSTRUCTIONS,
    DECISIONS,
    OWNER_CHANGES,
    CORRECTIONS,
    APPOINTMENT_EVENTS,
  ]) {
    rmSync(f, { force: true });
  }
};
beforeEach(clear);
afterEach(clear);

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

test("what he deleted or cut is no act: an instruction by its id, a ledger line by the words it quotes", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [action()]);
  const rule = recordInstruction({
    said: "keep it short",
    scope: "all",
    text: "Short",
  });
  const quote = action().instruction?.ref ?? "";
  const correction = (over: object) => ({
    at: "2026-12-01T11:00:00Z",
    cuts: [],
    kind: "deleted" as const,
    oldHashes: [],
    refs: [],
    said: "remove that",
    schemaVersion: 1 as const,
    shown: [],
    withSources: false,
    ...over,
  });
  expect(
    readActionLog({}, deletionsOf([correction({ refs: [rule.id] })])).acts.map(
      (a) => a.act
    )
  ).toEqual(["todo add"]);
  const cut = deletionsOf([
    correction({ cuts: [cutOf(quote, "write that down", 0, "write".length)] }),
  ]);
  expect(readActionLog({}, cut).acts.map((a) => a.act)).toEqual([
    "instruction",
  ]);
});

test("his settings, his agents, his corrections and deletions, and his calendar's appointments are acts too", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  changeSetting({ monthlyUsd: 40 }, "his tap in his app");
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        agent: "desk",
        agentChange: { action: "stop", agent: "agt_0a" },
        confidence: "high",
      },
      kind: "ask",
    }),
  ]);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-01T09:00:00Z",
      kind: "outdated",
      note: "I paid Kit back",
      observations: ["obs_0123456789ab"],
      schemaVersion: 1,
    },
    {
      at: "2026-12-01T10:00:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["obs_0123456789ab"],
      said: "forget what I owed Kit",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const event = {
    appointment: "apt_0123456789ab",
    calendar: "cal",
    event: "ev1",
    observations: ["obs_0123456789ab"],
    schemaVersion: 1 as const,
  };
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    { ...event, at: "2026-12-02T09:00:00Z", op: "created" },
    { ...event, at: "2026-12-02T10:00:00Z", op: "refused" },
    // A failed Undo: his no written again at the same instant is no act.
    { ...event, at: "2026-12-02T11:00:00Z", op: "restored" },
    // The Undo's sync wrote another appointment between the two lines: that one stays an act.
    {
      ...event,
      appointment: "apt_bbbbbbbbbbbb",
      at: "2026-12-02T11:00:00Z",
      event: "ev2",
      op: "created",
    },
    { ...event, at: "2026-12-02T11:00:00Z", op: "refused" },
  ]);

  // Read as if nothing were deleted yet: the deletion below covers what the rest is about.
  const { acts } = readActionLog({}, deletionsOf([]));
  expect(acts.map((a) => a.act)).toEqual([
    "setting",
    "appointment added",
    "appointment removed",
    "appointment added",
    "deleted",
    "correction outdated",
    "agent stop",
  ]);
  expect(acts[0]).toMatchObject({
    allowedBy: "his tap in his app",
    ref: "monthlyUsd",
    what: "monthlyUsd set to 40",
  });
  expect(acts.find((a) => a.act === "agent stop")).toMatchObject({
    allowedBy: "write that down in the to-dos",
    what: '{"agent":"agt_0a"}: not applied yet',
  });
  expect(acts.find((a) => a.act === "deleted")).toMatchObject({
    allowedBy: "his words (only their digest is kept)",
    what: 'refs ["obs_0123456789ab"]',
  });
  expect(acts.find((a) => a.act === "correction outdated")?.allowedBy).toBe(
    "I paid Kit back"
  );
  // A correction or an appointment read only from what he deleted since is no act.
  const gone = deletionsOf(
    readCorrections().filter((c) => c.kind === "deleted")
  );
  expect(
    readActionLog({}, gone)
      .acts.map((a) => a.act)
      .filter((a) => a.startsWith("correction") || a.startsWith("appointment"))
  ).toEqual([]);
});

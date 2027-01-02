import { describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { HOUR, MIN } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { outdatedBy, retiredBy } from "../../memory/corrections/status-folds";
import { readLedger } from "../../memory/ledger/read-ledger";
import { day as readDay } from "../../memory/reads/read-day";
import {
  CORRECTIONS,
  INDEX,
  LEDGER,
  OBSERVATIONS,
  UNITS,
} from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { Observation } from "../../records/observation";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import { reminders } from "../../todo-list/apple-reminders";
import { endTurnsCutByRestart } from "../agent-turns/recover-agent-turns";
import {
  register,
  replaceMatterWorkNotes,
} from "../assignments/assignment-writes";
import { nextWakeOf, waitOf } from "../contracts/wake-rule";
import {
  callAgentToolOf,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { askLife } from "./main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

// Synthetic generalization contracts: no live reminders, sends, bookings, or owner data.
const TWO_HOURS = 2;
const THIRTY_DAYS_HOURS = 30 * 24;
const MONTH_LEN = 7;
const HIGH_CONF = 0.95;
const HIGHER_CONF = 0.98;
const NORMAL_IMPORTANCE = 2;
const REMINDER_DAY = "2026-12-16";
const REMINDER_T0 = Date.parse(`${REMINDER_DAY}T09:00:00.000Z`);
const FALLBACK_UNTIL = `${REMINDER_DAY}T13:15:00.000Z`;
const REMINDER_DEADLINE_ISO = `${REMINDER_DAY}T14:30:00.000Z`;
const TIMED_DUE = `${REMINDER_DAY} 14:30`;
const ORIGINAL_ASK = "Find the dentist number and remind me at 14:30 today";

const readLedgerText = async (): Promise<string> => {
  try {
    return await readFile(LEDGER, "utf8");
  } catch {
    return "";
  }
};

const runMainReminderControls = async (
  t: ReturnType<typeof setup>,
  mainId: string
) => {
  setSettings({ todoList: { backend: "reminders" } });
  const timedRaw = await callAgentToolOf(t, mainId, "change_todo_item", {
    due: TIMED_DUE,
    kind: "add",
    list: "Reminders",
    said: ORIGINAL_ASK,
    title: "Call synthetic clinic",
  });
  const dateOnlyRaw = await callAgentToolOf(t, mainId, "change_todo_item", {
    due: REMINDER_DAY,
    kind: "add",
    list: "Reminders",
    said: "Remind me today to pack charger",
    title: "Pack charger",
  });
  const ledgerBeforeRefusal = readLedger().length;
  setSettings({
    todoList: { account: "owner@example.test", backend: "google" },
  });
  const refusalRaw = await callAgentToolOf(t, mainId, "change_todo_item", {
    due: TIMED_DUE,
    kind: "add",
    said: ORIGINAL_ASK,
    title: "Clinic timed alarm",
  });
  const ledgerAfterRefusal = readLedger().length;
  return {
    dateOnlyRaw,
    ledgerAfterRefusal,
    ledgerBeforeRefusal,
    refusalRaw,
    timedRaw,
  };
};

const MAX_WAIT_TICKS = 40;

const waitForSaid = async (
  fake: ReturnType<typeof setup>["fake"],
  count: number
): Promise<string> => {
  const waitTicks = async (ticksLeft: number): Promise<void> => {
    if (ticksLeft > 0 && fake.said.length < count) {
      await flush();
      await waitTicks(ticksLeft - 1);
    }
  };
  await waitTicks(MAX_WAIT_TICKS);
  return fake.said.at(-1)?.ref ?? "";
};

const runMainSessionReminderAndHandOff = async (
  t: ReturnType<typeof setup>,
  workerId: string
) => {
  const prevSettings = settings().todoList;
  const calls: unknown[] = [];
  const infoSpy = spyOn(reminders, "info").mockImplementation((id) =>
    Promise.resolve({
      dueDate: id === "rem_1" ? TIMED_DUE : REMINDER_DAY,
      list: "Reminders",
      alarms: 1,
    })
  );
  const addSpy = spyOn(reminders, "add").mockImplementation((c) => {
    calls.push(c);
    return Promise.resolve({ id: `rem_${calls.length}` });
  });
  try {
    const answered = askLife(
      t.agentService,
      { words: ORIGINAL_ASK },
      () => undefined
    );
    const mainRef = await waitForSaid(t.fake, 1);
    const mainId = agentInRole(t.agentService.db, "main")?.id;
    if (typeof mainId !== "string" || mainRef === "") {
      throw new Error("missing main session turn");
    }
    const controls = await runMainReminderControls(t, mainId);
    const handedRaw = await callAgentToolOf(
      t,
      mainId,
      "forward_owner_ask_to_agent",
      { agent: workerId, kind: "research", said: ORIGINAL_ASK }
    );
    t.fake.hear(mainRef, {
      kind: "words",
      text: "Set your 14:30 reminder and started looking up the clinic number.",
    });
    t.fake.exit(mainRef, true);
    await answered;
    return { ...controls, calls, handedRaw };
  } finally {
    infoSpy.mockRestore();
    addSpy.mockRestore();
    setSettings({ todoList: prevSettings });
  }
};

const buildItineraryObservations = (
  day: string,
  uOld: ReturnType<typeof unit>,
  uNew: ReturnType<typeof unit>
): Observation[] => {
  const emptySubjects: string[] = [];
  const baseObs = {
    area: null,
    date: day,
    importance: NORMAL_IMPORTANCE,
    modality: "plan" as const,
    schemaVersion: 1 as const,
    subjects: emptySubjects,
    type: "news" as const,
    tz: "UTC",
    validFrom: day,
    validTo: null,
    when: day,
  };
  return [
    {
      ...baseObs,
      at: `${day}T07:05:00.000Z`,
      confidence: HIGH_CONF,
      id: "obs_000000000101",
      madeBy: { ...madeBy, unitHash: uOld.hash },
      quote: "Train departs at 10:00",
      source: { channel: "gmail", ref: "msg-itin-1" },
      speaker: "airline",
      text: "Train departs at 10:00",
      unit: uOld.id,
    },
    {
      ...baseObs,
      at: `${day}T11:31:00.000Z`,
      confidence: HIGHER_CONF,
      id: "obs_000000000102",
      madeBy: { ...madeBy, unitHash: uNew.hash },
      quote: "Moved to the 14:45 express train",
      source: { channel: "whatsapp", ref: "msg-itin-2" },
      speaker: "travel-agency",
      text: "Train rescheduled to 14:45 express",
      unit: uNew.id,
    },
    {
      ...baseObs,
      at: `${day}T11:32:00.000Z`,
      confidence: HIGH_CONF,
      id: "obs_000000000103",
      madeBy: { ...madeBy, unitHash: uNew.hash },
      quote: "Deleted private leg",
      source: { channel: "whatsapp", ref: "msg-itin-3" },
      speaker: "travel-agency",
      text: "Deleted private leg at 19:00",
      unit: uNew.id,
    },
  ];
};

const seedChangedItineraryDay = (day: string): void => {
  const uOld = unit({
    date: day,
    end: `${day}T07:05:00.000Z`,
    id: "unit_000000000101",
    source: "gmail",
    start: `${day}T07:00:00.000Z`,
    title: "Original train ticket",
  });
  const uNew = unit({
    date: day,
    end: `${day}T11:31:00.000Z`,
    id: "unit_000000000102",
    source: "whatsapp",
    start: `${day}T11:30:00.000Z`,
    title: "Schedule update",
  });
  const units = [uOld, uNew];
  appendJsonl(join(UNITS, `${day.slice(0, MONTH_LEN)}.jsonl`), Unit, units);
  const observations = buildItineraryObservations(day, uOld, uNew);
  appendJsonl(
    join(OBSERVATIONS, `${day.slice(0, MONTH_LEN)}.jsonl`),
    Observation,
    observations
  );
  const corrections = buildItineraryCorrections(day);
  appendJsonl(CORRECTIONS, Correction, corrections);
  buildIndex(
    observations,
    INDEX,
    {
      corrections,
      live: new Set(units.map((u) => u.id)),
      retired: retiredBy(
        outdatedBy(corrections),
        new Set(observations.map((o) => o.id))
      ),
      standing: new Map(),
    },
    units.map((u) => ({ unit: u, verdict: verdict(u) }))
  );
};

const buildItineraryCorrections = (day: string): Correction[] => [
  {
    at: `${day}T11:35:00.000Z`,
    kind: "outdated",
    note: "Superseded by 14:45 reschedule",
    observations: ["obs_000000000101"],
    schemaVersion: 1,
  },
  {
    at: `${day}T11:36:00.000Z`,
    cuts: [],
    kind: "deleted",
    note: "owner deleted",
    oldHashes: [],
    refs: ["obs_000000000103"],
    said: "delete the private leg",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  },
];

const setupFallbackAfterRestart = async () => {
  setSystemTime(new Date(REMINDER_T0));
  const t = setup();
  const { agentService, fake } = t;
  agentService.runtimes = { fake: fake.runtime, pi: fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const id = register(agentService, {
    brief: "Test: synthetic errand helper",
    runtime: "fake",
  });
  const mainResult = await runMainSessionReminderAndHandOff(t, id);
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  const askRow = agentService.db
    .query<{ eventId: string }, []>(
      "select event_id as eventId from event where name = 'ask.told' order by rowid desc limit 1"
    )
    .get();
  await wakeDue(agentService);
  const firstRef = fake.said.at(-1)?.ref;
  if (typeof firstRef !== "string" || typeof askRow?.eventId !== "string") {
    throw new TypeError("missing initial worker turn or forwarded ask event");
  }
  const waitRaw = await callAgentToolOf(
    t,
    id,
    "set_assignment_wake_conditions",
    {
      events: [{ text_matches: "clinic|dentist" }],
      fallbackReason:
        "contact lookup produced no number; trigger fallback reminder before 14:30",
      reason: "Wait for clinic reply or fire timed fallback before 14:30",
      until: FALLBACK_UNTIL,
    }
  );
  fake.exit(firstRef, true);
  await flush();
  endTurnsCutByRestart(agentService);
  const afterRestart = currentAssignmentOf(agentService.db, id) ?? undefined;
  if (afterRestart === undefined) {
    throw new Error("missing assignment after restart");
  }
  return {
    afterRestart,
    agentService,
    askId: askRow.eventId,
    fake,
    id,
    mainResult,
    t,
    waitRaw,
  };
};

const runWorkerFallbackActions = async (
  t: ReturnType<typeof setup>,
  workerId: string,
  askId: string
) => {
  const readAskRaw = await callAgentToolOf(
    t,
    workerId,
    "read_forwarded_owner_ask",
    { ask: askId }
  );
  const fallbackCardRaw = await callAgentToolOf(
    t,
    workerId,
    "submit_request_for_owner",
    {
      ask: "Keep your 14:30 clinic reminder?",
      context:
        "Contact lookup found no number before the 14:30 clinic deadline; your timed reminder is set.",
      deadline: REMINDER_DEADLINE_ISO,
      options: [
        { id: "keep_reminder", label: "Keep 14:30 reminder" },
        { id: "drop", label: "Never mind" },
      ],
      question: "No clinic number turned up before 14:30 — keep the reminder?",
      push: "none",
      recommended: "keep_reminder",
      title: "Clinic number not found before 14:30",
    }
  );
  const workerTodoRefusal = await callAgentToolOf(
    t,
    workerId,
    "change_todo_item",
    {
      due: TIMED_DUE,
      kind: "add",
      list: "Reminders",
      said: "Add a reminder without his words",
      title: "Unauthorized worker write",
    }
  );
  return { fallbackCardRaw, readAskRaw, workerTodoRefusal };
};

describe("generalization: non-Matter work notes", (): void => {
  it("replaceMatterWorkNotes honestly reports non-persistence on direct non-Matter assignments", (): void => {
    const { agentService } = setup();
    const id = register(agentService, {
      brief: "Test: direct helper without a Matter",
      runtime: "fake",
    });
    const assignment = currentAssignmentOf(agentService.db, id);
    if (!assignment) {
      throw new Error("missing assignment");
    }
    const res = replaceMatterWorkNotes(
      agentService,
      assignment,
      "Draft notes that must not pretend to persist"
    );
    expect(res).toMatchObject({ ok: true, persisted: false });
    expect("note" in res && res.note).toContain("has no Matter");
  });
});

const runFallbackDeadlineCycle = async () => {
  const state = await setupFallbackAfterRestart();
  setSystemTime(new Date(Date.parse(FALLBACK_UNTIL) + MIN));
  await wakeDue(state.agentService);
  const wakeCause = openTurn(state.agentService.db, state.id)?.cause;
  const fallbackTurn = state.fake.said.at(-1);
  const worker = await runWorkerFallbackActions(state.t, state.id, state.askId);
  if (fallbackTurn !== undefined) {
    state.fake.exit(fallbackTurn.ref, true);
    await flush();
  }
  return { fallbackTurn, state, wakeCause, worker };
};

describe("generalization: same-day reminder fallback", (): void => {
  it("main-session 14:30 reminder and worker fallback turn both execute through real agent tools across restart", async (): Promise<void> => {
    const prevLedger = await readLedgerText();
    const prevAgentService = settings().agentService;
    try {
      const { fallbackTurn, state, wakeCause, worker } =
        await runFallbackDeadlineCycle();
      const { mainResult: m } = state;
      expect(m.calls).toStrictEqual([
        {
          due: TIMED_DUE,
          kind: "add",
          list: "Reminders",
          title: "Call synthetic clinic",
        },
        {
          due: REMINDER_DAY,
          kind: "add",
          list: "Reminders",
          title: "Pack charger",
        },
      ]);
      expect(m.timedRaw).toContain("alarm added");
      expect(m.timedRaw).toContain(`due ${TIMED_DUE}`);
      expect(m.dateOnlyRaw).toContain(`due ${REMINDER_DAY}`);
      expect(m.refusalRaw).toContain("Google Tasks cannot do this (no alarms)");
      expect(m.ledgerAfterRefusal).toBe(m.ledgerBeforeRefusal);
      expect(m.handedRaw).toContain("handed");
      expect(state.waitRaw).toContain(FALLBACK_UNTIL);
      expect(state.afterRestart.wait_until).toBe(FALLBACK_UNTIL);
      expect(Date.parse(FALLBACK_UNTIL)).toBeLessThan(
        Date.parse(REMINDER_DEADLINE_ISO)
      );
      expect(nextWakeOf(state.afterRestart, [], [])).toStrictEqual({
        at: Date.parse(FALLBACK_UNTIL),
        cause: "deadline",
      });
      expect(wakeCause).toBe("deadline");
      expect(fallbackTurn?.message).toContain(
        "Woken by the agent service: deadline."
      );
      expect(worker.readAskRaw).toContain(ORIGINAL_ASK);
      expect(worker.fallbackCardRaw).toContain(
        "Clinic number not found before 14:30"
      );
      expect(worker.workerTodoRefusal).toContain(
        "quote his words from this assignment"
      );
    } finally {
      setSystemTime();
      setSettings({ agentService: prevAgentService });
      writeWhole(LEDGER, prevLedger);
    }
  });
});

describe("generalization: wake window", (): void => {
  it("waitOf takes any future time up to 365 days, for multi-week itineraries and same-day fallbacks", (): void => {
    const now = Date.parse("2026-12-16T09:00:00.000Z");
    expect(
      "wait" in
        waitOf(
          {
            events: [],
            reason: "same-day timed fallback",
            until: new Date(now + TWO_HOURS * HOUR).toISOString(),
          },
          now
        )
    ).toBe(true);
    expect(
      "wait" in
        waitOf(
          {
            events: [],
            reason: "recheck changed flight itinerary next month",
            until: new Date(now + THIRTY_DAYS_HOURS * HOUR).toISOString(),
          },
          now
        )
    ).toBe(true);
    expect(
      "error" in
        waitOf(
          {
            events: [],
            reason: "in the past",
            until: new Date(now - MIN).toISOString(),
          },
          now
        )
    ).toBe(true);
  });
});

describe("generalization: changed itinerary", (): void => {
  it("changed itinerary surfaces current departure time from newer evidence while excluding superseded and deleted entries", async (): Promise<void> => {
    const day = "2026-12-16";
    seedChangedItineraryDay(day);
    const summary = await readDay(day);
    expect(summary).toContain("14:45 express");
    expect(summary).not.toContain("Train departs at 10:00");
    expect(summary).not.toContain("Deleted private leg");
  });
});

import { describe, expect, test as it, setSystemTime } from "bun:test";
import { rm } from "node:fs/promises";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { ASK_TOLD } from "../../events/events";
import { ask as recordAsk } from "../../host/acts/asks";
import { readActionLog } from "../../host/agents/action-log";
import { listedActionsForNight } from "../../host/night/night-reads";
import { readLedger } from "../../memory/ledger/read-ledger";
import type { MatterRecords } from "../../memory/matters/matter-steps";
import { matterReadingsOf } from "../../memory/matters/matter-steps";
import { readDayParts } from "../../memory/reads/read-day";
import { LEDGER } from "../../memory/store/memory-paths";
import type { LedgerEntry } from "../../records/ledger-entry";
import {
  isListed,
  isSpokenOrForwardedOwnerAsk,
  START_HELD_REF_PREFIX,
} from "../../records/ledger-entry";
import { KEEP_AT } from "../../records/unit";
import { readAgentTurnContext } from "../assignments/agent-packet";
import {
  openAssignment,
  register,
  tellAssignment,
} from "../assignments/assignment-writes";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import type { AgentService } from "../store/agent-service-writes";
import { setup } from "../test-support/test-agent-service";
import { startOnHisWords } from "./agent-changes";

// Regression case: start-held-single-action-line

const NOW_ISO = "2026-12-10T10:00:00.000Z";
const NIGHT_ISO = "2026-12-10T12:00:00.000Z";
const DAY = "2026-12-10";
const MATTER_ID = "matter_000000002848";
const START_REF = "connector:start-held-2848";
const ORDINARY_TOLD_REF = "thread:ordinary-2848";
const FOLLOW_UP_WORDS = "Please also check the invoice date";
const ORDINARY_WORDS = "Ordinary follow-up words";
const ACTION_LOG_LIMIT = 50;

interface HeldStartFixture {
  agentService: AgentService;
  assignmentId: string;
  derivedAsk: LedgerEntry;
  derivedRef: string;
  ledger: readonly LedgerEntry[];
  ordinaryId: string;
  startAsk: LedgerEntry;
  started: { error: string } | { id: string };
  worker: string;
}

interface ConsumerSummary {
  actionLogHasDerived: boolean;
  actionLogHasOrdinary: boolean;
  actionLogHasStart: boolean;
  dayIds: string[];
  forwardedCount: number;
  forwardedWords: string;
  matterLedgerRefs: string[];
  nightIds: string[];
}

const stepObservationFor = (id: string): MatterRecords["observations"][0] => ({
  area: "general",
  at: NOW_ISO,
  date: DAY,
  id,
  importance: KEEP_AT,
  modality: "fact",
  quote: id,
  speaker: "person:owner",
  subjects: [],
  text: id,
  type: "to_do",
  unit: "unit_000000002848",
  when: DAY,
});

const buildMatterRecords = (
  ledger: readonly LedgerEntry[],
  heldRefs: readonly string[]
): MatterRecords => ({
  episodeOf: new Map(),
  isMailer: (): boolean => false,
  ledger,
  observations: heldRefs.map(stepObservationFor),
  refOf: (ref: string): string => ref,
  retired: new Map(),
  todoItems: [],
});

const makeAskEntry = (
  overrides: Partial<Pick<LedgerEntry, "after" | "id" | "instruction">>
): LedgerEntry => ({
  after: overrides.after ?? {
    agent: AGENT_SERVICE_ID,
    to: "assign_000000000001",
  },
  at: NOW_ISO,
  id: overrides.id ?? "entry_000000002848",
  instruction: overrides.instruction ?? {
    at: NOW_ISO,
    quote: FOLLOW_UP_WORDS,
    ref: `${START_HELD_REF_PREFIX}entry_000000000001`,
  },
  kind: "ask",
  result: "ok",
  schemaVersion: 1,
  target: "agent",
  via: "connector",
  why: "his words through Tell Life to one agent",
});

const setupWorkerOnMatter = async (): Promise<{
  agentService: AgentService;
  assignmentId: string;
  worker: string;
}> => {
  await rm(LEDGER, { force: true });
  const { agentService } = setup();
  setSystemTime(new Date(NOW_ISO));
  const worker = register(agentService, {
    brief: "Test worker",
    runtime: "fake",
  });
  const assignmentId = openAssignment(agentService, worker, {
    matter: MATTER_ID,
    openedBy: "owner",
    said: "Initial brief",
  });
  return { agentService, assignmentId, worker };
};

const seedHeldStartFixture = async (): Promise<HeldStartFixture> => {
  const { agentService, assignmentId, worker } = await setupWorkerOnMatter();
  const startAsk = recordAsk(
    { at: NOW_ISO, quote: FOLLOW_UP_WORDS, ref: START_REF },
    {
      agent: AGENT_SERVICE_ID,
      agentChange: { action: "start", matter: MATTER_ID },
    },
    "connector",
    "change registered agent"
  );
  const started = startOnHisWords(
    agentService,
    { action: "start", matter: MATTER_ID },
    FOLLOW_UP_WORDS,
    { askId: startAsk.id }
  );
  const ordinaryId = tellAssignment(
    agentService,
    assignmentId,
    ORDINARY_WORDS,
    { ref: ORDINARY_TOLD_REF }
  );
  const ledger = readLedger();
  const derivedRef = `${START_HELD_REF_PREFIX}${startAsk.id}`;
  const derivedAsk = ledger.find((a) => a.instruction?.ref === derivedRef);
  if (!derivedAsk) {
    throw new Error(`missing derived ask for ${derivedRef}`);
  }
  return {
    agentService,
    assignmentId,
    derivedAsk,
    derivedRef,
    ledger,
    ordinaryId,
    startAsk,
    started,
    worker,
  };
};

const readMatterLedgerRefs = (f: HeldStartFixture): string[] => {
  const heldRefs = [START_REF, f.derivedRef, ORDINARY_TOLD_REF];
  const readings = matterReadingsOf(
    [
      {
        areas: [],
        id: MATTER_ID,
        name: "Test matter",
        projects: [],
        steps: heldRefs.map((ref) => ({ ref })),
      },
    ],
    buildMatterRecords(f.ledger, heldRefs),
    DAY
  );
  return (readings[0]?.steps ?? [])
    .filter((s) => s.kind === "ledger")
    .map((s) => s.ref);
};

const readForwardedOutcome = async (
  f: HeldStartFixture
): Promise<{ forwardedCount: number; forwardedWords: string }> => {
  await receiveSpokenAndForwardedOwnerAsks(f.agentService);
  const forwardedWords = readForwardedOwnerAsk(
    f.agentService,
    { id: f.assignmentId },
    f.derivedAsk.id
  ).words;
  const forwarded = f.agentService.db
    .query<{ n: number }, [string, string]>(
      "select count(*) as n from event where name = ? and event_id = ?"
    )
    .get(ASK_TOLD, f.derivedAsk.id);
  return { forwardedCount: forwarded?.n ?? 0, forwardedWords };
};

const readConsumerSummary = async (
  f: HeldStartFixture
): Promise<ConsumerSummary> => {
  const { forwardedCount, forwardedWords } = await readForwardedOutcome(f);
  const day = await readDayParts(DAY);
  if (typeof day === "string") {
    throw new TypeError(`expected day parts, got: ${day}`);
  }
  const nightActions = listedActionsForNight(f.ledger, new Date(NIGHT_ISO));
  const logRefs = new Set(
    readActionLog({ limit: ACTION_LOG_LIMIT }).acts.map((a) => a.ref)
  );
  return {
    actionLogHasDerived: logRefs.has(f.derivedAsk.id),
    actionLogHasOrdinary: logRefs.has(f.ordinaryId),
    actionLogHasStart: logRefs.has(f.startAsk.id),
    dayIds: day.actions.map((a) => a.id),
    forwardedCount,
    forwardedWords,
    matterLedgerRefs: readMatterLedgerRefs(f),
    nightIds: nightActions.map((a) => a.id),
  };
};

describe("start-held-single-action-line", (): void => {
  it("forwards a follow-up Start on a held matter once and lists it once across day, nightly, action log, and matter steps", async (): Promise<void> => {
    try {
      const f = await seedHeldStartFixture();
      const summary = await readConsumerSummary(f);
      const assignment = assignmentOf(f.agentService.db, f.assignmentId);
      if (!assignment) {
        throw new Error("Missing held assignment");
      }
      const packet = await readAgentTurnContext(
        f.agentService,
        assignment,
        false
      );
      expect(packet).toContain(
        JSON.stringify({ ask: f.derivedAsk.id, words: FOLLOW_UP_WORDS })
      );
      expect(packet).toContain(
        JSON.stringify({ ask: f.ordinaryId, words: ORDINARY_WORDS })
      );
      const expectedIds = [f.startAsk.id, f.ordinaryId];
      expect(f.started).toStrictEqual({ id: f.worker });
      expect(isSpokenOrForwardedOwnerAsk(f.derivedAsk)).toBe(true);
      expect(isListed(f.derivedAsk)).toBe(false);
      expect(summary).toStrictEqual({
        actionLogHasDerived: false,
        actionLogHasOrdinary: true,
        actionLogHasStart: true,
        dayIds: expectedIds,
        forwardedCount: 1,
        forwardedWords: FOLLOW_UP_WORDS,
        matterLedgerRefs: expectedIds,
        nightIds: expectedIds,
      });
    } finally {
      setSystemTime();
      await rm(LEDGER, { force: true });
    }
  });

  it("suppresses only derived agent-service told asks with a non-empty start-held ref", (): void => {
    const derived = makeAskEntry({});
    expect(isListed(derived)).toBe(false);
    expect(isSpokenOrForwardedOwnerAsk(derived)).toBe(true);
    const listedCases: readonly LedgerEntry[] = [
      makeAskEntry({
        instruction: {
          at: NOW_ISO,
          quote: ORDINARY_WORDS,
          ref: ORDINARY_TOLD_REF,
        },
      }),
      makeAskEntry({
        after: { agent: "other-agent", to: "assign_000000000001" },
      }),
      makeAskEntry({ after: { agent: AGENT_SERVICE_ID } }),
      makeAskEntry({ after: { agent: AGENT_SERVICE_ID, to: "" } }),
      makeAskEntry({
        instruction: {
          at: NOW_ISO,
          quote: FOLLOW_UP_WORDS,
          ref: START_HELD_REF_PREFIX,
        },
      }),
      makeAskEntry({
        after: {
          agent: AGENT_SERVICE_ID,
          agentChange: { action: "start", matter: MATTER_ID },
          to: "assign_000000000001",
        },
      }),
    ];
    expect(listedCases.map((a) => isListed(a))).toStrictEqual(
      listedCases.map(() => true)
    );
  });
});

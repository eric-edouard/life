import { describe, expect, it, spyOn } from "bun:test";
import type { AssignmentRow } from "../agent-service-reads/agent-service-read";
import {
  currentAssignmentOf,
  openTurn,
} from "../agent-service-reads/agent-service-read";
import { DAY } from "../core/clock";
import { isPending } from "../memory/owner-requests/draft-contest";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
// biome-ignore lint/performance/noNamespaceImport: the tick's model call is stubbed
import * as run from "../memory/runs/run";
import { DECISIONS } from "../memory/store/memory-paths";
import { tick } from "./agent-service-cycle";
import { reconcileAgentService } from "./agent-turns/recover-agent-turns";
import { settleAgentTurn } from "./agent-turns/settle-agent-turn";
import { endAssignment, register } from "./assignments/assignment-writes";
// biome-ignore lint/performance/noNamespaceImport: a step is cut where it is called
import * as decisionAsks from "./owner-requests/owner-request-asks";
import {
  submitAgentRequest,
  withdrawOrphanedRequests,
} from "./owner-requests/owner-request-asks";
import type { AgentService } from "./store/agent-service-writes";
// biome-ignore lint/performance/noNamespaceImport: a step is cut where it is called
import * as agentServiceWrites from "./store/agent-service-writes";
import { openAgentServiceStore } from "./store/agent-service-writes";
// biome-ignore lint/performance/noNamespaceImport: a step is cut where it is called
import * as turnWrites from "./store/turn-writes";
import type { TestAgentService } from "./test-support/test-agent-service";
import {
  ahead,
  flush,
  on,
  ownerRequestFields,
  setup,
  withMatters,
} from "./test-support/test-agent-service";
import { wakeDue } from "./wakes/wake-due";

// The agent service killed at each step of an agent's life (claim, hand its events, record its session, begin, ask a card, end
// its assignment, withdraw its cards, settle), then restarted on the same store as the helper starts (`reconcileAgentService`)
// and driven to the end: no prompt without its own turn, no event lost, the assignment closed once, its card
// withdrawn exactly once, no turn left open. Made-up agent, event and card.

/** What a cut step throws: the process dies there. */
const CRASH = "Test: the agent service crashed at ";

/** Each module a step lives in, its steps by exported name. */
type StepModule = Record<string, unknown>;

/** Each step a crash may cut, by the module that owns it and its exported name. */
const STEPS: [string, StepModule, string][] = [
  ["claim", turnWrites, "claimTurn"],
  ["hand events", turnWrites, "recordTurnInputEvents"],
  ["record session", agentServiceWrites, "recordSession"],
  ["begin", turnWrites, "beginTurn"],
  ["end assignment", agentServiceWrites, "closeOpenAssignment"],
  ["withdraw cards", decisionAsks, "withdrawOpenRequests"],
  ["settle", turnWrites, "closeTurn"],
];

const EVENT = "evt_kill";

/** Agent `id`'s card, as its turn asks it. */
const submitTestRequest = async (
  agentService: AgentService,
  s: AssignmentRow
): Promise<string> => {
  const { id } = await withMatters([], () =>
    submitAgentRequest(agentService, s, {
      ...ownerRequestFields("yes"),
      context: "A made-up card.",
      deadline: ahead(DAY),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Go ahead?",
      title: "a test card",
    })
  );
  return id;
};

/** Agent `id`'s open turn ends, as its runtime reports it. */
const endTurn = async (
  t: TestAgentService,
  agentService: AgentService,
  id: string
): Promise<void> => {
  const turn = openTurn(agentService.db, id);
  for (const s of t.fake.sessions.values()) {
    s.running = false;
  }
  await settleAgentTurn(agentService, turn?.id ?? 0, { ok: true });
};

/** One process's run of agent `id`'s life from where the store stands: a turn, its card (once), its finish, its end. */
/** One life's run in one process: the test's agent service, the store it drives, its agent, its card once asked, and whether a crash cut it. */
interface Life {
  agentService: AgentService;
  card: { id: string };
  id: string;
  isCut: () => boolean;
  t: TestAgentService;
}

const live = async ({
  card,
  agentService,
  id,
  isCut,
  t,
}: Life): Promise<void> => {
  // A crash its caller caught (a dispatch's failure) still ends the process there: each stage checks it first, and that the life still holds its assignment.
  const stages = [
    async (): Promise<void> => {
      await wakeDue(agentService);
      await flush();
    },
    async (): Promise<void> => {
      if (!card.id) {
        const asked = await submitTestRequest(
          agentService,
          on(agentService, id)
        );
        // biome-ignore lint/nursery/useAtomicUpdates: one life runs at a time; nothing else writes its card meanwhile
        card.id = asked;
      }
    },
    (): Promise<void> =>
      endAssignment(agentService, on(agentService, id), "done"),
  ];
  for (const stage of stages) {
    if (
      isCut() ||
      currentAssignmentOf(agentService.db, id)?.closed_at !== null
    ) {
      return;
    }
    // biome-ignore lint/performance/noAwaitInLoops: an agent's life, one stage after the other
    await stage();
  }
  if (!isCut()) {
    await endTurn(t, agentService, id);
  }
};

/** The agent service restarted on the same store: a new connection (no turn this process drives), its runtimes' runs gone. */
const restartOf = async (t: TestAgentService): Promise<AgentService> => {
  for (const s of t.fake.sessions.values()) {
    s.running = false;
  }
  const agentService: AgentService = {
    ...t.agentService,
    db: openAgentServiceStore(t.path),
  };
  await reconcileAgentService(agentService);
  return agentService;
};

/** What must hold once the agent's life ran to its end, whatever step a crash cut. */
interface Outcome {
  cardPending: boolean;
  closed: number | undefined;
  eventConsumed: number | undefined;
  eventLost: number | undefined;
  openTurns: number | undefined;
  orphans: number;
  promptsBeyondTurns: number;
  withdrawnOnce: boolean;
}

const outcomeOf = async (
  t: TestAgentService,
  agentService: AgentService,
  id: string,
  card: string
): Promise<Outcome> => ({
  cardPending: agentQuestionsNow().some((d) => d.id === card && isPending(d)),
  closed: agentService.db
    .query<{ n: number }, [string]>(
      "select count(*) as n from assignment where agent_id = ? and closed_at is not null"
    )
    .get(id)?.n,
  eventConsumed: agentService.db
    .query<{ n: number }, [string]>(
      "select count(*) as n from event where event_id = ? and consumed_at is not null"
    )
    .get(EVENT)?.n,
  eventLost: agentService.db
    .query<{ n: number }, [string]>(
      "select 1 - count(*) + sum(dropped_at is not null) as n from event where event_id = ?"
    )
    .get(EVENT)?.n,
  openTurns: agentService.db
    .query<{ n: number }, []>(
      "select count(*) as n from turn where ended_at is null"
    )
    .get()?.n,
  orphans: (await withdrawOrphanedRequests(agentService.db)).length,
  promptsBeyondTurns:
    t.fake.said.length -
    (agentService.db
      .query<{ n: number }, []>("select count(*) as n from turn")
      .get()?.n ?? 0),
  // Its card withdrawn exactly once when one was asked (a life cut before its card asks none).
  withdrawnOnce:
    (await Bun.file(DECISIONS).text())
      .split("\n")
      .filter(
        (l) => l.includes(`"id":"${card}"`) && l.includes('"kind":"withdrawn"')
      ).length === (card ? 1 : 0),
});

const DONE = {
  cardPending: false,
  closed: 1,
  eventLost: 0,
  openTurns: 0,
  orphans: 0,
  withdrawnOnce: true,
};

/** Agent `id`'s first life, cut at `step` when one is named: whether the crash came. */
const isCutInFirstLife = async (
  life: Omit<Life, "isCut">,
  step: [string, StepModule, string] | undefined
): Promise<boolean> => {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the step's module, one of its exported functions by name
  const target = step?.[1] as Record<string, () => never> | undefined;
  const crash =
    step && target
      ? spyOn(target, step[2]).mockImplementationOnce((): never => {
          throw new Error(`${CRASH}${step[0]}`);
        })
      : undefined;
  const isCut = (): boolean => (crash?.mock.calls.length ?? 0) > 0;
  try {
    await live({ ...life, isCut });
  } catch (error) {
    // The process dies at the crash; whatever else the step's caller did with it, it went no further.
    if (!(error instanceof Error && error.message.startsWith(CRASH))) {
      throw error;
    }
  }
  const wasCut = isCut();
  crash?.mockRestore();
  return wasCut;
};

/** After the first life: restarted when it crashed, one tick, the rest of its life when its assignment is still open, a tick. */
const toItsEnd = async (
  life: Omit<Life, "isCut">,
  isCrashed: boolean
): Promise<AgentService> => {
  const agentService = isCrashed ? await restartOf(life.t) : life.agentService;
  await tick(agentService, true);
  if (currentAssignmentOf(agentService.db, life.id)?.closed_at === null) {
    await live({ ...life, agentService, isCut: (): boolean => false });
    await tick(agentService, true);
  }
  return agentService;
};

/** Agent `id`'s life killed at `step`, restarted, and run to its end. */
const killedAt = async (
  step: [string, StepModule, string] | undefined
): Promise<{ isCrashed: boolean; outcome: Outcome }> => {
  const t = setup();
  // No model: the tick's model steps fail at once.
  const model = spyOn(run, "begin").mockRejectedValue(new Error("no model"));
  const id = register(t.agentService, { brief: "Test brief", runtime: "fake" });
  t.queue(id, EVENT);
  const life = { card: { id: "" }, agentService: t.agentService, id, t };
  const isCrashed = await isCutInFirstLife(life, step);
  const agentService = await toItsEnd(life, isCrashed);
  model.mockRestore();
  return {
    isCrashed,
    outcome: await outcomeOf(t, agentService, id, life.card.id),
  };
};

/** An uncut life watched at each of `named`'s steps: its outcome, and the steps it never reached. */
const unreachedOf = async (
  named: [string, StepModule, string][]
): Promise<{ outcome: Outcome; unreached: string[] }> => {
  const spies = named.map(([, target, name]) => spyOn(target, name));
  const { outcome } = await killedAt(undefined);
  const unreached = named
    .filter((_, i) => spies[i]?.mock.calls.length === 0)
    .map(([step]) => step);
  for (const spy of spies) {
    spy.mockRestore();
  }
  return { outcome, unreached };
};

describe("desk-kill-at-each-step", () => {
  it("desk-kill-at-each-step: an uncut life reaches every step the kills name (a step it never reaches is reported)", async () => {
    // Rejecting fixture: a rollback, which an uncut life never runs, listed as a step.
    const { outcome, unreached } = await unreachedOf([
      ...STEPS,
      ["rollback (fixture)", turnWrites, "rollbackUnbegunTurn"],
    ]);
    expect(outcome).toMatchObject({ ...DONE, eventConsumed: 1 });
    expect(unreached).toStrictEqual(["rollback (fixture)"]);
  });

  for (const step of STEPS) {
    it(`desk-kill-at-each-step: killed at "${step[0]}", restarted, its life ends once with nothing lost`, async () => {
      const { isCrashed, outcome } = await killedAt(step);
      expect(isCrashed).toBe(true);
      expect(outcome).toMatchObject(DONE);
      expect(outcome.promptsBeyondTurns).toBeLessThanOrEqual(0);
    });
  }
});

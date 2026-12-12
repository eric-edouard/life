import { describe, expect, it } from "bun:test";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  currentAssignmentOf,
  lastTurns,
  selectQueuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { isPending } from "../../memory/owner-requests/draft-contest";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { register } from "../assignments/assignment-writes";
import {
  askDecision,
  withdrawOrphanedDecisions,
} from "../owner-requests/owner-request-asks";
import { SessionLive } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";
import { closeOpenAssignment, queue } from "../store/agent-service-writes";
import {
  ahead,
  decisionFields,
  setup,
  withMatters,
} from "../test-support/test-desk";
import {
  endTurnsCutByRestart,
  fenceOpenTurn,
  reconcileDesk,
} from "./recover-agent-turns";
import type { Launched, WakeTurn } from "./run-agent-turn";
import { claimAgentTurn, runAgentTurn } from "./run-agent-turn";
import { markTurnBegun } from "./settle-agent-turn";

// The turn spine across its zones: one claim core by mode (`TurnContext`), the events a turn is handed written in its
// claim, the helper's one reconciliation at its start (`reconcileDesk`), and where a runtime may be prompted. Made-up
// agents, cards and matters.

/** A clock wake handed no events, always claimable. */
const A_WAKE: WakeTurn = {
  canClaim: () => true,
  mode: "wake",
  selectedEvents: [],
};

/** Where a runtime may be prompted (`start`, `send`, `talk`, `compact`, `steer`): inside a claimed turn's dispatch, or one of its two in-turn calls (the reminder, a steer). By file, then the top-level function holding the call. */
const PROMPTED_IN = new Set([
  "agent-turns/settle-agent-turn.ts tryRemind",
  "main-session/main-session.ts answerNow",
  "main-session/main-session.ts compactMainSession",
  "main-session/main-session.ts steerOf",
  "wakes/steer-running-turns.ts steerTurn",
  "wakes/wake-due.ts dispatchWake",
]);

const TOP_LEVEL = /^(?:export )?(?:async )?(?:function|const) (?<name>\w+)/u;
const RUNTIME_PROMPT = /\bruntime\??\.(?:start|send|talk|compact|steer)\(/u;
const COMPACT_PROMPT = /\bcompact\(sessionAgentFor/u;
const UNDER_RUNTIMES = /^(?:runtimes|test-support)\//u;

/** Each prompt call in `text` (a file under `desk/`), by the top-level function it sits in. */
const promptCallsOf = (file: string, text: string): string[] => {
  let holder = "";
  return text.split("\n").flatMap((line) => {
    holder = TOP_LEVEL.exec(line)?.groups?.name ?? holder;
    const isCall = RUNTIME_PROMPT.test(line) || COMPACT_PROMPT.test(line);
    return isCall ? [`${file} ${holder}`] : [];
  });
};

/** A made-up agent on the test desk, with its one assignment. */
const anAgent = (
  desk: AgentService,
  brief: string
): { a: AgentRow; id: string; s: AssignmentRow } => {
  const id = register(desk, { brief, runtime: "fake" });
  const a = agentOf(desk.db, id);
  const s = currentAssignmentOf(desk.db, id);
  if (!(a && s)) {
    throw new Error("Test: missing agent");
  }
  return { a, id, s };
};

/** A wake turn of `a` whose dispatch launches `launched` only once `gate` opens. */
const gatedTurn = (
  desk: AgentService,
  { a, s }: { a: AgentRow; s: AssignmentRow },
  gate: Promise<void>,
  launched: Launched
): ReturnType<typeof runAgentTurn> =>
  runAgentTurn(desk, {
    agent: a,
    assignmentId: s.id,
    cause: "deadline",
    context: A_WAKE,
    dispatch: async () => {
      await gate;
      return launched;
    },
  });

/** A run that begins and never ends. */
const aHangingRun = (): Launched["run"] => ({
  begun: Promise.resolve(),
  ended: new Promise(() => undefined),
});

/** A made-up card of assignment `s`, asked and pending; its id. */
const aPendingCard = async (
  desk: AgentService,
  s: AssignmentRow
): Promise<string> => {
  const { id } = await withMatters([], () =>
    askDecision(desk, s, {
      ...decisionFields("yes"),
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

/** How many event rows were handed to any turn (`turn_input`). */
const handedCountOf = (desk: AgentService): number =>
  desk.db
    .query<{ n: number }, []>(
      "select count(*) as n from turn_input where source = 'event'"
    )
    .get()?.n ?? 0;

/** A made-up open matter with a watch no assignment carries, written by `by`; its id. */
const aWatchedMatter = (
  by: "code" | "model" = "code"
): "matter_00000000d0e1" | "matter_00000000d0e2" => {
  const matter = by === "code" ? "matter_00000000d0e1" : "matter_00000000d0e2";
  const at = new Date().toISOString();
  appendMatterEvent({
    at,
    by: "owner",
    goal: "A made-up goal",
    kind: "opened",
    matterId: matter,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|made-up-1" },
    projects: [],
  });
  appendMatterEvent(
    {
      at,
      by,
      kind: "watch",
      matterId: matter,
      watch: {
        ends: false,
        expects: "A made-up reply",
        triggers: [{ chat: "chat-made-up", from_me: false }],
      },
    },
    // The observer's run read its evidence; a watch cites none.
    { evidence: new Map() }
  );
  return matter;
};

describe("turn modes", () => {
  it("a turn's mode carries only its own parameters", () => {
    // @ts-expect-error a wake has no thread entry: only an ask links one
    const wake: WakeTurn = { ...A_WAKE, entry: 1 };
    expect(wake.mode).toBe("wake");
  });
});

describe("rollback", () => {
  it("runAgentTurn rolls back unstarted claim on SessionLive and settles uncertain dispatch as failed", async () => {
    const { desk } = setup();
    const { a, s } = anAgent(desk, "Test");
    const refused = await runAgentTurn(desk, {
      agent: a,
      assignmentId: s.id,
      cause: "deadline",
      context: A_WAKE,
      dispatch: () => Promise.reject(new SessionLive("busy")),
    });
    expect(refused).toMatchObject({ kind: "refused", reason: "session_live" });
    expect(lastTurns(desk.db, s.id)).toHaveLength(0);
    const failed = await runAgentTurn(desk, {
      agent: a,
      assignmentId: s.id,
      cause: "deadline",
      context: A_WAKE,
      dispatch: () => Promise.reject(new Error("transport dropped")),
    });
    expect(failed).toMatchObject({ kind: "settled" });
    expect(lastTurns(desk.db, s.id)[0]?.outcome).toBe("failed");
  });
});

describe("fenced dispatch", () => {
  it("a run fenced during its dispatch is cancelled by its own cancel, and no session is recorded", async () => {
    const { desk, fake } = setup();
    const agent = anAgent(desk, "Test");
    const gate = Promise.withResolvers<void>();
    let isCancelled = false;
    const running = gatedTurn(desk, agent, gate.promise, {
      cancel: () => {
        isCancelled = true;
      },
      isFresh: true,
      run: aHangingRun(),
      session: { link: "fake://ses_late", ref: "ses_late" },
    });
    await fenceOpenTurn(desk, agent.id, () => true, "fenced before launch");
    gate.resolve();
    await running;
    expect(isCancelled).toBe(true);
    expect(agentOf(desk.db, agent.id)?.session).toBeNull();
    expect(fake.stopped).toStrictEqual([]);
  });
});

describe("fenced dispatch without cancel", () => {
  it("a run fenced during its dispatch with no cancel of its own is stopped by its runtime (as `wake-due.ts`)", async () => {
    const { desk, fake } = setup();
    const agent = anAgent(desk, "Test 2");
    const gate = Promise.withResolvers<void>();
    const running = gatedTurn(desk, agent, gate.promise, {
      isFresh: true,
      run: aHangingRun(),
      session: { link: "fake://ses_stop_me", ref: "ses_stop_me" },
    });
    await fenceOpenTurn(desk, agent.id, () => true, "fenced before launch");
    gate.resolve();
    await running;
    expect(fake.stopped).toContain("ses_stop_me");
    expect(agentOf(desk.db, agent.id)?.session).toBeNull();
  });
});

/** A test desk with one agent and one queued event, and a claim of its turn on that event. */
const aClaimable = (): {
  claim: () => ReturnType<typeof claimAgentTurn>;
  desk: AgentService;
  s: AssignmentRow;
} => {
  const { desk } = setup();
  const { a, s } = anAgent(desk, "Test");
  queue(desk.db, "message.received", [
    { assignment: s.id, eventId: "evt_test_1", payload: {} },
  ]);
  const claim = (): ReturnType<typeof claimAgentTurn> =>
    claimAgentTurn(desk.db, {
      agent: a,
      assignmentId: s.id,
      cause: "event",
      selectedEvents: selectQueuedEvents(desk.db, s.id),
    });
  return { claim, desk, s };
};

/** A test desk whose one assignment ended in a crash before what follows it ran: its pending card and a watched matter. */
const aCrashedEnd = async (): Promise<{
  card: string;
  desk: AgentService;
  matter: string;
}> => {
  const { desk } = setup();
  const { s } = anAgent(desk, "Test");
  const card = await aPendingCard(desk, s);
  const matter = aWatchedMatter();
  desk.db.transaction(() =>
    closeOpenAssignment(desk.db, s.id, { outcome: "done" })
  )();
  return { card, desk, matter };
};

const isPendingCard = (card: string): boolean =>
  agentQuestionsNow().some((d) => d.id === card && isPending(d));

describe("claim hands events (desk-claim-hands-events)", () => {
  it("a claim hands its turn the events in the same transaction, before any runtime runs", () => {
    const { claim, desk } = aClaimable();
    claim();
    expect(handedCountOf(desk)).toBe(1);
  });

  it("a turn a restart cut before it began counts none as handed; one that began keeps them", () => {
    const { claim, desk, s } = aClaimable();
    const cut = claim();
    endTurnsCutByRestart(desk);
    expect(lastTurns(desk.db, s.id)[0]?.id).toBe(cut ?? -1);
    expect(handedCountOf(desk)).toBe(0);
    expect(markTurnBegun(desk.db, claim() ?? -1)).toBe(true);
    expect(handedCountOf(desk)).toBe(1);
  });
});

describe("reconciliation (desk-reconcile-once)", () => {
  it("what a crash left after an assignment ended is done at the helper's start: its card withdrawn; no watch swept, the observer's on an unworked matter kept", async () => {
    const { card, desk } = await aCrashedEnd();
    const unworked = aWatchedMatter("model");
    expect(isPendingCard(card)).toBe(true);
    await reconcileDesk(desk);
    expect(isPendingCard(card)).toBe(false);
    expect(readMatterById(unworked)?.watch).toBeTruthy();
  });

  it("a second reconciliation writes nothing", async () => {
    const { desk } = await aCrashedEnd();
    await reconcileDesk(desk);
    const log = await Bun.file(MATTER_LOG).text();
    await reconcileDesk(desk);
    expect(await withdrawOrphanedDecisions(desk.db)).toStrictEqual([]);
    expect(await Bun.file(MATTER_LOG).text()).toBe(log);
  });
});

describe("runtime prompts", () => {
  it("desk-runtime-prompted-in-turns: a runtime is prompted only inside a claimed turn's dispatch or its two in-turn calls", async () => {
    const files = await Array.fromAsync(
      new Bun.Glob("**/*.ts").scan(`${import.meta.dir}/..`)
    );
    const code = files.filter(
      (f) => !(f.endsWith(".test.ts") || UNDER_RUNTIMES.test(f))
    );
    const texts = await Promise.all(
      code.map((f) => Bun.file(`${import.meta.dir}/../${f}`).text())
    );
    const found = new Set(
      code.flatMap((f, i) => promptCallsOf(f, texts[i] ?? ""))
    );
    expect([...found].filter((c) => !PROMPTED_IN.has(c))).toStrictEqual([]);
    // The rejecting fixture: a tick step prompting a runtime outside a turn is reported.
    expect(
      promptCallsOf(
        "agent-service-cycle.ts",
        "async function nudge(desk) {\n  await runtime.send(agent, ref, 'hi');\n}"
      )
    ).toStrictEqual(["agent-service-cycle.ts nudge"]);
  });
});

import { describe, expect, it, onTestFinished } from "bun:test";
import { rm } from "node:fs/promises";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import {
  assignmentSpendOf,
  matterDirectTurnsOf,
} from "../../agent-service-reads/agent-service-turn-reads";
import {
  MAIN_ASK,
  SPENDING_STOP,
} from "../../agent-service-reads/turn-event-reads";
import { clock, HOUR } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { repointAssignmentToMatter } from "../store/agent-session-writes";
import { claimTurn, endSpendOnlyTurn } from "../store/turn-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  ANA,
  advance,
  ahead,
  matterView,
  on,
  seeding,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { submitAgentRequest } from "./owner-request-asks";
import type { GatedTurn } from "./spending-stop";
import { spendingGateOf, spendingStopInTurn } from "./spending-stop";

// The spending stop before a turn starts (`spendingGateOf`): one table over every kind of turn, and the stop's turn
// repeated until its card is asked, then none until he answers it.

/** Every kind of turn the gate is asked about: his words', his answer, and the turns of the work. */
const KINDS: GatedTurn[] = [
  { cause: MAIN_ASK, isHisAnswer: false },
  { cause: MAIN_QUESTION, isHisAnswer: false },
  { cause: "answer", isHisAnswer: true },
  { cause: "answer", isHisAnswer: false },
  { cause: "first", isHisAnswer: false },
  { cause: "event", isHisAnswer: false },
  { cause: "deadline", isHisAnswer: false },
  { cause: "retry", isHisAnswer: false },
];

/** Agent `agent`'s work past its stop of 2.00 (2% of 100): an ended turn that cost 2.50. */
const passItsStop = (agentService: AgentService, agent: string): void => {
  setSettings({ budget: { monthlyUsd: 100 } });
  onTestFinished(() => setSettings({ budget: null }));
  const at = clock().toISOString();
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, 'first', ?, ?, ?, 'failed', 2.5)",
    [agent, on(agentService, agent).id, at, at, at]
  );
};

/** Agent `agent`'s spending card at its stop, asked and shown. */
const askStopCard = async (
  agentService: AgentService,
  agent: string,
  subject?: string
): Promise<string> => {
  const card = await submitAgentRequest(agentService, on(agentService, agent), {
    ask: "Keep working on the made-up search?",
    context: "Spent 2.50 of 2.00; next stop 4.00.",
    deadline: ahead(HOUR),
    options: [
      { id: "keep_going", label: "Keep going" },
      { id: "stop_here", label: "Stop here" },
    ],
    question: "Keep working on the made-up search?",
    push: "none",
    recommended: "keep_going",
    subject,
    title: "Made-up spending stop",
  });
  recordDelivered(card.id, { rules: ["test"], verdict: "deliver" });
  return card.id;
};

/** The gate's answer for each of `KINDS` on agent `agent`'s work: a stop reads `stop`, a turn that runs as it is `runs`. */
const gatesOf = (agentService: AgentService, agent: string): string[] =>
  KINDS.map((k) => {
    const g = spendingGateOf(agentService.db, on(agentService, agent), k);
    if (typeof g === "string") {
      return g;
    }
    return g ? "stop" : "runs";
  });

/** The gate's answers for his words, which it never holds. */
const HIS = ["exempt", "exempt", "exempt"];

/** The tick an hour on: its due wakes start. */
const tickAnHourOn = async (agentService: AgentService): Promise<void> => {
  advance(HOUR);
  await wakeDue(agentService);
};

/** Agent `agent`'s turn ends on a wait whose deadline then passes: its next wake is due. */
const endOnWait = async (t: TestAgentService, agent: string): Promise<void> => {
  await setAssignmentWakeConditions(t.agentService, on(t.agentService, agent), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(HOUR),
  });
  await t.end(agent);
  advance(HOUR);
};

/** The cause of the turn agent `agent` runs once the tick an hour on started its due wakes; none when it runs none. */
const causeAfterTick = async (
  t: TestAgentService,
  agent: string
): Promise<string | undefined> => {
  await tickAnHourOn(t.agentService);
  return openTurn(t.agentService.db, agent)?.cause;
};

/** A stop's turn ended with no card, then one that asked its card: the cause of each turn the next tick starts after them. */
const turnsAfterStops = async (): Promise<(string | undefined)[]> => {
  const t = setup();
  const agent = register(t.agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  passItsStop(t.agentService, agent);
  const first = await causeAfterTick(t, agent);
  await endOnWait(t, agent);
  const second = await causeAfterTick(t, agent);
  await askStopCard(t.agentService, agent);
  await endOnWait(t, agent);
  return [first, second, await causeAfterTick(t, agent)];
};

describe("the spending gate before a turn", () => {
  it("desk-spend-gate-every-turn-kind: his words are exempt; any other turn runs, stops at the stop, waits on its card", async () => {
    const { agentService } = setup();
    const agent = register(agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    // No monthly amount: no stop.
    expect(gatesOf(agentService, agent)).toStrictEqual([
      ...HIS,
      "runs",
      "runs",
      "runs",
      "runs",
      "runs",
    ]);
    passItsStop(agentService, agent);
    expect(gatesOf(agentService, agent)).toStrictEqual([
      ...HIS,
      "stop",
      "stop",
      "stop",
      "stop",
      "stop",
    ]);
    // Its stop's turn asks the card: every turn but his words' waits on his answer.
    await tickAnHourOn(agentService);
    await askStopCard(agentService, agent);
    expect(gatesOf(agentService, agent)).toStrictEqual([
      ...HIS,
      "waits",
      "waits",
      "waits",
      "waits",
      "waits",
    ]);
  });
});

describe("the spending stop's turn", () => {
  it("desk-spending-stop-repeats-until-card: a stop's turn that ends with no card is followed by another, one that asked it by none until he answers", async () => {
    // It ends with no card: its next wake is again at the stop, never a normal turn. Once its card is asked, the next
    // wake waits: no turn, nothing more spent.
    expect(await turnsAfterStops()).toStrictEqual([
      SPENDING_STOP,
      SPENDING_STOP,
      undefined,
    ]);
  });
});

const a = "matter_000000000001";
const b = "matter_000000000002";
const usage = {
  billedUsd: 2.5,
  contextFirst: 1,
  contextLast: 1,
  tokensIn: 1,
  tokensOut: 1,
  tokensCached: 0,
};
const budget = (matter: string, text: string): void => {
  appendOwnerInstruction({
    effect: "budget",
    scope: `matter:${matter}`,
    text,
    said: "made-up budget",
  });
};
const setupWork = (): TestAgentService & { agent: string; id: string } => {
  const t = setup();
  const agent = register(t.agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const { id } = on(t.agentService, agent);
  return { ...t, agent, id };
};
type Work = ReturnType<typeof setupWork>;
const spendOnCompaction = (
  { agentService, agent, id }: Work,
  billedUsd: number
): void => {
  repointAssignmentToMatter(agentService.db, id, b);
  // A stored spend-only turn (`compaction`, recorded until 17 Dec 2026): spending still counts it.
  const at = clock().toISOString();
  const stored = claimTurn(agentService.db, {
    agentId: agent,
    assignmentId: id,
    cause: "compaction",
    model: "pi:flash",
    move: null,
    session: "session",
    startedAt: at,
  });
  endSpendOnlyTurn(agentService.db, stored, at, { ...usage, billedUsd });
};
const claimOnA = ({ agentService, agent, id }: Work): number => {
  const { db } = agentService;
  repointAssignmentToMatter(db, id, a);
  const first = claimTurn(db, {
    agentId: agent,
    assignmentId: id,
    model: "pi:flash",
    session: "session",
    cause: "event",
    startedAt: clock().toISOString(),
    move: null,
  });
  repointAssignmentToMatter(db, id, b);
  return first;
};
const views = [
  matterView(a, ["obs_000000000001"]),
  matterView(b, ["obs_000000000002"]),
];
const stoppedWork = (): Work & { first: number } => {
  const t = setupWork();
  onTestFinished(() => rm(INSTRUCTIONS, { force: true }));
  budget(a, "$2");
  budget(b, "$3");
  spendOnCompaction(t, 1);
  const first = claimOnA(t);
  spendingStopInTurn(t.agentService, t.agent, usage.billedUsd);
  return { ...t, first };
};
const askedWork = async (): Promise<Work & { card: string }> => {
  const t = stoppedWork();
  const card = await withMatters(views, () =>
    askStopCard(t.agentService, t.agent)
  );
  endSpendOnlyTurn(t.agentService.db, t.first, clock().toISOString(), usage);
  return { ...t, card };
};
const gate = ({
  agentService,
  agent,
}: Work): ReturnType<typeof spendingGateOf> =>
  spendingGateOf(agentService.db, on(agentService, agent), {
    cause: "event",
    isHisAnswer: false,
  });
describe("agent-service-turn-matter", () => {
  it("rejects a spending card for a different matter after a mid-turn switch", async () => {
    const { agentService, agent } = stoppedWork();
    await withMatters(views, async () => {
      await expect(askStopCard(agentService, agent, b)).rejects.toThrow(
        "stopped turn"
      );
    });
  });
  it("the visible card and wait stay on the original matter", async () => {
    const t = await askedWork();
    expect(agentQuestionsNow().find((d) => d.id === t.card)?.matter).toBe(a);
    expect(assignmentSpendOf(t.agentService.db, t.id).usd).toBe(1);
    expect(gate(t)).toBeNull();
    repointAssignmentToMatter(t.agentService.db, t.id, a);
    expect(gate(t)).toBe("waits");
  });
  it("approval cannot raise the new matter's cap or override a later budget", async () => {
    const t = await askedWork();
    spendOnCompaction(t, 2);
    await answerSubmittedRequest(t.card, ["keep_going"]);
    expect(gate(t)).toMatchObject({
      line: expect.stringContaining("3.00") as unknown,
    });
    repointAssignmentToMatter(t.agentService.db, t.id, a);
    expect(gate(t)).toBeNull();
    advance(HOUR);
    budget(a, "$1");
    expect(gate(t)).toMatchObject({
      line: expect.stringContaining("1.00") as unknown,
    });
  });
  it("an answer to an older card cannot override a budget set while it was open", async () => {
    const t = await askedWork();
    repointAssignmentToMatter(t.agentService.db, t.id, a);
    advance(HOUR / 2);
    budget(a, "$1");
    await answerSubmittedRequest(t.card, ["keep_going"]);
    expect(gate(t)).toMatchObject({
      line: expect.stringContaining("1.00") as unknown,
    });
  });
});
describe("agent-service-turn-matter persistence", () => {
  it("keeps spend-only turns on their original matter after restart and switching back", () => {
    const t = setupWork();
    spendOnCompaction(t, 2);
    repointAssignmentToMatter(t.agentService.db, t.id, a);
    t.agentService.db.close();
    const db = openAgentServiceStore(t.path);
    expect(assignmentSpendOf(db, t.id).usd).toBe(0);
    expect(
      matterDirectTurnsOf(db, b).map((turn) => turn.cost_usd)
    ).toStrictEqual([2]);
    repointAssignmentToMatter(db, t.id, b);
    expect(assignmentSpendOf(db, t.id).usd).toBe(2);
    db.close();
  });
});

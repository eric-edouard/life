import { describe, expect, it } from "bun:test";
import {
  COMPACTION,
  MAIN_ASK,
  openTurn,
  SPENDING_STOP,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { register, setWait } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import type { TestDesk } from "../test-support/test-desk";
import {
  ANA,
  advance,
  ahead,
  on,
  seeding,
  setup,
} from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { askDecision } from "./owner-request-asks";
import type { GatedTurn } from "./spending-stop";
import { spendingGateOf } from "./spending-stop";

// The spending stop before a turn starts (`spendingGateOf`): one table over every kind of turn, and the stop's turn
// repeated until its card is asked, then none until he answers it.

/** Every kind of turn the gate is asked about: his words', compaction, his answer, and the turns of the work. */
const KINDS: GatedTurn[] = [
  { cause: MAIN_ASK, isHisAnswer: false },
  { cause: MAIN_QUESTION, isHisAnswer: false },
  { cause: COMPACTION, isHisAnswer: false },
  { cause: "answer", isHisAnswer: true },
  { cause: "answer", isHisAnswer: false },
  { cause: "first", isHisAnswer: false },
  { cause: "event", isHisAnswer: false },
  { cause: "deadline", isHisAnswer: false },
  { cause: "retry", isHisAnswer: false },
];

/** Agent `agent`'s work past its stop of 2.00 (2% of 100): an ended turn that cost 2.50. */
const passItsStop = (desk: AgentService, agent: string): void => {
  setSettings({ budget: { monthlyUsd: 100 } });
  const at = clock().toISOString();
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, 'first', ?, ?, ?, 'failed', 2.5)",
    [agent, on(desk, agent).id, at, at, at]
  );
};

/** Agent `agent`'s spending card at its stop, asked and shown. */
const askStopCard = async (
  desk: AgentService,
  agent: string
): Promise<void> => {
  const card = await askDecision(desk, on(desk, agent), {
    ask: "Keep working on the made-up search?",
    context: "Spent 2.50 of 2.00; next stop 4.00.",
    deadline: ahead(HOUR),
    options: [
      { id: "keep_going", label: "Keep going" },
      { id: "stop_here", label: "Stop here" },
    ],
    question: "Keep working on the made-up search?",
    recommended: "keep_going",
    title: "Made-up spending stop",
  });
  recordDelivered(card.id, { rules: ["test"], verdict: "deliver" });
};

/** The gate's answer for each of `KINDS` on agent `agent`'s work: a stop reads `stop`, a turn that runs as it is `runs`. */
const gatesOf = (desk: AgentService, agent: string): string[] =>
  KINDS.map((k) => {
    const g = spendingGateOf(desk.db, on(desk, agent), k);
    if (typeof g === "string") {
      return g;
    }
    return g ? "stop" : "runs";
  });

/** The gate's answers for his words, which it never holds. */
const HIS = ["exempt", "exempt", "exempt", "exempt"];

/** The tick an hour on: its due wakes start. */
const tickAnHourOn = async (desk: AgentService): Promise<void> => {
  advance(HOUR);
  await wakeDue(desk);
};

/** Agent `agent`'s turn ends on a wait whose deadline then passes: its next wake is due. */
const endOnWait = async (t: TestDesk, agent: string): Promise<void> => {
  await setWait(t.desk, on(t.desk, agent), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(HOUR),
  });
  await t.end(agent);
  advance(HOUR);
};

/** The cause of the turn agent `agent` runs once the tick an hour on started its due wakes; none when it runs none. */
const causeAfterTick = async (
  t: TestDesk,
  agent: string
): Promise<string | undefined> => {
  await tickAnHourOn(t.desk);
  return openTurn(t.desk.db, agent)?.cause;
};

/** A stop's turn ended with no card, then one that asked its card: the cause of each turn the next tick starts after them. */
const turnsAfterStops = async (): Promise<(string | undefined)[]> => {
  const t = setup();
  const agent = register(t.desk, { brief: "Test brief", runtime: "fake" });
  passItsStop(t.desk, agent);
  const first = await causeAfterTick(t, agent);
  await endOnWait(t, agent);
  const second = await causeAfterTick(t, agent);
  await askStopCard(t.desk, agent);
  await endOnWait(t, agent);
  return [first, second, await causeAfterTick(t, agent)];
};

describe("the spending gate before a turn", () => {
  it("desk-spend-gate-every-turn-kind: his words and compaction are exempt; any other turn runs, stops at the stop, waits on its card", async () => {
    const { desk } = setup();
    const agent = register(desk, { brief: "Test brief", runtime: "fake" });
    // No monthly amount: no stop.
    expect(gatesOf(desk, agent)).toStrictEqual([
      ...HIS,
      "runs",
      "runs",
      "runs",
      "runs",
      "runs",
    ]);
    passItsStop(desk, agent);
    expect(gatesOf(desk, agent)).toStrictEqual([
      ...HIS,
      "stop",
      "stop",
      "stop",
      "stop",
      "stop",
    ]);
    // Its stop's turn asks the card: every turn but his words' and compaction's waits on his answer.
    await tickAnHourOn(desk);
    await askStopCard(desk, agent);
    expect(gatesOf(desk, agent)).toStrictEqual([
      ...HIS,
      "waits",
      "waits",
      "waits",
      "waits",
      "waits",
    ]);
    setSettings({ budget: null });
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
    setSettings({ budget: null });
  });
});

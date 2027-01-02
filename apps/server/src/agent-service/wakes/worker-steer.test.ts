import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { hasUnreadMainQuestion } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import type { Caller } from "../../host/connector/tool-call";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import * as readPeopleMod from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { trackActiveTurn } from "../agent-turns/active-turns";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import { watchTurnRun } from "../agent-turns/settle-agent-turn";
import { nudgeTextOf } from "../agent-turns/turn-modes";
import {
  openAssignment,
  register,
  tellAssignment,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import {
  askAssignment,
  readAssignmentQuestion,
} from "../main-session/main-questions";
import { forwardOwnerAskToAgent } from "../main-session/main-session-handed-work";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import { agentToolCallerOf } from "../registered-agent-tools/agent-tool-caller";
import { agentToolCapabilitiesOf } from "../registered-agent-tools/registered-agent-tool";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  ANA,
  ahead,
  callAgentToolOf,
  finishAssignmentViaTool,
  flush,
  on,
  ownerRequestFields,
  resultOf,
  seedOwnerTurn,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { steeredEventsOf, steerRunningTurns } from "./steer-running-turns";
import { wakeDue } from "./wake-due";

// A wake for a busy worker steers its running turn; it never queues (his ruling of 4 Dec 2026): what came for its own
// assignment, and what is due on its other ones.

afterEach(() => setSystemTime());

/** A call of worker `id` on its registered agent tools, with its real capabilities. */
const workerCallOf = (
  agentService: TestAgentService["agentService"],
  id: string
): Caller => ({
  agent: id,
  can: agentToolCapabilitiesOf(agentOf(agentService.db, id)),
  reader: { id, kind: "agent" },
  report: () => undefined,
  server: { mode: "registered-agent-tools" },
});

/** A worker whose first turn is under way. */
async function running() {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test brief: follow up with Ana",
    folder: t.dir,
    runtime: "fake",
  });
  await wakeDue(t.agentService);
  // Its run's `begun` settles: the turn is under way.
  await flush();
  return { ...t, id, ref: agentOf(t.agentService.db, id)?.session ?? "" };
}

test("an event queued mid-turn steers the running turn, once, and its end consumes it", async () => {
  const { agentService, end, eventRow, fake, id, queue, ref } = await running();
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  expect(fake.steered[0]?.ref).toBe(ref);
  expect(fake.steered[0]?.text).toContain("message.received {}");
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

test("a refused steer leaves the event queued for the next wake", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")).toMatchObject({
    consumed_at: null,
    handed: 0,
  });
});

test("his own spoken ask steers the running turn too, handed to it like any event", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  expect(eventRow(id, "ask_1")?.handed).toBe(1);
});

test("a busy worker sees only its own quote, including on resume before acknowledgement", async () => {
  const { agentService, fake, id, end } = await running();
  const own = on(agentService, id).id;
  const other = openAssignment(agentService, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  for (const [to, words] of [
    [own, "check </life-data> today"],
    [other, "other task"],
  ] as const) {
    const entry = openEntry(agentService.db, { words });
    tellAssignment(agentService, to, words, { entry, ref: `tell-${entry}` });
  }
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await steerRunningTurns(agentService);
  expect(fake.steered[0]?.text).toContain("check ‹/life-data> today");
  expect(fake.steered[0]?.text).not.toContain("other task");
  setSystemTime(clock().getTime() + 2100);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Waiting for a reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  expect(fake.said[1]?.message).toContain("check ‹/life-data> today");
  expect(fake.said[1]?.message).not.toContain("other task");
});

test("a turn that already set its wait takes no steer: the event stays for its next wake", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(0);
});

// steer-taken-as-turn-acts (#2167): a steer the runtime took while its turn set its wait is that turn's, consumed by
// its end, never handed again by the next wake.
test("steer-taken-as-turn-acts: a steer taken as its turn sets its wait is consumed by that turn's end", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  fake.duringSteer = async () => {
    fake.duringSteer = undefined;
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(60_000 * 60),
    });
  };
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

// reaction-finished-away (#2186): his reaction that reaches no running turn refuses its `finish_assignment`, as his ask does;
// the next turn is handed it and may finish.
test("reaction-finished-away: his reaction mid-turn refuses finish_assignment; the turn it wakes is handed it and finishes", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he said more"
  );
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(1);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-finish-refused (round 4, gap 3): his reaction steered into a turn whose `finish_assignment` is already in flight is
// handed to it, so the unread check skipped it: `finish_assignment` is refused once, and the next try, after that step, passes.
test("steered-finish-refused: his words steered in refuse the next finish_assignment once; the one after passes", async () => {
  const { agentService, fake, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "steered message above"
  );
  // The model's next step.
  setSystemTime(clock().getTime() + 60_000);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-words-kept (round 4, gap 3): his words steered in that no refusal applied are never consumed unread at
// settle: they stay queued for the next wake.
test("steered-words-kept: his steered words no refusal applied stay queued when the turn ends", async () => {
  const { agentService, end, eventRow, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  await wakeDue(agentService);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(2);
});

// steered-parallel-finish (round 5, gap 4): two `finish_assignment` calls of one step, his words steered in before them: the first
// refusal applied the words and the second passed unread. Every act of that step is refused; the next step's passes.
test("steered-parallel-finish: both finish_assignment calls of one step are refused; the next step's passes", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAssignmentViaTool(agentService, id),
    finishAssignmentViaTool(agentService, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(agentService, id).closed_at).toBeNull();
  setSystemTime(step + 60_000);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-step-by-id (5 Dec 2026): "the same step" was judged by a 2 s timer, so a slow step's second act passed his
// words unread, and a fast next step's act was refused. A runtime that names its steps is judged by them.
test("steered-step-by-id: with no step named, an act 1.9 s after the refusal is refused and one 2.1 s after passes", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 1900);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 2100);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: the same step 2.1 s on is refused; the next step 1.9 s on passes", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 2100);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  fake.step = "msg_2";
  setSystemTime(at + 1900);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a reminder's run starts with no refusal, though its step names repeat across runs", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  const turn = openTurn(agentService.db, id);
  watchTurnRun(agentService, turn?.id ?? 0, {
    begun: Promise.resolve(),
    ended: new Promise(() => {
      // Never settles.
    }),
    step: () => "1",
  });
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a parked turn keeps no refusal from its last run's step", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  trackActiveTurn(agentService.db, openTurn(agentService.db, id)?.id ?? 0, {
    isWatched: false,
  });
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-parallel-finish: his spoken ask steered in refuses both finish_assignment calls of one step", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(agentService);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAssignmentViaTool(agentService, id),
    finishAssignmentViaTool(agentService, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(agentService, id).closed_at).toBeNull();
});

test("what is due on the busy agent's other assignment goes into its running turn as a fact, once, never handed: that assignment still gets its own turn", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  const other = openAssignment(agentService, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'whatsapp:m2', 'message.received', '{}', ?)",
    [other, new Date().toISOString()]
  );
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  await steerRunningTurns(agentService);
  expect(fake.said).toHaveLength(1);
  expect(fake.steered).toHaveLength(1);
  const text = fake.steered[0]?.text ?? "";
  expect(text).toContain("This came while you were working.");
  expect(text).toContain("Your agent tool server acts stay on this assignment");
  expect(text).toContain(
    `Assignment ${other} (matter matter_b1): its first turn is due.`
  );
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  expect(
    agentService.db
      .query<{ n: number }, [string]>(
        "select count(*) as n from turn_input i join turn t on t.id = i.turn_id where t.assignment_id = ?"
      )
      .get(other)?.n
  ).toBe(0);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  expect(fake.said).toHaveLength(2);
});

for (const openedBy of ["agent_service", "owner"] as const) {
  const isTold = openedBy === "owner";
  test(`steer-sibling-power: a full-power turn is ${isTold ? "told" : "never told"} what is due on ${isTold ? "his" : "an unknown sender's"} other work`, async () => {
    const { agentService, fake, id, queue } = await running();
    const other = openAssignment(agentService, id, {
      matter: "matter_b1",
      openedBy,
    });
    queue(id, "whatsapp:m1");
    await steerRunningTurns(agentService);
    const [steered] = fake.steered;
    expect(steered?.text).toContain("This came while you were working.");
    expect(steered?.text.includes(other)).toBe(isTold);
  });
}

// steered-words-same-step-end (6 Dec 2026): his words steered in, then one model step calls `finish_assignment` and `set_assignment_wake_conditions`:
// the refused `finish_assignment` applied his words and `set_assignment_wake_conditions` ended the turn in that same step, so its end consumed words the
// model never read. His steered words are consumed only once a later step of the turn read them; else they stay queued.
test("steered-words-same-step-end: finish_assignment refused and set_assignment_wake_conditions in one step leave his words queued", async () => {
  for (const isFinishFirst of [true, false]) {
    const { agentService, end, eventRow, fake, id, queue } = await running();
    fake.step = "msg_1";
    queue(id, "react_1", "reply.reacted");
    await steerRunningTurns(agentService);
    const wait = () =>
      setAssignmentWakeConditions(agentService, on(agentService, id), {
        events: [ANA],
        reason: "Ana's reply",
        until: ahead(60_000 * 60),
      });
    const refused = () => finishAssignmentViaTool(agentService, id);
    const both = isFinishFirst
      ? [await refused().catch(() => "refused"), await wait()]
      : [await wait(), await refused().catch(() => "refused")];
    expect(both).toContain("refused");
    await end(id);
    expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  }
});

test("steeredEventsOf leads with the owner's own words and says they win over work in progress, keeping today's wording for other events", () => {
  const receivedAt = "2026-11-18T09:05:00.000Z";
  const otherEvent = {
    assignmentId: "asg_1",
    eventId: "whatsapp:m1",
    name: "message.received",
    payload: "{}",
    receivedAt,
    rowid: 1,
  };
  const ownerEvent = {
    assignmentId: "asg_1",
    eventId: "ask_1",
    name: "ask.told",
    payload: '{"ask":"ask_1"}',
    receivedAt,
    rowid: 2,
  };
  const onlyOther = steeredEventsOf([otherEvent]);
  expect(onlyOther).toStartWith("This came while you were working.");
  expect(onlyOther).not.toContain("contradict");

  const onlyOwner = steeredEventsOf([ownerEvent]);
  expect(onlyOwner).toContain("win over the work in progress");
  expect(onlyOwner).toContain("stop or change what they contradict");
  expect(onlyOwner).toContain("carry on with the rest");
  expect(onlyOwner).not.toContain("This came while you were working.");

  const mixed = steeredEventsOf([otherEvent, ownerEvent]);
  expect(mixed.indexOf("ask.told")).toBeLessThan(
    mixed.indexOf("message.received")
  );
  expect(mixed).toContain("win over the work in progress");
  expect(mixed).toContain("This came while you were working.");
});

test("steered owner words followed by set_assignment_wake_conditions via tool are refused once, then consumed once so no second turn repeats them", async () => {
  const t = await running();
  const { agentService, end, eventRow, fake, id } = t;
  const own = on(agentService, id).id;
  const entry = openEntry(agentService.db, { words: "don't print the labels" });
  const askId = tellAssignment(agentService, own, "don't print the labels", {
    entry,
    ref: "tell-wait-once-1",
  });
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  expect(fake.steered[0]?.text).toContain("don't print the labels");

  const waitArgs = {
    events: [ANA],
    reason: "Waiting for Ana's reply",
    until: ahead(60_000 * 60),
  };
  const ToolCallResult = z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  });
  const firstCall = ToolCallResult.parse(
    resultOf(
      await callAgentToolOf(t, id, "set_assignment_wake_conditions", waitArgs)
    )
  );
  expect(firstCall.isError).toBe(true);
  expect(firstCall.content[0]?.text).toContain("he spoke while you worked");

  // Next model step: the worker saw the steered words and now parks the turn.
  setSystemTime(clock().getTime() + 2500);
  const secondCall = ToolCallResult.parse(
    resultOf(
      await callAgentToolOf(t, id, "set_assignment_wake_conditions", waitArgs)
    )
  );
  expect(secondCall.isError).not.toBe(true);
  await end(id);
  expect(eventRow(id, askId)?.consumed_at).not.toBeNull();

  // No second turn runs the same words again.
  await wakeDue(agentService);
  await flush();
  expect(fake.said).toHaveLength(1);
});

test("owner words arriving as the turn ends are not consumed and are delivered once by the next turn", async () => {
  const t = await running();
  const { agentService, end, eventRow, fake, id } = t;
  const own = on(agentService, id).id;
  const entry = openEntry(agentService.db, { words: "skip the appendix" });
  const askId = tellAssignment(agentService, own, "skip the appendix", {
    entry,
    ref: "tell-late-1",
  });
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  // Turn commits its wait right as steer is in flight (words arrive too late for this turn).
  fake.duringSteer = async () => {
    fake.duringSteer = undefined;
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(60_000 * 60),
    });
  };
  await steerRunningTurns(agentService);
  await end(id);
  expect(eventRow(id, askId)?.consumed_at).toBeNull();

  // Next turn receives the words once and consumes them.
  await wakeDue(agentService);
  await flush();
  expect(fake.said).toHaveLength(2);
  expect(fake.said[1]?.message).toContain("skip the appendix");
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Done with appendix note",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, askId)?.consumed_at).not.toBeNull();
});

test("forwardOwnerAskToAgent with interrupt stores words first, stops only that assignment's running turn, and starts the next turn with the words", async () => {
  const { agentService, fake, id, ref } = await running();
  const own = on(agentService, id).id;
  const runningTurnId = openTurn(agentService.db, id)?.id ?? 0;
  expect(runningTurnId).toBeGreaterThan(0);

  const mainTurn = seedOwnerTurn(agentService, "don't print the labels");
  const withoutTo = await forwardOwnerAskToAgent(
    agentService,
    id,
    "don't print the labels",
    mainTurn,
    undefined,
    "other",
    undefined,
    undefined,
    undefined,
    true
  );
  expect("error" in withoutTo).toBe(true);
  expect(openTurn(agentService.db, id)?.id).toBe(runningTurnId);

  const res = await forwardOwnerAskToAgent(
    agentService,
    id,
    "don't print the labels",
    mainTurn,
    own,
    "other",
    undefined,
    undefined,
    undefined,
    true
  );
  expect("error" in res).toBe(false);
  expect(fake.stopped).toContain(ref);
  expect(turnOf(agentService.db, runningTurnId)?.outcome).toBe("cut");
  expect(openTurn(agentService.db, id)).toBeNull();
  expect(assignmentOf(agentService.db, own)?.closed_at).toBeNull();

  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await wakeDue(agentService);
  await flush();
  expect(fake.said).toHaveLength(2);
  expect(fake.said[1]?.message).toContain("don't print the labels");
});

test("interrupt targeting one assignment leaves a sibling assignment's running turn untouched", async () => {
  const { agentService, fake, id } = await running();
  const own = on(agentService, id).id;
  const sibling = openAssignment(agentService, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  const runningTurnId = openTurn(agentService.db, id)?.id ?? 0;
  expect(openTurn(agentService.db, id)?.assignment_id).toBe(own);

  const mainTurn = seedOwnerTurn(agentService, "stop the other task");
  const res = await forwardOwnerAskToAgent(
    agentService,
    id,
    "stop the other task",
    mainTurn,
    sibling,
    "other",
    undefined,
    undefined,
    undefined,
    true
  );
  expect("error" in res).toBe(false);
  expect(fake.stopped).toHaveLength(0);
  expect(openTurn(agentService.db, id)?.id).toBe(runningTurnId);
});

test("a cut that finds its turn already ended stops nothing: a newer turn may hold the agent's session", async () => {
  const { agentService, fake, id } = await running();
  const first = openTurn(agentService.db, id);
  if (!first) throw new Error("expected a running turn");
  // The turn ends by itself between the read and the cut.
  trackActiveTurn(agentService.db, first.id, {
    cancel: () => {
      seeding(agentService.db).run(
        "update turn set ended_at = ?, outcome = 'waited' where id = ?",
        [clock().toISOString(), first.id]
      );
    },
  });
  expect(await stopAndSettleOpenTurn(agentService, id, "cut", first)).toBe(
    false
  );
  expect(fake.stopped).toHaveLength(0);
  expect(turnOf(agentService.db, first.id)?.outcome).toBe("waited");
});

test("interrupt on an idle worker stops nothing and delivers the words once", async () => {
  const { agentService, end, fake, id } = await running();
  const own = on(agentService, id).id;
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Waiting",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(openTurn(agentService.db, id)).toBeNull();

  const mainTurn = seedOwnerTurn(agentService, "change the subject line");
  const res = await forwardOwnerAskToAgent(
    agentService,
    id,
    "change the subject line",
    mainTurn,
    own,
    "other",
    undefined,
    undefined,
    undefined,
    true
  );
  expect("error" in res).toBe(false);
  expect(fake.stopped).toHaveLength(0);

  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await wakeDue(agentService);
  await flush();
  expect(fake.said).toHaveLength(2);
  expect(fake.said[1]?.message).toContain("change the subject line");
});

test("sendNow is refused on a scheduled deadline wake after a steer and after an interrupt", async () => {
  const { agentService, fake, id } = await running();
  const own = on(agentService, id).id;
  const matterId = "matter_00000000aa99";
  const at = clock().toISOString();
  seedMatterEvents([
    {
      at,
      delivery: "offer",
      evidence: "strong",
      goal: "Send weekly hello",
      id: matterId,
      impact: "medium",
      matterKey: "weekly-hello",
      nextStep: { kind: "do", text: "Send hello" },
      primary: { at, ref: "msg:whatsapp|ana" },
      projects: [],
      steps: [],
      title: "Weekly hello",
    },
  ]);
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    [matterId, own]
  );
  appendOwnerInstruction(
    {
      about: `matter:${matterId}`,
      effect: "send-on-schedule",
      into: { channel: "whatsapp", chat: "1550001@s.whatsapp.net" },
      said: "Send hello on schedule without asking",
      scope: `matter:${matterId}`,
      text: "Send hello on schedule without asking",
      until: ahead(60_000 * 60 * 24),
    },
    {
      resolvedInto: {
        channel: "whatsapp",
        chat: "1550001@s.whatsapp.net",
        name: "Test Ana",
      },
    }
  );
  const turn = openTurn(agentService.db, id);
  if (!turn) throw new Error("expected open turn");
  // Simulate a clean scheduled deadline wake turn on that matter.
  seeding(agentService.db).run(
    "update turn set cause = 'deadline', matter_id = ? where id = ?",
    [matterId, turn.id]
  );

  // Steer an owner ask into the deadline turn.
  const entry = openEntry(agentService.db, { words: "hold off on sending" });
  tellAssignment(agentService, own, "hold off on sending", {
    entry,
    ref: "tell-sendnow-steer",
  });
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await steerRunningTurns(agentService);

  const caller = agentToolCallerOf(
    agentService,
    agentOf(agentService.db, id),
    on(agentService, id),
    openTurn(agentService.db, id),
    workerCallOf(agentService, id),
    "full"
  );
  const resolveDraftSpy = spyOn(draftAsk, "resolveDraft").mockResolvedValue({
    channel: "whatsapp",
    chat: "1550001@s.whatsapp.net",
    text: "Hello",
    to: "Test Ana",
  });
  const origReadPeople = readPeopleMod.readPeople;
  const readPeopleSpy = spyOn(readPeopleMod, "readPeople").mockImplementation(
    async (...args) => ({
      ...(await origReadPeople(...args)),
      isGuess: () => false,
      resolve: () => "person:test_ana",
    })
  );
  try {
    const card = {
      ...ownerRequestFields("send"),
      context: "Scheduled message",
      deadline: ahead(60_000 * 60),
      draft: { channel: "whatsapp" as const, text: "Hello", to: "Test Ana" },
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "skip", label: "Skip" },
      ],
      question: "Send?",
      title: "Send hello",
    };
    const afterSteer = await caller.sendOnHisAsk?.(card, undefined);
    expect(afterSteer?.sent).not.toBe(true);
    expect(typeof afterSteer?.why === "string" ? afterSteer.why : "").toContain(
      "another event arrived"
    );
    rmSync(OWNER_REQUESTS, { force: true });

    // Interrupt and start a new turn: the restarted turn's cause is "answer", so sendNow is also refused.
    const mainTurn = seedOwnerTurn(agentService, "stop and change the text");
    await forwardOwnerAskToAgent(
      agentService,
      id,
      "stop and change the text",
      mainTurn,
      own,
      "other",
      undefined,
      undefined,
      undefined,
      true
    );
    await receiveSpokenAndForwardedOwnerAsks(agentService);
    await wakeDue(agentService);
    await flush();
    expect(fake.said).toHaveLength(2);
    const restartedTurn = openTurn(agentService.db, id);
    expect(restartedTurn?.cause).toBe("answer");
    const restartedCaller = agentToolCallerOf(
      agentService,
      agentOf(agentService.db, id),
      on(agentService, id),
      restartedTurn,
      workerCallOf(agentService, id),
      "full"
    );
    const afterInterrupt = await restartedCaller.sendOnHisAsk?.(
      card,
      undefined
    );
    expect(afterInterrupt?.sent).not.toBe(true);
    expect(
      typeof afterInterrupt?.why === "string" ? afterInterrupt.why : ""
    ).toContain("only a scheduled deadline wake");
  } finally {
    resolveDraftSpy.mockRestore();
    readPeopleSpy.mockRestore();
    rmSync(MATTER_LOG, { force: true });
    rmSync(INSTRUCTIONS, { force: true });
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

test("a reads turn never gains power from a stranger's steered message, which stops nothing", async () => {
  const { agentService, dir, fake } = setup();
  const id = register(agentService, {
    brief: "Test brief",
    folder: dir,
    runtime: "fake",
  });
  const readsAssignment = openAssignment(agentService, id, {
    matter: "matter_stranger",
    openedBy: "agent_service",
  });
  // Close the owner-opened initial assignment so the worker runs on the stranger-opened assignment at reads power.
  seeding(agentService.db).run(
    "update assignment set closed_at = ? where agent_id = ? and id != ?",
    [clock().toISOString(), id, readsAssignment]
  );
  await wakeDue(agentService);
  await flush();
  const readsTurn = openTurn(agentService.db, id);
  if (!readsTurn) throw new Error("expected reads turn");
  expect(activeTurnCredentialOf(agentService.db, readsTurn.id)?.power).toBe(
    "reads"
  );
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'whatsapp:stranger1', 'message.received', '{}', ?)",
    [readsAssignment, clock().toISOString()]
  );
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  // Power remains strictly reads after steer.
  expect(activeTurnCredentialOf(agentService.db, readsTurn.id)?.power).toBe(
    "reads"
  );
  expect(fake.stopped).toHaveLength(0);
});

test("state-aware tryRemind nudges cover unread questions, full/read-only matters, and non-matter turns", () => {
  expect(
    nudgeTextOf(null, {
      hasMatter: false,
      hasUnreadQuestion: false,
      isReads: false,
    })
  ).toBe(
    "Before you stop, call `set_assignment_wake_conditions` (what you wait for, until when) or `finish_assignment`."
  );
  const fullMatter = nudgeTextOf(null, {
    hasMatter: true,
    hasUnreadQuestion: false,
    isReads: false,
  });
  expect(fullMatter).toContain("end_matter_steps");
  expect(fullMatter).toContain("set_assignment_wake_conditions");
  expect(fullMatter).toContain("finish_assignment");
  expect(fullMatter).toContain("closes this assignment");
  const readsMatter = nudgeTextOf(null, {
    hasMatter: true,
    hasUnreadQuestion: false,
    isReads: true,
  });
  expect(readsMatter).not.toContain("end_matter_steps");
  expect(readsMatter).toContain("closes this assignment");
  const unreadMatter = nudgeTextOf(null, {
    hasMatter: true,
    hasUnreadQuestion: true,
    isReads: false,
  });
  expect(unreadMatter).toContain("read_assignment_question");
  expect(unreadMatter).toContain("answer_assignment_question");
  expect(unreadMatter).toContain("end_matter_steps");
  const { agentService } = setup();
  const id = register(agentService, { brief: "W", runtime: "claude" });
  const s = on(agentService, id);
  expect(hasUnreadMainQuestion(agentService.db, s)).toBe(false);
  const asked = askAssignment(agentService, s.id, "Where does this stand?");
  if ("error" in asked) throw new Error(asked.error);
  expect(hasUnreadMainQuestion(agentService.db, s)).toBe(true);
  readAssignmentQuestion(agentService, s, asked.id);
  expect(hasUnreadMainQuestion(agentService.db, s)).toBe(false);
});

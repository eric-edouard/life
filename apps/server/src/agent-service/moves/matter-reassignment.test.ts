import { expect, test as it } from "bun:test";

import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { MOVE_REASONS } from "../../agent-service-reads/move-read";
import { clock, DAY, iso, MIN } from "../../core/clock";
import {
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import {
  pendingOwnerRequestsOf,
  submitAgentRequest,
  withdrawOpenRequests,
} from "../owner-requests/owner-request-asks";
import {
  holding,
  MATTER,
  move,
  phaseOf,
  STEP,
} from "../test-support/held-matter";
import {
  ANA,
  advance,
  ahead,
  flush,
  on,
  seeding,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { advanceReassignmentsAndRuntimeSwitches } from "./agent-moves";

// Moving a matter between runtimes (decision 78): the commit, the new agent's first turn told its move lines,
// done or rolled back; never half-moved. Made-up agents and matters.

it("a matter moves: a new agent on the other runtime takes it, told its notes and move lines, and the old one ends at done", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, fake, old, other } = await holding();
    replaceMatterWorkNotes(
      agentService,
      on(agentService, old),
      "Test notes: the plumber comes Tuesday"
    );
    advance(3 * MIN);
    expect(move(agentService, { runtime: "other", steps: [STEP] })).toEqual({
      id: old,
    });
    expect(phaseOf(agentService).move?.phase).toBe("starting");
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    const to = assignmentOf(agentService.db, assignment)?.agent_id ?? "";
    expect(to).not.toBe(old);
    expect(agentOf(agentService.db, to)).toMatchObject({
      folder: agentOf(agentService.db, old)?.folder,
      runtime: "other",
    });
    expect(agentOf(agentService.db, old)?.status).toBe("active");
    await wakeDue(agentService);
    const first = other.said[0]?.message ?? "";
    expect(first).toContain("moved to you");
    expect(first).toContain("the plumber comes Tuesday");
    expect(first).toContain("read `git status` and `git diff` first");
    // No turn of the old agent's was asked for its notes.
    expect(
      fake.said.some((x) => x.message.includes("replace_matter_work_notes"))
    ).toBe(false);
    await flush();
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(agentOf(agentService.db, old)?.status).toBe("ended");
    expect(phaseOf(agentService)).toMatchObject({
      holder: { id: to, movedFrom: { id: old }, runtime: "other" },
      move: { phase: "done" },
    });
  });
});

it("a move waits for the turn running on its matter to end, then commits", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, end, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "requestForOwner.answered");
    await wakeDue(agentService);
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(old);
    await setAssignmentWakeConditions(agentService, on(agentService, old), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(DAY),
    });
    await end(old);
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).not.toBe(old);
    expect(fake.stopped).toHaveLength(0);
  });
});

it("a move to a runtime that can't run is refused, and nothing moves", async () => {
  const { assignment, agentService, old } = await holding();
  expect(
    move(agentService, { runtime: "other", steps: [STEP] }, "entry_b", "down")
  ).toEqual({
    error: MOVE_REASONS.blocked("other"),
  });
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(old);
  expect(phaseOf(agentService).move).toMatchObject({
    phase: "failed",
    reason: MOVE_REASONS.blocked("other"),
  });
});

it("a move finds its assignment by the matter he chose, whatever its anchors", async () => {
  const { assignment, agentService, old } = await holding();
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    [MATTER.id, assignment]
  );
  expect(
    move(
      agentService,
      { runtime: "other", steps: ["obs_00000000a079"] },
      "entry_m",
      undefined,
      MATTER.id
    )
  ).toEqual({ id: old });
});

it("a matter never moves to an agent that takes no other subject (the main session)", async () => {
  const { agentService, dir } = await holding();
  const main = register(agentService, {
    brief: "Test brief: main",
    folder: dir,
    role: "main",
    runtime: "fake",
  });
  expect(move(agentService, { agent: main, steps: [STEP] })).toEqual({
    error: MOVE_REASONS.fixedSubject("Test brief: main"),
  });
});

it("a second move while one is under way is refused", async () => {
  const { agentService } = await holding();
  move(agentService, { runtime: "other", steps: [STEP] });
  expect(
    move(agentService, { runtime: "other", steps: [STEP] }, "entry_c")
  ).toEqual({
    error: MOVE_REASONS.underWay,
  });
});

it("a new agent whose first turn never begins rolls the move back: the old one holds it all again, the new one ends", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, old, other } = await holding();
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    const to = assignmentOf(agentService.db, assignment)?.agent_id ?? "";
    other.isFailing = true;
    await wakeDue(agentService);
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(assignmentOf(agentService.db, assignment)).toMatchObject({
      agent_id: old,
      closed_at: null,
    });
    expect(agentOf(agentService.db, to)?.status).toBe("ended");
    expect(agentOf(agentService.db, old)?.status).toBe("active");
    expect(phaseOf(agentService).move).toMatchObject({
      phase: "failed",
      reason: MOVE_REASONS.notStarted("other"),
    });
  });
});

it("a turn running on what moves past 10 minutes is stopped, and the matter moves", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "requestForOwner.answered");
    await wakeDue(agentService);
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    advance(11 * MIN);
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(fake.stopped).toHaveLength(1);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).not.toBe(old);
  });
});

it("a moved matter stays with its new agent: the fold leaves it, and its new holder asks its plan first", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, old } = await holding();
    const s = on(agentService, old);
    const card = await submitAgentRequest(agentService, s, {
      ask: "Decide it",
      context: "A made-up reason to ask.",
      deadline: iso(clock().getTime() + DAY),
      options: [
        { id: "start", label: "Start the plan" },
        { id: "decline", label: "Not this plan" },
      ],
      plan: [{ by: "agent", text: "Call the plumber" }],
      question: "Start with this plan?",
      push: "none",
      recommended: "start",
      title: "a test",
    });
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    const moved = assignmentOf(agentService.db, assignment);
    if (!moved) {
      throw new Error("no assignment");
    }
    // The inherited open card stands; once withdrawn, none remain pending.
    expect(pendingOwnerRequestsOf(agentService.db, moved)).toHaveLength(1);
    await withdrawOpenRequests(agentService.db, moved, `test over ${card.id}`);
    expect(pendingOwnerRequestsOf(agentService.db, moved)).toHaveLength(0);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(
      moved.agent_id
    );
  });
});

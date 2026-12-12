import { expect, test } from "bun:test";
import { utimesSync } from "node:fs";
import {
  agentOf,
  assignmentOf,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import { MOVE_REASONS } from "../../agent-service-reads/move-read";
import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import {
  register,
  setWait,
  writeNotes,
} from "../assignments/assignment-writes";
import {
  askedAssignmentsOf,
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

// Moving a matter between runtimes (decision 78): the commit, the new agent's first turn told the move delta,
// done or rolled back; never half-moved. Made-up agents and matters.

test("a matter moves: a new agent on the other runtime takes it, told its notes and what the old session did since them, and the old one ends at done", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, fake, old, other } = await holding();
    writeNotes(
      agentService,
      on(agentService, old),
      "Test notes: the plumber comes Tuesday"
    );
    // The notes' time is their file's: on the test's clock.
    const notes = resolveNotesPath(on(agentService, old).notes_path) ?? "";
    utimesSync(notes, clock(), clock());
    const ref = agentOf(agentService.db, old)?.session ?? "";
    const at = (ms: number) => iso(clock().getTime() + ms);
    // A turn on the matter, after the notes: what the delta carries; one before them is not.
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, session, started_at, begun_at, ended_at) values (?, ?, 'deadline', ?, ?, ?, ?)",
      [old, assignment, ref, at(-DAY), at(-DAY), at(2 * MIN)]
    );
    fake.exchanges.set(ref, [
      { at: at(-HOUR), kind: "said", text: "Test: an old reply" },
      { at: at(MIN), kind: "did", text: 'call_plumber {"day":"Tuesday"}' },
      { at: at(MIN), kind: "said", text: "Test: the plumber said yes" },
    ]);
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
    expect(first).toContain("Test: the plumber said yes");
    expect(first).toContain("call_plumber");
    expect(first).toContain("<life-data");
    expect(first).not.toContain("Test: an old reply");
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

test("a move waits for the turn running on its matter to end, then commits", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, end, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "decision.answered");
    await wakeDue(agentService);
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(old);
    await setWait(agentService, on(agentService, old), {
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

test("a move to a runtime that can't run is refused, and nothing moves", async () => {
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

test("a move finds its assignment by the matter he chose, whatever its anchors", async () => {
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

test("a matter never moves to an agent that takes no other subject (the main session)", async () => {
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

test("a second move while one is under way is refused", async () => {
  const { agentService } = await holding();
  move(agentService, { runtime: "other", steps: [STEP] });
  expect(
    move(agentService, { runtime: "other", steps: [STEP] }, "entry_c")
  ).toEqual({
    error: MOVE_REASONS.underWay,
  });
});

test("a new agent whose first turn never begins rolls the move back: the old one holds it all again, the new one ends", async () => {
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

test("a turn running on what moves past 10 minutes is stopped, and the matter moves", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, agentService, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "decision.answered");
    await wakeDue(agentService);
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    advance(11 * MIN);
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    expect(fake.stopped).toHaveLength(1);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).not.toBe(old);
  });
});

test("a moved matter stays with its new agent: the fold leaves it, and its new holder asks its plan first", async () => {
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
      recommended: "start",
      title: "a test",
    });
    move(agentService, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(agentService);
    const moved = assignmentOf(agentService.db, assignment);
    if (!moved) {
      throw new Error("no assignment");
    }
    // The inherited open card stands; once withdrawn, the new holder owes its own plan.
    expect(askedAssignmentsOf(agentService.db, [moved]).has(moved.id)).toBe(
      true
    );
    await withdrawOpenRequests(agentService.db, moved, `test over ${card.id}`);
    expect(askedAssignmentsOf(agentService.db, [moved]).has(moved.id)).toBe(
      false
    );
    expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(
      moved.agent_id
    );
  });
});

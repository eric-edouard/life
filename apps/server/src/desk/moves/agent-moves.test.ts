import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { utimesSync } from "node:fs";
import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import {
  agentOf,
  assignmentOf,
  openAssignmentOfMatter,
  resolveNotesPath,
} from "../../desk-reads/desk-read";
import {
  latestMoveOf,
  MOVE_REASONS,
  movedInOf,
  movePhaseOf,
} from "../../desk-reads/move-read";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { recordDoneSeen } from "../../memory/decisions/answer-agent-question";
// biome-ignore lint/performance/noNamespaceImport: a test spies on which agent takes a matter
import * as matterList from "../../memory/matters/matter-list";
import type { AgentChange } from "../../records/registered-agent";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import {
  openAssignment,
  register,
  setWait,
  writeNotes,
} from "../assignments/assignment-writes";
import {
  askDecision,
  askedAssignmentsOf,
  withdrawOpenDecisions,
} from "../decisions/decision-asks";
import { decisionHomeOf } from "../decisions/decision-home";
import type { Desk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  ANA,
  advance,
  ahead,
  flush,
  matterView,
  on,
  seeding,
  setup,
  toDo,
  withBook,
  withMatters,
} from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import {
  advanceReassignmentsAndRuntimeSwitches,
  recordReassignmentOrRuntimeSwitch,
} from "./agent-moves";
import { deltaTextOf, MOVE_DELTA_CHARS } from "./moved-lines";

// Moving a matter between runtimes (decision 78): the commit, the new agent's first turn told the move delta,
// done or rolled back; never half-moved. Made-up agents and matters.

afterEach(() => {
  setSystemTime();
});

const STEP = "obs_00000000a078";
const MATTER = { id: "matter_00000000a078", steps: [STEP] };

/** A made-up desk with a second runtime (`other`), and an agent holding the matter, waiting after its first turn. */
async function holding() {
  const t = setup();
  t.desk.embedder = null;
  const other = fakeRuntime();
  t.desk.runtimes.other = other.runtime;
  const old = register(t.desk, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    matter: MATTER.id,
    runtime: "fake",
  });
  await wakeDue(t.desk);
  await setWait(t.desk, on(t.desk, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, assignment: on(t.desk, old).id, old, other };
}

/** His `hand_over` as the desk applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
function move(
  desk: Desk,
  c: Omit<AgentChange, "action">,
  ask = "entry_test_move",
  blocked?: string,
  matter: string | undefined = MATTER.id
) {
  return desk.db.transaction(() => {
    const r = recordReassignmentOrRuntimeSwitch(
      desk,
      ask,
      { action: "hand_over", ...c },
      { blocked, matter }
    );
    seeding(desk.db).run(
      "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
      [
        ask,
        "id" in r ? r.id : null,
        "error" in r ? r.error : null,
        clock().toISOString(),
      ]
    );
    return r;
  })();
}

/** Who holds the matter now (with who he moved it from) and where its newest move stands, from the desk's rows. */
function phaseOf(desk: Desk) {
  const s = openAssignmentOfMatter(desk.db, MATTER.id);
  const holder = s && agentOf(desk.db, s.agent_id);
  const m = s && latestMoveOf(desk.db, { assignment: s.id });
  return {
    holder: holder && {
      id: holder.id,
      movedFrom: s && movedInOf(desk.db, s)?.from,
      runtime: holder.runtime,
    },
    move: m ? movePhaseOf(desk.db, m) : undefined,
  };
}

test("a matter moves: a new agent on the other runtime takes it, told its notes and what the old session did since them, and the old one ends at done", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, fake, old, other } = await holding();
    writeNotes(desk, on(desk, old), "Test notes: the plumber comes Tuesday");
    // The notes' time is their file's: on the test's clock.
    const notes = resolveNotesPath(on(desk, old).notes_path) ?? "";
    utimesSync(notes, clock(), clock());
    const ref = agentOf(desk.db, old)?.session ?? "";
    const at = (ms: number) => iso(clock().getTime() + ms);
    // A turn on the matter, after the notes: what the delta carries; one before them is not.
    seeding(desk.db).run(
      "insert into turn (agent_id, assignment_id, cause, session, started_at, begun_at, ended_at) values (?, ?, 'deadline', ?, ?, ?, ?)",
      [old, assignment, ref, at(-DAY), at(-DAY), at(2 * MIN)]
    );
    fake.exchanges.set(ref, [
      { at: at(-HOUR), kind: "said", text: "Test: an old reply" },
      { at: at(MIN), kind: "did", text: 'call_plumber {"day":"Tuesday"}' },
      { at: at(MIN), kind: "said", text: "Test: the plumber said yes" },
    ]);
    advance(3 * MIN);
    expect(move(desk, { runtime: "other", steps: [STEP] })).toEqual({
      id: old,
    });
    expect(phaseOf(desk).move?.phase).toBe("starting");
    await advanceReassignmentsAndRuntimeSwitches(desk);
    const to = assignmentOf(desk.db, assignment)?.agent_id ?? "";
    expect(to).not.toBe(old);
    expect(agentOf(desk.db, to)).toMatchObject({
      folder: agentOf(desk.db, old)?.folder,
      runtime: "other",
    });
    expect(agentOf(desk.db, old)?.status).toBe("active");
    await wakeDue(desk);
    const first = other.said[0]?.message ?? "";
    expect(first).toContain("moved to you");
    expect(first).toContain("the plumber comes Tuesday");
    expect(first).toContain("Test: the plumber said yes");
    expect(first).toContain("call_plumber");
    expect(first).toContain("<life-data");
    expect(first).not.toContain("Test: an old reply");
    // No turn of the old agent's was asked for its notes.
    expect(fake.said.some((x) => x.message.includes("write_notes"))).toBe(
      false
    );
    await flush();
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(agentOf(desk.db, old)?.status).toBe("ended");
    expect(phaseOf(desk)).toMatchObject({
      holder: { id: to, movedFrom: { id: old }, runtime: "other" },
      move: { phase: "done" },
    });
  });
});

test("a move waits for the turn running on its matter to end, then commits", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, end, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "decision.answered");
    await wakeDue(desk);
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(assignmentOf(desk.db, assignment)?.agent_id).toBe(old);
    await setWait(desk, on(desk, old), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(DAY),
    });
    await end(old);
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(assignmentOf(desk.db, assignment)?.agent_id).not.toBe(old);
    expect(fake.stopped).toHaveLength(0);
  });
});

test("a move to a runtime that can't run is refused, and nothing moves", async () => {
  const { assignment, desk, old } = await holding();
  expect(
    move(desk, { runtime: "other", steps: [STEP] }, "entry_b", "down")
  ).toEqual({
    error: MOVE_REASONS.blocked("other"),
  });
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(assignmentOf(desk.db, assignment)?.agent_id).toBe(old);
  expect(phaseOf(desk).move).toMatchObject({
    phase: "failed",
    reason: MOVE_REASONS.blocked("other"),
  });
});

test("a move finds its assignment by the matter he chose, whatever its anchors", async () => {
  const { assignment, desk, old } = await holding();
  seeding(desk.db).run("update assignment set matter_id = ? where id = ?", [
    MATTER.id,
    assignment,
  ]);
  expect(
    move(
      desk,
      { runtime: "other", steps: ["obs_00000000a079"] },
      "entry_m",
      undefined,
      MATTER.id
    )
  ).toEqual({ id: old });
});

test("a matter never moves to an agent that takes no other subject (the main session)", async () => {
  const { desk, dir } = await holding();
  const main = register(desk, {
    brief: "Test brief: main",
    folder: dir,
    role: "main",
    runtime: "fake",
  });
  expect(move(desk, { agent: main, steps: [STEP] })).toEqual({
    error: MOVE_REASONS.fixedSubject("Test brief: main"),
  });
});

test("a second move while one is under way is refused", async () => {
  const { desk } = await holding();
  move(desk, { runtime: "other", steps: [STEP] });
  expect(move(desk, { runtime: "other", steps: [STEP] }, "entry_c")).toEqual({
    error: MOVE_REASONS.underWay,
  });
});

test("a new agent whose first turn never begins rolls the move back: the old one holds it all again, the new one ends", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, old, other } = await holding();
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    const to = assignmentOf(desk.db, assignment)?.agent_id ?? "";
    other.isFailing = true;
    await wakeDue(desk);
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(assignmentOf(desk.db, assignment)).toMatchObject({
      agent_id: old,
      closed_at: null,
    });
    expect(agentOf(desk.db, to)?.status).toBe("ended");
    expect(agentOf(desk.db, old)?.status).toBe("active");
    expect(phaseOf(desk).move).toMatchObject({
      phase: "failed",
      reason: MOVE_REASONS.notStarted("other"),
    });
  });
});

test("a turn running on what moves past 10 minutes is stopped, and the matter moves", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, fake, old, queue } = await holding();
    queue(old, "dec_test.answered", "decision.answered");
    await wakeDue(desk);
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    advance(11 * MIN);
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(fake.stopped).toHaveLength(1);
    expect(assignmentOf(desk.db, assignment)?.agent_id).not.toBe(old);
  });
});

test("a moved matter stays with its new agent: the fold leaves it, and its new holder asks its plan first", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, old } = await holding();
    const s = on(desk, old);
    const card = await askDecision(desk, s, {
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
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    const moved = assignmentOf(desk.db, assignment);
    if (!moved) {
      throw new Error("no assignment");
    }
    // The inherited open card stands; once withdrawn, the new holder owes its own plan.
    expect(askedAssignmentsOf(desk.db, [moved]).has(moved.id)).toBe(true);
    await withdrawOpenDecisions(desk.db, moved, `test over ${card.id}`);
    expect(askedAssignmentsOf(desk.db, [moved]).has(moved.id)).toBe(false);
    expect(assignmentOf(desk.db, assignment)?.agent_id).toBe(moved.agent_id);
  });
});

test("a whole agent switches runtime, its model and session cleared; one that never starts gets them back", async () => {
  const { desk, old, other } = await holding();
  seeding(desk.db).run("update agent set model = 'test-model' where id = ?", [
    old,
  ]);
  const before = agentOf(desk.db, old);
  expect(move(desk, { agent: old, runtime: "other" })).toEqual({ id: old });
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)).toMatchObject({
    model: null,
    runtime: "other",
    session: null,
  });
  other.isFailing = true;
  await wakeDue(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)).toMatchObject({
    link: before?.link,
    model: "test-model",
    runtime: "fake",
    session: before?.session,
  });
});

// Verdict (decision 78, PR A): a failed look at the old session, or a stop that left the new one running, let two
// sessions share one agent's door.
test("a switch waits until the session it leaves is seen stopped, at its commit and at its rollback", async () => {
  const { desk, fake, old, other } = await holding();
  expect(move(desk, { agent: old, runtime: "other" })).toEqual({ id: old });
  const look = spyOn(fake.runtime, "state").mockRejectedValue(
    new Error("test: no answer")
  );
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)?.runtime).toBe("fake");
  look.mockRestore();
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)?.runtime).toBe("other");
  other.holdBegun();
  await wakeDue(desk);
  const stop = spyOn(other.runtime, "stop").mockResolvedValue();
  advance(31 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)?.runtime).toBe("other");
  stop.mockRestore();
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)?.runtime).toBe("fake");
});

// Verdict (decision 78, PR A): the old holder ended once its last other assignment closed while the move was starting,
// so a rollback gave the matter back to an ended agent; and a stopped old holder was never ended after a move done.
test("the old holder is kept until the move is done: a rollback finds it active, and a stopped one ends once done", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, old, other } = await holding();
    const second = openAssignment(desk, old, {
      matter: "matter_00000000a079",
      openedBy: "owner",
    });
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    other.holdBegun();
    await closeAssignment(desk, second, "test: done");
    expect(agentOf(desk.db, old)?.status).toBe("active");
    advance(31 * MIN);
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(assignmentOf(desk.db, assignment)?.agent_id).toBe(old);
    expect(agentOf(desk.db, old)?.status).toBe("active");
    // Moved again, and this time it starts: the old holder, stopped meanwhile, ends at done.
    other.isFailing = false;
    move(desk, { runtime: "other", steps: [STEP] }, "entry_test_move_2");
    await advanceReassignmentsAndRuntimeSwitches(desk);
    seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
      old,
    ]);
    const to = assignmentOf(desk.db, assignment)?.agent_id ?? "";
    await wakeDue(desk);
    other.begin(agentOf(desk.db, to)?.session ?? "");
    await flush();
    await advanceReassignmentsAndRuntimeSwitches(desk);
    expect(agentOf(desk.db, old)?.status).toBe("ended");
  });
});

// Verdict (decision 78, PR A): the agent a matter was moved away from still filed cards on it under its own assignment,
// as the agent that takes the matter.
test("the old holder's cards on a matter moved away are refused, though its agent takes that matter", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, old } = await holding();
    const own = openAssignment(desk, old, { openedBy: "owner" });
    const takes = spyOn(matterList, "agentForMatterOf").mockReturnValue(
      () => old
    );
    try {
      move(desk, { runtime: "other", steps: [STEP] });
      await advanceReassignmentsAndRuntimeSwitches(desk);
      const s = assignmentOf(desk.db, own);
      if (!s) {
        throw new Error("no own assignment");
      }
      await expect(decisionHomeOf(desk.db, s, STEP)).rejects.toThrow(
        "not on a matter you hold"
      );
      // Its new holder stopped: still its alone.
      const to = assignmentOf(desk.db, assignment)?.agent_id ?? "";
      seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
        to,
      ]);
      await expect(decisionHomeOf(desk.db, s, STEP)).rejects.toThrow(
        "not on a matter you hold"
      );
    } finally {
      takes.mockRestore();
    }
  });
});

// Verdict (decision 78, PR A): a card whose step Life saw done before the move still counted as asked, and an assignment
// the desk opened, once he moved it, could not ask a plan.
test("after a move, a card seen done before it does not count as asked, and a desk-opened assignment opens with a plan", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { assignment, desk, old } = await holding();
    seeding(desk.db).run(
      "update assignment set opened_by = 'desk' where id = ?",
      [assignment]
    );
    const card = await askDecision(desk, on(desk, old), {
      ask: "Decide it",
      context: "A made-up reason to ask.",
      deadline: iso(clock().getTime() + DAY),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Test: pay the plumber?",
      recommended: "yes",
      title: "a test",
    });
    recordDoneSeen(card.id, { state: "seen" });
    advance(MIN);
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    const moved = assignmentOf(desk.db, assignment);
    if (!moved) {
      throw new Error("no assignment");
    }
    expect(askedAssignmentsOf(desk.db, [moved]).has(moved.id)).toBe(false);
    // The new holder's card may present its plan, its steps in `plan`.
    const plan = await askDecision(desk, moved, {
      ask: "Approve the plan",
      context: "## Fix the boiler",
      deadline: iso(clock().getTime() + DAY),
      onSilence: null,
      options: [
        { id: "go", label: "Go ahead" },
        { id: "no", label: "Not now" },
      ],
      plan: [{ by: "agent", text: "Call the plumber" }],
      question: "Go ahead with this plan?",
      recommended: "go",
      title: "Fix the boiler",
    });
    expect(
      agentQuestionsNow().find((d) => d.id === plan.id)?.plan
    ).toBeDefined();
    expect(askedAssignmentsOf(desk.db, [moved]).has(moved.id)).toBe(true);
  });
});

// Confirming round (decision 78, PR A): the move found the open matter, but its new agent was named after a smaller,
// closed matter sharing the step.
test("a matter's new agent is named after its matter, never a closed one sharing its step", async () => {
  const views = [
    { ...matterView(MATTER.id, [STEP, "obs_00000000a079"]) },
    { ...matterView("matter_00000000000b", [STEP]), lifecycle: "closed" },
  ];
  await withMatters(views, async () => {
    const { assignment, desk, old } = await holding();
    move(desk, { runtime: "other", steps: [STEP] });
    await advanceReassignmentsAndRuntimeSwitches(desk);
    const to = assignmentOf(desk.db, assignment)?.agent_id ?? "";
    expect(to).not.toBe(old);
    expect(agentOf(desk.db, to)?.name).toBe(`Matter ${MATTER.id}`);
  });
});

// Confirming round (decision 78, PR A): a matter that closed before the commit kept its old holder active, holding nothing.
test("a matter that closes before the commit fails the move, and its old holder, left with nothing, ends", async () => {
  const { assignment, desk, old } = await holding();
  move(desk, { runtime: "other", steps: [STEP] });
  await closeAssignment(desk, assignment, "test: done");
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(phaseOf(desk).move).toBeUndefined();
  expect(agentOf(desk.db, old)?.status).toBe("ended");
});

test("a move's delta lists the files changed and commands run with their newest outcome, then the newest exchanges, within the receiving runtime's share of its window", () => {
  const at = "2026-11-18T09:00:00.000Z";
  const did = (
    text: string,
    more: {
      command?: string;
      failing?: string[];
      files?: string[];
      outcome?: string;
    }
  ) => ({
    at,
    kind: "did" as const,
    text,
    ...more,
  });
  const exchanges = [
    { at, kind: "told" as const, text: "Test: fix the parser" },
    did("Edit a.ts", { files: ["a.ts"] }),
    did("Bash bun test", {
      command: "bun test",
      failing: ["a.test.ts"],
      outcome: "exit 1",
    }),
    did("Bash bun lint", { command: "bun lint", outcome: "exit 1" }),
    did("Edit b.ts", { files: ["b.ts", "a.ts"] }),
    did("Bash bun test", { command: "bun test", outcome: "exit 0" }),
    { at, kind: "said" as const, text: "x".repeat(200) },
  ];
  const whole = deltaTextOf(exchanges, 10_000);
  expect(whole.isWhole).toBe(true);
  // Each command once, with its newest run's outcome: the lint still failing, the tests passing again.
  expect(whole.text.split("\n").slice(0, 6)).toEqual([
    "Files it changed:",
    "- b.ts",
    "- a.ts",
    "Commands it ran:",
    "- bun lint → exit 1",
    "- bun test → exit 0",
  ]);
  expect(deltaTextOf(exchanges.slice(0, 3), 10_000).text.split("\n")).toContain(
    "- bun test → exit 1 (failing: a.test.ts)"
  );
  // Too small for every exchange: the lists stay, the newest exchanges are kept.
  const cut = deltaTextOf(exchanges, 340);
  expect(cut.isWhole).toBe(false);
  expect(cut.text).toContain("Files it changed:\n- b.ts\n- a.ts");
  expect(cut.text).toContain("x".repeat(200));
  expect(cut.text).not.toContain("fix the parser");
  // A sixteenth of an agent's 300k window, the same on every runtime.
  expect(MOVE_DELTA_CHARS).toBe(56_250);
});

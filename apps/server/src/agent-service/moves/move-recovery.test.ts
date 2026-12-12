import { expect, spyOn, test } from "bun:test";
import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, iso, MIN } from "../../core/clock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on which agent takes a matter
import * as matterList from "../../memory/matters/matter-list";
import { recordDoneSeen } from "../../memory/owner-requests/answer-submitted-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import { openAssignment } from "../assignments/assignment-writes";
import {
  askDecision,
  askedAssignmentsOf,
} from "../owner-requests/owner-request-asks";
import { decisionHomeOf } from "../owner-requests/owner-request-home";
import {
  holding,
  MATTER,
  move,
  phaseOf,
  STEP,
} from "../test-support/held-matter";
import {
  advance,
  flush,
  matterView,
  on,
  seeding,
  toDo,
  withBook,
  withMatters,
} from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { advanceReassignmentsAndRuntimeSwitches } from "./agent-moves";
import { deltaTextOf, MOVE_DELTA_CHARS } from "./moved-lines";

// Moving a matter between runtimes (decision 78): the commit, the new agent's first turn told the move delta,
// done or rolled back; never half-moved. Made-up agents and matters.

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

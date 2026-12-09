import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY, iso, MIN } from "../core/clock";
import {
  agentOf,
  assignmentOf,
  assignmentOfDecision,
  decisionOwnersOf,
  openAssignments,
  readStartFacts,
} from "../desk-store/desk-read";
import { agentsNow, agentsOnMatter } from "../host/agents-now";
import { decisionHoldersOf } from "../host/inbox";
import { agentQuestionsNow } from "../memory/decisions/agent-questions";
import { openAssignment, register } from "./assignments/assignment-writes";
import { askDecision, withdrawOpenDecisions } from "./decisions/decision-asks";
import { startOnHisWords } from "./moves/agent-changes";
import { endWhenIdle, moveAssignment } from "./store/desk-writes";
import {
  advance,
  pastFirstDecision,
  setup,
  toDo,
  withBook,
} from "./test-support/test-desk";
import { wakeDue } from "./wakes/wake-due";

// The debt verdict on PR 3 (#810, 21 Nov 2026): an agent and its assignments are not one thing. Each test is one of its
// findings, made up.

afterEach(() => {
  setSystemTime();
});

const later = () => new Date(clock().getTime() + 30 * DAY).toISOString();

/** An agent of the made-up desk, its own listening waiting a month. */
function standing(desk: ReturnType<typeof setup>["desk"]) {
  const id = register(desk, { brief: "Test brief", runtime: "fake" });
  desk.db.run("update assignment set wait_until = ? where agent_id = ?", [
    later(),
    id,
  ]);
  return id;
}

test("a start on matter A hands over only A of the stopped agent: its matter B keeps its wait, its own stays, it stays stopped", () => {
  const { desk } = setup();
  const worker = standing(desk);
  const a = openAssignment(desk, worker, {
    matter: "obs_test_a",
    openedBy: "owner",
  });
  const b = openAssignment(desk, worker, {
    matter: "obs_test_b",
    openedBy: "owner",
  });
  desk.db.run(
    "update assignment set wait_until = ?, wait_reason = 'Test: B waits' where id = ?",
    [later(), b]
  );
  desk.db.run("update agent set status = 'stopped' where id = ?", [worker]);
  const shop = standing(desk);
  expect(
    startOnHisWords(
      desk,
      { action: "start", matter: "obs_test_a" },
      "Test: A",
      {
        taker: shop,
      }
    )
  ).toEqual({ id: shop });
  expect(assignmentOf(desk.db, a)?.outcome).toBe(`replaced by ${shop}`);
  expect(assignmentOf(desk.db, b)).toMatchObject({
    closed_at: null,
    wait_reason: "Test: B waits",
  });
  expect(agentOf(desk.db, worker)?.status).toBe("stopped");
});

test("an agent's 51st open assignment is read and woken like its first", async () => {
  const { desk } = setup();
  const id = standing(desk);
  const opened = Array.from({ length: 51 }, (_, i) =>
    openAssignment(desk, id, { matter: `obs_test_${i}`, openedBy: "desk" })
  );
  const last = opened.at(-1) ?? "";
  desk.db.run("update assignment set wait_until = ? where id <> ?", [
    later(),
    last,
  ]);
  expect(openAssignments(desk.db).map((s) => s.id)).toContain(last);
  await wakeDue(desk);
  expect(
    desk.db
      .query<{ assignment_id: string }, [string]>(
        "select assignment_id from turn where agent_id = ?"
      )
      .all(id)
  ).toEqual([{ assignment_id: last }]);
});

test("a card asked before the desk kept its owner stays its agent's first assignment's when another runs a turn", () => {
  const { desk } = setup();
  const id = standing(desk);
  const first = openAssignments(desk.db)[0]?.id ?? null;
  const card = { agent: id, id: "dec_test_before_owners" };
  expect(assignmentOfDecision(desk.db, card)).toBe(first);
  const second = openAssignment(desk, id, {
    matter: "obs_test_c",
    openedBy: "owner",
  });
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'event', ?)",
    [id, second, clock().toISOString()]
  );
  expect(assignmentOfDecision(desk.db, card)).toBe(first);
});

// Verdict on PR 841: the card's line is written before the desk's row of it commits; the desk stopping between them
// left the card to its agent's first assignment. The line names the assignment that asked it.
test("a card whose owner row never committed stays with the assignment that asked it, not its agent's first", async () => {
  const { desk } = setup();
  const id = standing(desk);
  const second = openAssignment(desk, id, { openedBy: "owner" });
  const s = assignmentOf(desk.db, second);
  if (!s) {
    throw new Error("no second assignment");
  }
  await pastFirstDecision(desk, s);
  const asked = await askDecision(desk, s, {
    ask: "Decide it",
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + DAY),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: go on?",
    recommended: "yes",
    title: "a test",
  });
  desk.db.run("delete from decision_owner where decision_id = ?", [asked.id]);
  const card = agentQuestionsNow().find((d) => d.id === asked.id);
  expect(card?.assignment).toBe(second);
  expect(assignmentOfDecision(desk.db, card ?? { id: "" })).toBe(second);
  await withdrawOpenDecisions(desk.db, s, "test over");
});

test("a fold onto an agent leaves its own older card on its own assignment", async () => {
  const { desk } = setup();
  desk.embedder = null;
  const step = "obs_00000000f061";
  await withBook(
    [toDo(step, "I'll book the piano tuner")],
    { id: "matter_00000000f061", steps: [step] },
    async () => {
      // Moving an older matter assignment onto an agent leaves its own older card on its own assignment.
      const old = register(desk, {
        brief: "Test brief: the piano",
        matter: step,
        runtime: "fake",
      });
      advance(MIN);
      const worker = standing(desk);
      const own = openAssignments(desk.db).find((s) => s.agent_id === worker);
      const onOld = openAssignments(desk.db).find((s) => s.agent_id === old);
      if (!(own && onOld)) {
        throw new Error("no own assignment");
      }
      await pastFirstDecision(desk, own);
      const { id } = await askDecision(desk, own, {
        ask: "Decide it",
        context: "A made-up reason to ask.",
        deadline: iso(clock().getTime() + DAY),
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        question: "Test: go on?",
        recommended: "yes",
        title: "a test",
      });
      // Asked before the desk kept owners.
      desk.db.run("delete from decision_owner where decision_id = ?", [id]);
      const card = { agent: worker, id };
      expect(assignmentOfDecision(desk.db, card)).toBe(own.id);
      moveAssignment(desk.db, onOld.id, worker, agentQuestionsNow());
      endWhenIdle(desk.db, old, "ended", `moved to ${worker}`);
      expect(
        openAssignments(desk.db).filter((s) => s.agent_id === worker)
      ).toHaveLength(2);
      expect(agentOf(desk.db, old)?.status).toBe("ended");
      expect(assignmentOfDecision(desk.db, card)).toBe(own.id);
      await withdrawOpenDecisions(desk.db, own, "test over");
    }
  );
});

test("a repeated Start reports the open assignment it found by matter_id, never a newer closed one on that matter", () => {
  const { desk } = setup();
  const id = standing(desk);
  const open = openAssignment(desk, id, {
    matter: "matter_00000000b001",
    openedBy: "owner",
  });
  advance(MIN);
  const closed = openAssignment(desk, id, {
    matter: "matter_00000000b001",
    openedBy: "owner",
  });
  desk.db.run(
    "update assignment set closed_at = ?, outcome = 'test' where id = ?",
    [clock().toISOString(), closed]
  );
  desk.db.run(
    "insert into agent_change (ask, agent_id, applied_at) values ('entry_test', ?, ?)",
    [id, clock().toISOString()]
  );
  expect(
    readStartFacts(desk.db, "entry_test", {
      matter: "matter_00000000b001",
    }).assignment?.id
  ).toBe(open);
});

test("moving an assignment shows its card as asked by the new holder, and the agent it emptied is still read", async () => {
  const { desk } = setup();
  desk.embedder = null;
  const step = "obs_00000000f062";
  await withBook(
    [toDo(step, "I'll call the roofer")],
    { id: "matter_00000000f062", steps: [step] },
    async () => {
      const old = register(desk, {
        brief: "Test brief: the roof",
        matter: step,
        runtime: "fake",
      });
      const worker = standing(desk);
      const onMatter = openAssignments(desk.db).find((s) => s.agent_id === old);
      if (!onMatter) {
        throw new Error("no matter assignment");
      }
      await pastFirstDecision(desk, onMatter);
      const { id } = await askDecision(desk, onMatter, {
        ask: "Decide it",
        context: "A made-up reason to ask.",
        deadline: iso(clock().getTime() + DAY),
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        question: "Test: call them?",
        recommended: "yes",
        title: "a test",
      });
      moveAssignment(desk.db, onMatter.id, worker, agentQuestionsNow());
      endWhenIdle(desk.db, old, "ended", `moved to ${worker}`);
      expect(decisionOwnersOf(desk.db, [{ agent: old, id }])[id]).toEqual({
        assignment: onMatter.id,
        holder: worker,
      });
      expect(
        agentsNow(desk.db, clock().getTime()).find((a) => a.id === old)
      ).toMatchObject({ matterId: null, status: "ended" });
      await withdrawOpenDecisions(desk.db, { agent_id: worker }, "test over");
    }
  );
});

test("each open card is its own assignment's, so an agent holding two shows each one's on it", async () => {
  const { desk } = setup();
  const step = "obs_00000000f063";
  await withBook(
    [toDo(step, "I'll paint the fence")],
    { id: "matter_00000000f063", steps: [step] },
    async () => {
      const id = standing(desk);
      const own = openAssignments(desk.db).find((s) => s.agent_id === id);
      const other = assignmentOf(
        desk.db,
        openAssignment(desk, id, { matter: step, openedBy: "owner" })
      );
      if (!(own && other)) {
        throw new Error("no assignments");
      }
      await pastFirstDecision(desk, own);
      await pastFirstDecision(desk, other);
      const ask = (s: typeof own) =>
        askDecision(desk, s, {
          ask: "Decide it",
          context: "A made-up reason to ask.",
          deadline: iso(clock().getTime() + DAY),
          options: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
          question: "Test: go on?",
          recommended: "yes",
          title: "a test",
        });
      const a = await ask(own);
      const b = await ask(other);
      const owners = decisionOwnersOf(desk.db, [
        { agent: id, id: a.id },
        { agent: id, id: b.id },
      ]);
      expect([owners[a.id]?.assignment, owners[b.id]?.assignment]).toEqual([
        own.id,
        other.id,
      ]);
      // The matter's read shows the agent by its assignment on that matter, so its card is B's, never its own A's.
      const [onIt] = agentsOnMatter(desk.db, step, clock().getTime(), true);
      expect(onIt?.assignment).toBe(other.id);
      expect(owners[b.id]?.assignment).toBe(other.id);
      await withdrawOpenDecisions(desk.db, { agent_id: id }, "test over");
    }
  );
});

test("a folded card opens its holder's session now, or none: never a session it was asked from", () => {
  const { desk } = setup();
  const asker = standing(desk);
  const holder = standing(desk);
  const held = openAssignment(desk, holder, {
    matter: "obs_test_fold",
    openedBy: "owner",
  });
  desk.db.run(
    "insert into decision_owner (decision_id, assignment_id) values (?, ?)",
    ["dec_test_fold", held]
  );
  // The asker's session was replaced since it asked (its old link stays on its cards).
  desk.db.run("update agent set link = 'fake://asker-new' where id = ?", [
    asker,
  ]);
  const cards = [
    { agent: asker, id: "dec_test_fold" },
    { agent: asker, id: "dec_test_own" },
  ];
  const shown = () => Object.fromEntries(decisionHoldersOf(desk.db, cards));
  // The holder has no session yet: none, never the asker's.
  expect(shown()).toEqual({
    dec_test_fold: { agent: holder },
    dec_test_own: { agent: asker, session: "fake://asker-new" },
  });
  desk.db.run("update agent set link = 'fake://holder' where id = ?", [holder]);
  expect(shown().dec_test_fold).toEqual({
    agent: holder,
    session: "fake://holder",
  });
});

/** A made-up card on `subject`, asked from assignment `s`'s turn. */
const askOn = (
  desk: ReturnType<typeof setup>["desk"],
  s: Parameters<typeof askDecision>[1],
  subject: string
) =>
  askDecision(desk, s, {
    ask: "Decide it",
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + DAY),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: go on?",
    recommended: "yes",
    subject,
    title: "a test",
  });

test("a card goes on any matter its agent holds, filed under the assignment holding it; another is refused", async () => {
  const { desk } = setup();
  const [a, b, c, d] = ["a", "b", "c", "d"].map(
    (x) => `obs_00000000f0${x}${x}`
  ) as [string, string, string, string];
  await withBook(
    [
      toDo(a, "I'll tune the piano"),
      toDo(b, "I'll pay the plumber"),
      toDo(c, "I'll renew the insurance"),
      toDo(d, "I'll water the plants"),
    ],
    // Each step on its own matter: a step he owes on none is an owner step, no agent's (case owner-step-not-a-matter).
    [a, b, c, d].map((step) => ({
      id: `matter_${step.slice(4)}`,
      steps: [step],
    })),
    async () => {
      const worker = standing(desk);
      const own = openAssignments(desk.db).find((s) => s.agent_id === worker);
      const onA = assignmentOf(
        desk.db,
        openAssignment(desk, worker, { matter: a, openedBy: "owner" })
      );
      const onB = openAssignment(desk, worker, {
        matter: b,
        openedBy: "desk",
      });
      const other = standing(desk);
      const onD = assignmentOf(
        desk.db,
        openAssignment(desk, other, { matter: d, openedBy: "owner" })
      );
      if (!(own && onA && onD)) {
        throw new Error("no assignments");
      }
      // Its own assignment gets a card below; onB, the desk's, holds no plan card.
      await pastFirstDecision(desk, own);
      const ownerOf = (id: string) =>
        decisionOwnersOf(desk.db, [{ agent: worker, id }])[id]?.assignment;
      // Woken on A, asks on B's matter: filed under B.
      expect(ownerOf((await askOn(desk, onA, b)).id)).toBe(onB);
      // A matter under no project, which the worker takes: asked from its own assignment, filed under its own.
      expect(ownerOf((await askOn(desk, own, c)).id)).toBe(own.id);
      // Another agent, on a matter it neither is assigned nor takes (the worker takes it): refused.
      await expect(askOn(desk, onD, c)).rejects.toThrow(
        "is not on a matter you hold"
      );
      // Nor from its own assignment.
      const otherOwn = openAssignments(desk.db).find(
        (s) => s.agent_id === other && s.id !== onD.id
      );
      if (!otherOwn) {
        throw new Error("no own assignment");
      }
      await expect(askOn(desk, otherOwn, c)).rejects.toThrow(
        "is not on a matter you hold"
      );
      await withdrawOpenDecisions(desk.db, { agent_id: worker }, "test over");
    }
  );
});

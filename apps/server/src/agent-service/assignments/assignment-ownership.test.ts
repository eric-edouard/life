import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  agentOf,
  assignmentOf,
  assignmentOfOwnerRequest,
  openAssignments,
  readStartFacts,
  requestOwnersOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, iso, MIN } from "../../core/clock";
import { agentsNow, agentsOnMatter } from "../../host/agents/agents-now";
import { requestHoldersOf } from "../../host/owner-requests/inbox";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { startOnHisWords } from "../moves/agent-changes";
import {
  submitAgentRequest,
  withdrawOpenRequests,
} from "../owner-requests/owner-request-asks";
import { endWhenIdle, moveAssignment } from "../store/agent-service-writes";
import {
  advance,
  pastFirstRequest,
  seeding,
  setup,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { openAssignment, register } from "./assignment-writes";

// The debt verdict on PR 3 (#810, 21 Nov 2026): an agent and its assignments are not one thing. Each test is one of its
// findings, made up.

afterEach(() => {
  setSystemTime();
});

const later = () => new Date(clock().getTime() + 30 * DAY).toISOString();

/** An agent of the made-up agent service, its own listening waiting a month. */
function standing(agentService: ReturnType<typeof setup>["agentService"]) {
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [later(), id]
  );
  return id;
}

test("a start on matter A hands over only A of the stopped agent: its matter B keeps its wait, its own stays, it stays stopped", () => {
  const { agentService } = setup();
  const worker = standing(agentService);
  const a = openAssignment(agentService, worker, {
    matter: "obs_test_a",
    openedBy: "owner",
  });
  const b = openAssignment(agentService, worker, {
    matter: "obs_test_b",
    openedBy: "owner",
  });
  seeding(agentService.db).run(
    "update assignment set wait_until = ?, wait_reason = 'Test: B waits' where id = ?",
    [later(), b]
  );
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [worker]
  );
  const shop = standing(agentService);
  expect(
    startOnHisWords(
      agentService,
      { action: "start", matter: "obs_test_a" },
      "Test: A",
      {
        taker: shop,
      }
    )
  ).toEqual({ id: shop });
  expect(assignmentOf(agentService.db, a)?.outcome).toBe(`replaced by ${shop}`);
  expect(assignmentOf(agentService.db, b)).toMatchObject({
    closed_at: null,
    wait_reason: "Test: B waits",
  });
  expect(agentOf(agentService.db, worker)?.status).toBe("stopped");
});

test("an agent's 51st open assignment is read and woken like its first", async () => {
  const { agentService } = setup();
  const id = standing(agentService);
  const opened = Array.from({ length: 51 }, (_, i) =>
    openAssignment(agentService, id, {
      matter: `obs_test_${i}`,
      openedBy: "desk",
    })
  );
  const last = opened.at(-1) ?? "";
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id <> ?",
    [later(), last]
  );
  expect(openAssignments(agentService.db).map((s) => s.id)).toContain(last);
  await wakeDue(agentService);
  expect(
    agentService.db
      .query<{ assignment_id: string }, [string]>(
        "select assignment_id from turn where agent_id = ?"
      )
      .all(id)
  ).toEqual([{ assignment_id: last }]);
});

// Verdict on PR 841: the card's line is written before the agent service's row of it commits; the agent service stopping between them
// left the card to its agent's first assignment. The line names the assignment that asked it.
test("a card whose owner row never committed stays with the assignment that asked it, not its agent's first", async () => {
  const { agentService } = setup();
  const id = standing(agentService);
  const second = openAssignment(agentService, id, { openedBy: "owner" });
  const s = assignmentOf(agentService.db, second);
  if (!s) {
    throw new Error("no second assignment");
  }
  await pastFirstRequest(agentService, s);
  const asked = await submitAgentRequest(agentService, s, {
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
  seeding(agentService.db).run(
    "delete from decision_owner where decision_id = ?",
    [asked.id]
  );
  const card = agentQuestionsNow().find((d) => d.id === asked.id);
  expect(card?.assignment).toBe(second);
  expect(assignmentOfOwnerRequest(agentService.db, card ?? { id: "" })).toBe(
    second
  );
  await withdrawOpenRequests(agentService.db, s, "test over");
});

test("a fold onto an agent leaves its own older card on its own assignment", async () => {
  const { agentService } = setup();
  agentService.embedder = null;
  const step = "obs_00000000f061";
  await withBook(
    [toDo(step, "I'll book the piano tuner")],
    { id: "matter_00000000f061", steps: [step] },
    async () => {
      // Moving an older matter assignment onto an agent leaves its own older card on its own assignment.
      const old = register(agentService, {
        brief: "Test brief: the piano",
        matter: step,
        runtime: "fake",
      });
      advance(MIN);
      const worker = standing(agentService);
      const own = openAssignments(agentService.db).find(
        (s) => s.agent_id === worker
      );
      const onOld = openAssignments(agentService.db).find(
        (s) => s.agent_id === old
      );
      if (!(own && onOld)) {
        throw new Error("no own assignment");
      }
      await pastFirstRequest(agentService, own);
      const { id } = await submitAgentRequest(agentService, own, {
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
      // Asked before the agent service kept owners.
      seeding(agentService.db).run(
        "delete from decision_owner where decision_id = ?",
        [id]
      );
      const card = { agent: worker, id };
      expect(assignmentOfOwnerRequest(agentService.db, card)).toBe(own.id);
      moveAssignment(agentService.db, onOld.id, worker, agentQuestionsNow());
      endWhenIdle(agentService.db, old, "ended", `moved to ${worker}`);
      expect(
        openAssignments(agentService.db).filter((s) => s.agent_id === worker)
      ).toHaveLength(2);
      expect(agentOf(agentService.db, old)?.status).toBe("ended");
      expect(assignmentOfOwnerRequest(agentService.db, card)).toBe(own.id);
      await withdrawOpenRequests(agentService.db, own, "test over");
    }
  );
});

test("a repeated Start reports the open assignment it found by matter_id, never a newer closed one on that matter", () => {
  const { agentService } = setup();
  const id = standing(agentService);
  const open = openAssignment(agentService, id, {
    matter: "matter_00000000b001",
    openedBy: "owner",
  });
  advance(MIN);
  const closed = openAssignment(agentService, id, {
    matter: "matter_00000000b001",
    openedBy: "owner",
  });
  seeding(agentService.db).run(
    "update assignment set closed_at = ?, outcome = 'test' where id = ?",
    [clock().toISOString(), closed]
  );
  seeding(agentService.db).run(
    "insert into agent_change (ask, agent_id, applied_at) values ('entry_test', ?, ?)",
    [id, clock().toISOString()]
  );
  expect(
    readStartFacts(agentService.db, "entry_test", {
      matter: "matter_00000000b001",
    }).assignment?.id
  ).toBe(open);
});

test("moving an assignment shows its card as asked by the new holder, and the agent it emptied is still read", async () => {
  const { agentService } = setup();
  agentService.embedder = null;
  const step = "obs_00000000f062";
  await withBook(
    [toDo(step, "I'll call the roofer")],
    { id: "matter_00000000f062", steps: [step] },
    async () => {
      const old = register(agentService, {
        brief: "Test brief: the roof",
        matter: step,
        runtime: "fake",
      });
      const worker = standing(agentService);
      const onMatter = openAssignments(agentService.db).find(
        (s) => s.agent_id === old
      );
      if (!onMatter) {
        throw new Error("no matter assignment");
      }
      await pastFirstRequest(agentService, onMatter);
      const { id } = await submitAgentRequest(agentService, onMatter, {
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
      moveAssignment(agentService.db, onMatter.id, worker, agentQuestionsNow());
      endWhenIdle(agentService.db, old, "ended", `moved to ${worker}`);
      expect(
        requestOwnersOf(agentService.db, [{ agent: old, id }])[id]
      ).toEqual({
        assignment: onMatter.id,
        holder: worker,
      });
      expect(
        agentsNow(agentService.db, clock().getTime()).find((a) => a.id === old)
      ).toMatchObject({ matterId: null, status: "ended" });
      await withdrawOpenRequests(
        agentService.db,
        { agent_id: worker },
        "test over"
      );
    }
  );
});

test("each open card is its own assignment's, so an agent holding two shows each one's on it", async () => {
  const { agentService } = setup();
  const step = "obs_00000000f063";
  await withBook(
    [toDo(step, "I'll paint the fence")],
    { id: "matter_00000000f063", steps: [step] },
    async () => {
      const id = standing(agentService);
      const own = openAssignments(agentService.db).find(
        (s) => s.agent_id === id
      );
      const other = assignmentOf(
        agentService.db,
        openAssignment(agentService, id, { matter: step, openedBy: "owner" })
      );
      if (!(own && other)) {
        throw new Error("no assignments");
      }
      await pastFirstRequest(agentService, own);
      await pastFirstRequest(agentService, other);
      const ask = (s: typeof own) =>
        submitAgentRequest(agentService, s, {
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
      const owners = requestOwnersOf(agentService.db, [
        { agent: id, id: a.id },
        { agent: id, id: b.id },
      ]);
      expect([owners[a.id]?.assignment, owners[b.id]?.assignment]).toEqual([
        own.id,
        other.id,
      ]);
      // The matter's read shows the agent by its assignment on that matter, so its card is B's, never its own A's.
      const [onIt] = agentsOnMatter(
        agentService.db,
        step,
        clock().getTime(),
        true
      );
      expect(onIt?.assignment).toBe(other.id);
      expect(owners[b.id]?.assignment).toBe(other.id);
      await withdrawOpenRequests(
        agentService.db,
        { agent_id: id },
        "test over"
      );
    }
  );
});

test("a folded card opens its holder's session now, or none: never a session it was asked from", () => {
  const { agentService } = setup();
  const asker = standing(agentService);
  const holder = standing(agentService);
  const held = openAssignment(agentService, holder, {
    matter: "obs_test_fold",
    openedBy: "owner",
  });
  seeding(agentService.db).run(
    "insert into decision_owner (decision_id, assignment_id) values (?, ?)",
    ["dec_test_fold", held]
  );
  // The asker's session was replaced since it asked (its old link stays on its cards).
  seeding(agentService.db).run(
    "update agent set link = 'fake://asker-new' where id = ?",
    [asker]
  );
  const cards = [
    { agent: asker, id: "dec_test_fold" },
    { agent: asker, id: "dec_test_own" },
  ];
  const shown = () =>
    Object.fromEntries(requestHoldersOf(agentService.db, cards));
  // The holder has no session yet: none, never the asker's.
  expect(shown()).toEqual({
    dec_test_fold: { agent: holder },
    dec_test_own: { agent: asker, session: "fake://asker-new" },
  });
  seeding(agentService.db).run(
    "update agent set link = 'fake://holder' where id = ?",
    [holder]
  );
  expect(shown().dec_test_fold).toEqual({
    agent: holder,
    session: "fake://holder",
  });
});

/** A made-up card on `subject`, asked from assignment `s`'s turn. */
const askOn = (
  agentService: ReturnType<typeof setup>["agentService"],
  s: Parameters<typeof submitAgentRequest>[1],
  subject: string
) =>
  submitAgentRequest(agentService, s, {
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
  const { agentService } = setup();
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
      const worker = standing(agentService);
      const own = openAssignments(agentService.db).find(
        (s) => s.agent_id === worker
      );
      const onA = assignmentOf(
        agentService.db,
        openAssignment(agentService, worker, { matter: a, openedBy: "owner" })
      );
      const onB = openAssignment(agentService, worker, {
        matter: b,
        openedBy: "desk",
      });
      const other = standing(agentService);
      const onD = assignmentOf(
        agentService.db,
        openAssignment(agentService, other, { matter: d, openedBy: "owner" })
      );
      if (!(own && onA && onD)) {
        throw new Error("no assignments");
      }
      // Its own assignment gets a card below; onB, the agent service's, holds no plan card.
      await pastFirstRequest(agentService, own);
      const ownerOf = (id: string) =>
        requestOwnersOf(agentService.db, [{ agent: worker, id }])[id]
          ?.assignment;
      // Woken on A, asks on B's matter: filed under B.
      expect(ownerOf((await askOn(agentService, onA, b)).id)).toBe(onB);
      // A matter under no project, which the worker takes: asked from its own assignment, filed under its own.
      expect(ownerOf((await askOn(agentService, own, c)).id)).toBe(own.id);
      // Another agent, on a matter it neither is assigned nor takes (the worker takes it): refused.
      await expect(askOn(agentService, onD, c)).rejects.toThrow(
        "is not on a matter you hold"
      );
      // Nor from its own assignment.
      const otherOwn = openAssignments(agentService.db).find(
        (s) => s.agent_id === other && s.id !== onD.id
      );
      if (!otherOwn) {
        throw new Error("no own assignment");
      }
      await expect(askOn(agentService, otherOwn, c)).rejects.toThrow(
        "is not on a matter you hold"
      );
      await withdrawOpenRequests(
        agentService.db,
        { agent_id: worker },
        "test over"
      );
    }
  );
});

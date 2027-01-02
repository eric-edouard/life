import { afterEach, expect, test as it, setSystemTime } from "bun:test";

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
import { requestHoldersOf } from "../../host/open-requests/open-requests";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { startOnHisWords } from "../moves/agent-changes";
import {
  submitAgentRequest,
  withdrawOpenRequests,
} from "../owner-requests/owner-request-asks";
import { endWhenIdle, moveAssignment } from "../store/assignment-store-writes";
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

const THIRTY_DAYS = 30;
const OBS_PREFIX_LEN = 4;

const later = () =>
  new Date(clock().getTime() + THIRTY_DAYS * DAY).toISOString();

/** An agent of the made-up agent service, its own listening waiting a month. */
function standing(agentService: ReturnType<typeof setup>["agentService"]) {
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [later(), id]
  );
  return id;
}

it("a start on matter A hands over only A of the stopped agent: its matter B keeps its wait, its own stays, it stays stopped", () => {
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

it("an agent's 51st open assignment is read and woken like its first", async () => {
  const { agentService } = setup();
  const id = standing(agentService);
  const opened = Array.from({ length: 51 }, (_, i) =>
    openAssignment(agentService, id, {
      matter: `obs_test_${i}`,
      openedBy: "agent_service",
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
it("a card whose owner row never committed stays with the assignment that asked it, not its agent's first", async () => {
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
    push: "none",
    recommended: "yes",
    title: "a test",
  });
  const card = agentQuestionsNow().find((d) => d.id === asked.id);
  expect(card?.assignment).toBe(second);
  expect(assignmentOfOwnerRequest(agentService.db, card ?? { id: "" })).toBe(
    second
  );
  await withdrawOpenRequests(agentService.db, s, "test over");
});

it("a fold onto an agent leaves its own older card on its own assignment", async () => {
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
        push: "none",
        recommended: "yes",
        title: "a test",
      });
      const card = agentQuestionsNow().find((d) => d.id === id) ?? {
        agent: worker,
        id,
      };
      expect(assignmentOfOwnerRequest(agentService.db, card)).toBe(own.id);
      moveAssignment(agentService.db, onOld.id, worker);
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

it("a repeated Start reports the open assignment it found by matter_id, never a newer closed one on that matter", () => {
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

it("moving an assignment shows its card as asked by the new holder, and the agent it emptied is still read", async () => {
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
        push: "none",
        recommended: "yes",
        title: "a test",
      });
      moveAssignment(agentService.db, onMatter.id, worker);
      endWhenIdle(agentService.db, old, "ended", `moved to ${worker}`);
      const movedCard = agentQuestionsNow().find((d) => d.id === id) ?? {
        agent: old,
        id,
      };
      expect(requestOwnersOf(agentService.db, [movedCard])[id]).toEqual({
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

const askSimpleCard = (
  agentService: ReturnType<typeof setup>["agentService"],
  s: Parameters<typeof submitAgentRequest>[1]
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
    push: "none",
    recommended: "yes",
    title: "a test",
  });

it("each open card is its own assignment's, so an agent holding two shows each one's on it", async () => {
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
      const a = await askSimpleCard(agentService, own);
      const b = await askSimpleCard(agentService, other);
      const saved = agentQuestionsNow().filter(
        (d) => d.id === a.id || d.id === b.id
      );
      const owners = requestOwnersOf(agentService.db, saved);
      expect([owners[a.id]?.assignment, owners[b.id]?.assignment]).toEqual([
        own.id,
        other.id,
      ]);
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

it("a folded card opens its holder's session now, or none: never a session it was asked from", () => {
  const { agentService } = setup();
  const asker = standing(agentService);
  const holder = standing(agentService);
  const held = openAssignment(agentService, holder, {
    matter: "obs_test_fold",
    openedBy: "owner",
  });
  // The asker's session was replaced since it asked (its old link stays on its cards).
  seeding(agentService.db).run(
    "update agent set link = 'fake://asker-new' where id = ?",
    [asker]
  );
  const cards = [
    { agent: asker, assignment: held, id: "dec_test_fold" },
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
    push: "none",
    recommended: "yes",
    subject,
    title: "a test",
  });

const setupMultiMatterWorkers = (
  agentService: ReturnType<typeof setup>["agentService"],
  [a, b, d]: [string, string, string]
) => {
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
    openedBy: "agent_service",
  });
  const other = standing(agentService);
  const onD = assignmentOf(
    agentService.db,
    openAssignment(agentService, other, { matter: d, openedBy: "owner" })
  );
  const otherOwn = openAssignments(agentService.db).find(
    (s) => s.agent_id === other && s.id !== onD?.id
  );
  if (!(own && onA && onD && otherOwn)) {
    throw new Error("no assignments");
  }
  return { onA, onB, onD, otherOwn, own, worker };
};

it("a card goes on any matter its agent holds, filed under the assignment holding it; another is refused", async () => {
  const { agentService } = setup();
  const [a, b, c, d] = [
    "obs_00000000f0aa",
    "obs_00000000f0bb",
    "obs_00000000f0cc",
    "obs_00000000f0dd",
  ] as const;
  await withBook(
    [
      toDo(a, "I'll tune the piano"),
      toDo(b, "I'll pay the plumber"),
      toDo(c, "I'll renew the insurance"),
      toDo(d, "I'll water the plants"),
    ],
    [a, b, c, d].map((step) => ({
      id: `matter_${step.slice(OBS_PREFIX_LEN)}`,
      steps: [step],
    })),
    async () => {
      const { onA, onB, onD, otherOwn, own, worker } = setupMultiMatterWorkers(
        agentService,
        [a, b, d]
      );
      await pastFirstRequest(agentService, own);
      const ownerOf = (cardId: string) => {
        const card = agentQuestionsNow().find((item) => item.id === cardId);
        return card
          ? requestOwnersOf(agentService.db, [card])[cardId]?.assignment
          : undefined;
      };
      expect(ownerOf((await askOn(agentService, onA, b)).id)).toBe(onB);
      expect(ownerOf((await askOn(agentService, own, c)).id)).toBe(own.id);
      await expect(askOn(agentService, onD, c)).rejects.toThrow(
        "is not on a matter you hold"
      );
      // Nobody holds c: another agent's own assignment may ask on it; a matter held by `worker` stays refused.
      expect(ownerOf((await askOn(agentService, otherOwn, c)).id)).toBe(
        otherOwn.id
      );
      await expect(askOn(agentService, otherOwn, a)).rejects.toThrow(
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

import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOfOwnerRequest } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { recordInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { register } from "../assignments/assignment-writes";
import { askDecision } from "../owner-requests/owner-request-asks";
import {
  ahead,
  decisionFields,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-desk";
import { openIntentions } from "./assign-next-matters";

// His standing intentions open their assignment (`openIntentions`), over a fake runtime and made-up people.

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  setSystemTime();
});

test("his standing intention opens one assignment of the worker, anchored on it, once; it closes when the intention is replaced", async () => {
  const t = setup();
  t.desk.runtimes = { claude: t.fake.runtime };
  const worker = register(t.desk, {
    brief: "Test: a worker",
    folder: t.dir,
    runtime: "claude",
  });
  const said = "remind me to call Test Ana on her birthday";
  const i = recordInstruction({
    effect: "intention",
    said,
    scope: "person:test-ana",
    text: "Call Test Ana on her birthday",
  });
  const intentions = () =>
    t.desk.db
      .query<
        {
          agent_id: string;
          closed_at: string | null;
          opened_by: string;
          said: string;
        },
        [string]
      >(
        "select s.agent_id, s.closed_at, s.opened_by, s.said from assignment s join anchor n on n.assignment_id = s.id where n.step = ?"
      )
      .all(i.id);
  await openIntentions(t.desk);
  await openIntentions(t.desk);
  expect(intentions()).toEqual([
    { agent_id: worker, closed_at: null, opened_by: "owner", said },
  ]);
  recordInstruction({
    replaces: i.id,
    said,
    scope: "person:test-ana",
    text: "Nothing more about Test Ana's birthday",
  });
  await openIntentions(t.desk);
  expect(intentions()[0]?.closed_at).not.toBeNull();
  await openIntentions(t.desk);
  expect(intentions()).toHaveLength(1);
});

test("an intention's card is its assignment's by decision_owner, on the matter holding its intention, and adds no anchor", async () => {
  const t = setup();
  t.desk.runtimes = { claude: t.fake.runtime };
  register(t.desk, {
    brief: "Test: a worker",
    folder: t.dir,
    runtime: "claude",
  });
  const i = recordInstruction({
    effect: "intention",
    said: "remind me to call Test Ana on her birthday",
    scope: "person:test-ana",
    text: "Call Test Ana on her birthday",
  });
  await openIntentions(t.desk);
  const s = t.desk.db
    .query<AssignmentRow, [string]>(
      "select s.* from assignment s join anchor n on n.assignment_id = s.id where n.step = ?"
    )
    .get(i.id);
  if (!s) {
    throw new Error("no intention assignment");
  }
  // A made-up matter holds the intention as a step: the card rides on it.
  const { id } = await withMatters([matterView("mat_birthday", [i.id])], () =>
    askDecision(t.desk, s, {
      ...decisionFields("yes"),
      context: "A made-up card.",
      deadline: ahead(DAY),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Call her now?",
      title: "a test card",
    })
  );
  expect(assignmentOfOwnerRequest(t.desk.db, { agent: s.agent_id, id })).toBe(
    s.id
  );
  expect(agentQuestionsNow().find((d) => d.id === id)).toMatchObject({
    matter: "mat_birthday",
  });
  expect(
    t.desk.db.query("select step from anchor where assignment_id = ?").all(s.id)
  ).toEqual([{ step: i.id }]);
});

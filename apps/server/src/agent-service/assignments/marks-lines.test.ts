import { beforeEach, expect, test as it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { rateSubmittedRequest } from "../../memory/owner-requests/owner-request-after-answer";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import { marksLinesOf } from "./packet-records";

// His marks on an agent's cards reach its next turn. Made-up card and agent.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const at = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

it("his mark on an assignment's card reaches its next turn once, and a mark taken back says so", async () => {
  const db = openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-marks-")), "d.sqlite")
  );
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_a', 'agt_0123456789ab', ?, 'owner', ?)",
    [NOW.toISOString(), at(48).toISOString()]
  );
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day for the plumber",
      context: "A made-up reason to ask.",
      deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: "Which day suits you?",
      recommended: "tue",
      title: "Book the plumber",
    },
    NOW,
    undefined,
    {
      claim: (_on, _matter, _id, _merging, write) =>
        write({ assignment: "asg_a" }),
    }
  );
  await answerSubmittedRequest(id, ["tue"], undefined, {
    now: NOW,
    via: "connector",
  });
  const turn = (n: number, ended: Date) =>
    seeding(db).run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at) values (?, 'agt_0123456789ab', 'asg_a', 'test', ?, ?)",
      [n, ended.toISOString(), ended.toISOString()]
    );
  const s = { agent_id: "agt_0123456789ab", id: "asg_a" } as AssignmentRow;
  turn(1, at(1));
  rateSubmittedRequest(id, "bad", at(2));
  const line = `His mark on your card ${id} ("Which day suits you?")`;
  expect(marksLinesOf(db, s, 2)).toEqual([asDataOf("marks", `${line}: bad.`)]);
  turn(2, at(3));
  expect(marksLinesOf(db, s, 3)).toEqual([]);
  rateSubmittedRequest(id, null, at(4));
  expect(marksLinesOf(db, s, 3)).toEqual([
    asDataOf("marks", `${line}: taken back.`),
  ]);
});

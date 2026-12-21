import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as agentServiceRead from "../../agent-service-reads/agent-service-read";
import { HOUR, iso } from "../../core/clock";
import { SENT_BACK } from "../../events/events";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import { checkPendingOwnerRequests } from "./gate";

// Regression case: agent-service-gate-send-back-crash (a crash after recordDelivered(send_back) and before queuing SENT_BACK permanently dropped the agent's wake).
test("agent-service-gate-send-back-crash: top-of-tick reconcile queues SENT_BACK once from a crashed send_back card on disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-gate-crash-"));
  const agentService = {
    db: openAgentServiceStore(join(dir, "d.sqlite")),
    runtimes: {},
  };
  const tickTime = new Date("2026-12-05T09:00:00.000Z");
  try {
    setSystemTime(tickTime);
    const agentId = "agt_000000000001";
    const assignmentId = "asg_000000000001";
    seeding(agentService.db).run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, ?, ?, ?, ?, ?)",
      [agentId, "brief", "fake", dir, "active", tickTime.toISOString()]
    );
    seeding(agentService.db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values (?, ?, ?, ?, ?)",
      [
        assignmentId,
        agentId,
        tickTime.toISOString(),
        "owner",
        iso(tickTime.getTime() + HOUR),
      ]
    );
    const card = await submitOwnerRequest("agent_service", {
      agent: agentId,
      ask: "Send a note",
      context: "A made-up reason to ask.",
      deadline: iso(tickTime.getTime() + 48 * HOUR),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Send it?",
      recommended: "yes",
      title: "Send a note",
    });
    // Crash state on disk: delivered(send_back) is persisted in OWNER_REQUESTS, but no SENT_BACK row exists in the agent service store.
    recordDelivered(
      card.id,
      { note: "Add the source.", rules: ["send back"], verdict: "send_back" },
      tickTime
    );
    expect(
      agentServiceRead.queuedEvents(agentService.db, assignmentId)
    ).toEqual([]);

    await checkPendingOwnerRequests(agentService, tickTime);
    const afterFirst = agentServiceRead.queuedEvents(
      agentService.db,
      assignmentId
    );
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({
      event_id: `${card.id}.decision.sent_back`,
      name: SENT_BACK,
    });

    // A second tick is a no-op: never double-queues SENT_BACK.
    await checkPendingOwnerRequests(agentService, tickTime);
    expect(
      agentServiceRead.queuedEvents(agentService.db, assignmentId)
    ).toHaveLength(1);
  } finally {
    setSystemTime();
    agentService.db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

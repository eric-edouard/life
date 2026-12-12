import { expect, test as it } from "bun:test";
import {
  agentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { MAIN_QUESTION } from "../../events/events";
import { openAssignment, register } from "../assignments/assignment-writes";
import { sessionAgentFor, sessionSpeedOf } from "../assignments/session-agent";
import { recordHandedWork } from "../store/agent-service-writes";
import { setup } from "../test-support/test-agent-service";

it("sessionSpeedOf picks fast for interactive starts, cheap for background starts, and stays sticky across a session's lifetime", () => {
  const { agentService, seed } = setup();
  const main = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const mainRow = agentOf(agentService.db, main);
  if (!mainRow) {
    throw new Error("Test: no main agent");
  }
  expect(sessionAgentFor(agentService.db, mainRow).routeSpeed).toBe("fast");
  expect(sessionSpeedOf(agentService.db, mainRow, { session: null })).toBe(
    "fast"
  );

  const ownerAgent = register(agentService, {
    brief: "User task",
    runtime: "fake",
  });
  const ownerRow = agentOf(agentService.db, ownerAgent);
  const ownerAsg = currentAssignmentOf(agentService.db, ownerAgent)?.id ?? "";
  if (!ownerRow) {
    throw new Error("Test: no owner agent");
  }
  expect(
    sessionSpeedOf(agentService.db, ownerRow, {
      assignmentId: ownerAsg,
      cause: "deadline",
      session: null,
    })
  ).toBe("fast");
  seed.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'ses_fast', 'deadline', '2026-12-01T10:00:00Z')",
    [ownerAgent, ownerAsg]
  );
  const agentServiceAsg = openAssignment(agentService, ownerAgent, {
    matter: "obs_bg",
    openedBy: "desk",
  });
  expect(
    sessionSpeedOf(agentService.db, ownerRow, {
      assignmentId: agentServiceAsg,
      cause: "event",
      session: "ses_fast",
    })
  ).toBe("fast");

  const worker = register(agentService, { brief: "Worker", runtime: "fake" });
  const workerRow = agentOf(agentService.db, worker);
  const workerAsg = openAssignment(agentService, worker, {
    matter: "obs_bg_worker",
    openedBy: "desk",
  });
  if (!workerRow) {
    throw new Error("Test: no worker");
  }
  expect(
    sessionSpeedOf(agentService.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:00:00Z",
      cause: "event",
      session: null,
    })
  ).toBe("cheap");
  seed.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'ses_bg', 'event', '2026-12-01T10:00:00Z')",
    [worker, workerAsg]
  );
  recordHandedWork(
    agentService.db,
    1,
    workerAsg,
    "other",
    "2026-12-01T10:05:00Z"
  );
  expect(
    sessionSpeedOf(agentService.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "answer",
      session: "ses_bg",
    })
  ).toBe("cheap");
  expect(
    sessionSpeedOf(agentService.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "deadline",
      session: null,
    })
  ).toBe("fast");
  expect(
    sessionSpeedOf(agentService.db, workerRow, {
      assignmentId: agentServiceAsg,
      cause: MAIN_QUESTION,
      session: null,
    })
  ).toBe("fast");
});

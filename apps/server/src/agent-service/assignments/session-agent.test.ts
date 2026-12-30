import { Database } from "bun:sqlite";
import { expect, onTestFinished, test } from "bun:test";
import { rm } from "node:fs/promises";

import { agentLabelOf } from "../../agent-service-reads/agent-label";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { agentsNow } from "../../host/agents/agents-now";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import {
  readAssignmentMatters,
  sessionAgentFor,
  sessionTitleOf,
} from "./session-agent";

// A session's title in the owner's T3 app (the runtime adds "Life · "): a worker's names the matter its turn is on.
// Made-up agents and matters.

test("a worker's title names its turn's matter and its day; the main session keeps its own", () => {
  const worker = {
    brief: "You are one of Owner's agents: you take Owner's asks of Life.",
    created_at: "2026-12-10T10:00:00.000Z",
    name: null,
    role: null,
  };
  const named = { ...worker, name: "Test coder" };
  expect(sessionTitleOf(worker)).toBe("Worker · since 10 Dec");
  expect(sessionTitleOf(worker, "Book a table for two")).toBe(
    "Book a table for two · since 10 Dec"
  );
  expect(sessionTitleOf(named)).toBe("Test coder · since 10 Dec");
  expect(sessionTitleOf(named, "Fix the sink")).toBe(
    "Test coder · Fix the sink · since 10 Dec"
  );
  expect(sessionTitleOf(worker, "")).toBe("Worker · since 10 Dec");
  // No name and no matter: its brief's first line, as the owner's list shows it.
  const asked = {
    ...worker,
    brief: `Find a plumber ${"who can come ".repeat(9)}\nmore`,
  };
  expect(sessionTitleOf(asked)).toBe(agentLabelOf(asked, undefined, 0));
  expect(sessionTitleOf(asked)).toBe(
    "Find a plumber who can come who can come who can come who c… · since 10 Dec"
  );
  expect(sessionTitleOf({ ...worker, role: "main" }, "Fix the sink")).toBe(
    "Ask Life"
  );
});

test("the matter's title comes from Life's matter record by the assignment's matter; none without one, and a failed read is none", () => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, wait_until) values ('asg_m', 'agt_w', '2026-12-18T00:00:00Z', 'owner', 'mat_1', null), ('asg_n', 'agt_w', '2026-12-18T00:00:00Z', 'owner', null, '2026-12-19T00:00:00Z')"
  );
  const titles: Record<string, string> = { mat_1: "Fix  the\nsink" };
  const read = (id: string) => titles[id];
  expect(readAssignmentMatters(db, "asg_m", read)).toBe("Fix the sink");
  expect(readAssignmentMatters(db, "asg_n", read)).toBeUndefined();
  expect(readAssignmentMatters(db, undefined, read)).toBeUndefined();
  expect(readAssignmentMatters(db, "asg_m", () => "x".repeat(200))).toBe(
    `${"x".repeat(59)}…`
  );
  expect(
    readAssignmentMatters(db, "asg_m", () => {
      throw new Error("the matter index is busy");
    })
  ).toBeUndefined();
  // The count of the other matters fails (its `opened_at` order is gone): no title, and the turn still starts.
  db.run("alter table assignment rename column opened_at to opened_at_gone");
  expect(readAssignmentMatters(db, "asg_m", read)).toBeUndefined();
});

test("a nameless worker holding several matters reads the same in the owner's list and on its session, closed ones uncounted", () => {
  onTestFinished(() => rm(MATTER_LOG, { force: true }));
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  const at = "2026-12-10T10:00:00.000Z";
  db.run(
    "insert into agent (id, brief, runtime, folder, status, created_at) values ('agt_w', 'You are one of Owner''s agents: you take asks.', 'codex', '/tmp/made-up', 'active', ?)",
    [at]
  );
  for (const [i, goal] of [
    "Fix the sink",
    "Book a table",
    "Buy a lamp",
  ].entries()) {
    const matterId = `matter_00000000f50${i}`;
    appendMatterEvent({
      at,
      by: "owner",
      goal,
      kind: "opened",
      matterId,
      origin: "ask",
      people: [],
      primary: { at, ref: `msg:whatsapp|${matterId}` },
      projects: [],
    });
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, closed_at) values (?, 'agt_w', ?, 'owner', ?, ?)",
      [`asg_${i}`, `2026-12-1${i}T10:00:00.000Z`, matterId, i === 2 ? at : null]
    );
  }
  const worker = agentOf(db, "agt_w");
  if (!worker) {
    throw new Error("the worker is stored");
  }
  const { title } = sessionAgentFor(db, worker, {
    assignmentId: "asg_0",
    session: null,
  });
  expect(title).toBe("Fix the sink +1 · since 10 Dec");
  expect(agentsNow(db, Date.parse(at))[0]?.title).toBe(title);
});

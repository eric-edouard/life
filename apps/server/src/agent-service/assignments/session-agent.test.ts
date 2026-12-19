import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { readAssignmentMatterTitle, sessionTitleOf } from "./session-agent";

// A session's title in the owner's T3 app (the runtime adds "Life · "): a worker's names the matter its turn is on.
// Made-up agents and matters.

test("a worker's title names its turn's matter, else the worker alone; the main session keeps its own", () => {
  const worker = { name: null, role: null };
  expect(sessionTitleOf(worker)).toBe("Worker");
  expect(sessionTitleOf(worker, "Book a  table\nfor two")).toBe(
    "Worker · Book a table for two"
  );
  expect(sessionTitleOf({ name: "Test coder", role: null })).toBe("Test coder");
  expect(
    sessionTitleOf({ name: "Test coder", role: null }, "Fix the sink")
  ).toBe("Test coder · Fix the sink");
  expect(sessionTitleOf(worker, "   ")).toBe("Worker");
  const long = sessionTitleOf(worker, "x".repeat(200));
  expect(long).toBe(`Worker · ${"x".repeat(59)}…`);
  expect(sessionTitleOf({ name: null, role: "main" }, "Fix the sink")).toBe(
    "Ask Life"
  );
});

test("the matter's title comes from Life's matter record by the assignment's matter; none without one, and a failed read is none", () => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, wait_until) values ('asg_m', 'agt_w', '2026-12-18T00:00:00Z', 'owner', 'mat_1', null), ('asg_n', 'agt_w', '2026-12-18T00:00:00Z', 'owner', null, '2026-12-19T00:00:00Z')"
  );
  const titles: Record<string, string> = { mat_1: "Fix the sink" };
  const read = (id: string) => titles[id];
  expect(readAssignmentMatterTitle(db, "asg_m", read)).toBe("Fix the sink");
  expect(readAssignmentMatterTitle(db, "asg_n", read)).toBeUndefined();
  expect(readAssignmentMatterTitle(db, undefined, read)).toBeUndefined();
  expect(
    readAssignmentMatterTitle(db, "asg_m", () => {
      throw new Error("the matter index is busy");
    })
  ).toBeUndefined();
});

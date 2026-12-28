import { expect, test } from "bun:test";

import { agentLabelOf } from "./agent-label";

// How the owner's lists name an agent. Made-up agents and matters.

test("a nameless worker is labelled by what it holds now and its day; a name or a role stands", () => {
  const worker = {
    brief: "You are one of Owner's agents: you take Owner's asks of Life.",
    created_at: "2026-12-10T10:00:00.000Z",
    name: null,
    role: null,
  };
  expect(agentLabelOf(worker, "Fix the sink", 0)).toBe(
    "Fix the sink · since 10 Dec"
  );
  expect(agentLabelOf(worker, "Fix the sink", 2)).toBe(
    "Fix the sink +2 · since 10 Dec"
  );
  expect(agentLabelOf(worker, undefined, 0)).toBe("Worker · since 10 Dec");
  expect(agentLabelOf({ ...worker, name: "Travel" }, "Fix the sink", 2)).toBe(
    "Travel · since 10 Dec"
  );
  expect(agentLabelOf({ ...worker, role: "main" }, undefined, 0)).toBe(
    "Ask Life"
  );
});

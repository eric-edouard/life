import { expect, test as it } from "bun:test";
import { readFileSync } from "node:fs";

import { clock, DAY } from "../../core/clock";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { projectMatterLog } from "../../test-data/test-matters";
import { on, setup } from "../test-support/test-agent-service";
import {
  clearWatchOf,
  endAssignment,
  register,
  setAssignmentWakeConditions,
} from "./assignment-writes";

// #2662: a matter watch clears when its worker's wait has no message or payment trigger, and when its assignment ends.

const watchOf = (id: string) =>
  projectMatterLog().matters.find((m) => m.id === id)?.watch;
const linesOf = (id: string) =>
  readFileSync(MATTER_LOG, "utf8")
    .split("\n")
    .filter((l) => l.includes(id)).length;

it("agent-service-matter-watch-clears: a time-only wait is preserved, cancel clears the watch, and ending a session keeps durable watches", async () => {
  const { agentService: service, dir } = setup();
  const matterId = "matter_00000000d662";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Get the plumber's quote",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:whatsapp|open-d662" },
    projects: [],
  });
  const id = register(service, {
    brief: "Test brief: the plumber's quote",
    folder: dir,
    matter: matterId,
    runtime: "fake",
  });
  const until = new Date(clock().getTime() + DAY).toISOString();
  const messageWait = {
    events: [{ chat: "chat-plumber", from_me: false }],
    reason: "The plumber's quote",
    until,
  };
  await setAssignmentWakeConditions(service, on(service, id), messageWait);
  expect(watchOf(matterId)?.triggers).toEqual([
    { chat: "chat-plumber", from_me: false },
  ]);

  await setAssignmentWakeConditions(service, on(service, id), {
    events: [],
    fallbackReason: "Only time can tell if the quote arrives",
    reason: "Later",
    until,
  });
  expect(watchOf(matterId)).toMatchObject({
    expects: "Later",
    fallbackReason: "Only time can tell if the quote arrives",
    triggers: [],
    until,
  });

  await setAssignmentWakeConditions(service, on(service, id), {
    cancel: true,
    events: [],
    reason: "Cancel watch",
    until,
  });
  expect(watchOf(matterId)).toBeUndefined();
  // A second cancel on a matter with no watch writes no line.
  const lines = linesOf(matterId);
  await setAssignmentWakeConditions(service, on(service, id), {
    cancel: true,
    events: [],
    reason: "Cancel watch",
    until,
  });
  expect(linesOf(matterId)).toBe(lines);

  await setAssignmentWakeConditions(service, on(service, id), messageWait);
  expect(watchOf(matterId)).toBeDefined();
  // While an open assignment still works the matter, clearWatchOf(matterId, db) keeps the watch.
  clearWatchOf(matterId, service.db);
  expect(watchOf(matterId)).toBeDefined();
  await endAssignment(service, on(service, id), "done");
  // Ending a session releases compute without wiping the Matter's durable watch.
  expect(watchOf(matterId)).toBeDefined();
  // Once no open assignment works the matter, clearWatchOf(matterId, db) clears it.
  clearWatchOf(matterId, service.db);
  expect(watchOf(matterId)).toBeUndefined();
});

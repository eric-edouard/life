import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clock, DAY } from "../../core/clock";
import { projectMatterLog } from "../../memory/matters/matter-events";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { on, setup } from "../test-support/test-agent-service";
import { endAssignment, register, setWait } from "./assignment-writes";

// #2662: a matter watch clears when its worker's wait has no message or payment trigger, and when its assignment ends.

const watchOf = (id: string) =>
  projectMatterLog().matters.find((m) => m.id === id)?.watch;
const linesOf = (id: string) =>
  readFileSync(MATTER_LOG, "utf8")
    .split("\n")
    .filter((l) => l.includes(id)).length;

test("desk-matter-watch-clears: a time-only wait and a finish clear the matter's watch; a stale carry cannot put it back", async () => {
  const { agentService, dir } = setup();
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
  const agent = register(agentService, {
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
  await setWait(agentService, on(agentService, agent), messageWait);
  expect(watchOf(matterId)?.triggers).toEqual([
    { chat: "chat-plumber", from_me: false },
  ]);

  await setWait(agentService, on(agentService, agent), {
    events: [],
    reason: "Later",
    until,
  });
  expect(watchOf(matterId)).toBeUndefined();
  // A clear on a matter with no watch writes no line.
  const lines = linesOf(matterId);
  await setWait(agentService, on(agentService, agent), {
    events: [],
    reason: "Later",
    until,
  });
  expect(linesOf(matterId)).toBe(lines);

  await setWait(agentService, on(agentService, agent), messageWait);
  expect(watchOf(matterId)).toBeDefined();
  await endAssignment(agentService, on(agentService, agent), "done");
  expect(watchOf(matterId)).toBeUndefined();
});

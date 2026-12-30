import { expect, test as it } from "bun:test";
import { spyOn } from "bun:test";
import { readFileSync } from "node:fs";

import { readWaitSchedule } from "../../agent-service-reads/agent-service-read";
import { clock, DAY } from "../../core/clock";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import * as zoneStore from "../../memory/time/zone-store";
import { on, setup } from "../test-support/test-agent-service";
import { readAgentTurnContext } from "./agent-packet";
import {
  clearWatchOf,
  endAssignment,
  openAssignment,
  register,
  setAssignmentWakeConditions,
} from "./assignment-writes";
import { readAssignmentWaitSchedule } from "./packet-records";

// #2662: a matter watch clears when its worker's wait has no message or payment trigger, and when its assignment ends.

const watchOf = (id: string) => readMatterById(id)?.watch;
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

it("canonical Matter watch stores schedule on MatterWatch, preserves it across assignment close/replacement, and renders across readers", async () => {
  using _z = spyOn(zoneStore, "zoneNow").mockReturnValue("UTC");
  const { agentService: service, dir } = setup();
  const matterId = "matter_00000000d663";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Daily check-in",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:whatsapp|open-d663" },
    projects: [],
  });
  const id = register(service, {
    brief: "Test brief: daily check-in",
    folder: dir,
    matter: matterId,
    runtime: "fake",
  });
  const firstAsg = on(service, id);
  const tomorrow = new Date(clock().getTime() + DAY).toISOString().slice(0, 10);
  const schedule = {
    at: `${tomorrow}T09:00`,
    every: { n: 1, unit: "day" as const },
  };

  const setRes = await setAssignmentWakeConditions(service, firstAsg, {
    events: [],
    reason: "Daily check-in",
    schedule,
  });
  expect("wait" in setRes).toBe(true);
  // Stored on MatterWatch, NOT on SQLite schedule:<assignmentId> cursor.
  expect(watchOf(matterId)?.schedule).toEqual(schedule);
  expect(readWaitSchedule(service.db, firstAsg.id)).toBeUndefined();
  expect(readAssignmentWaitSchedule(service.db, firstAsg)?.schedule).toEqual(
    schedule
  );

  // Packet renders Schedule: from MatterWatch.schedule.
  const packet = await readAgentTurnContext(
    service,
    firstAsg,
    false,
    undefined,
    undefined,
    true,
    "full"
  );
  expect(packet).toContain("Schedule:");

  // Explicit `until` override keeps the standing schedule on MatterWatch.
  const overrideUntil = new Date(clock().getTime() + 2 * DAY).toISOString();
  await setAssignmentWakeConditions(service, on(service, id), {
    events: [],
    reason: "Push once",
    until: overrideUntil,
  });
  expect(watchOf(matterId)?.schedule).toEqual(schedule);
  expect(watchOf(matterId)?.until).toBe(overrideUntil);

  // Closing and replacing assignment preserves MatterWatch.schedule across readers.
  await endAssignment(service, on(service, id), "rotated");
  const nextAsgId = openAssignment(service, id, {
    matter: matterId,
    openedBy: "owner",
  });
  const nextAsg = on(service, id);
  expect(nextAsg.id).toBe(nextAsgId);
  expect(readAssignmentWaitSchedule(service.db, nextAsg)?.schedule).toEqual(
    schedule
  );
  const nextPacket = await readAgentTurnContext(
    service,
    nextAsg,
    false,
    undefined,
    undefined,
    true,
    "full"
  );
  expect(nextPacket).toContain("Schedule:");

  // `end_schedule: true` clears MatterWatch.schedule.
  await setAssignmentWakeConditions(service, nextAsg, {
    end_schedule: true,
    events: [],
    reason: "Final check",
    until: overrideUntil,
  });
  expect(watchOf(matterId)?.schedule).toBeUndefined();
  expect(watchOf(matterId)?.scheduleZone).toBeUndefined();
  expect(readAssignmentWaitSchedule(service.db, nextAsg)).toBeUndefined();
});

it("canonical Matter watch persists explicit scheduleZone and renders it in packet readers", async () => {
  using _z = spyOn(zoneStore, "zoneNow").mockReturnValue("Europe/Paris");
  const { agentService: service, dir } = setup();
  const matterId = "matter_00000000d664";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Bangkok morning check",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:whatsapp|open-d664" },
    projects: [],
  });
  const id = register(service, {
    brief: "Test brief: bangkok check",
    folder: dir,
    matter: matterId,
    runtime: "fake",
  });
  const asg = on(service, id);
  const tomorrow = new Date(clock().getTime() + DAY).toISOString().slice(0, 10);
  const schedule = {
    at: `${tomorrow}T09:00`,
    every: { n: 1, unit: "day" as const },
  };
  await setAssignmentWakeConditions(service, asg, {
    events: [],
    reason: "Bangkok check",
    schedule,
    zone: "Asia/Bangkok",
  });
  expect(watchOf(matterId)?.scheduleZone).toBe("Asia/Bangkok");
  expect(readAssignmentWaitSchedule(service.db, asg)).toEqual({
    schedule,
    zone: "Asia/Bangkok",
  });
  const packet = await readAgentTurnContext(
    service,
    asg,
    false,
    undefined,
    undefined,
    true,
    "full"
  );
  expect(packet).toContain("(Asia/Bangkok)");
  expect(packet).not.toContain("(where he is)");
});

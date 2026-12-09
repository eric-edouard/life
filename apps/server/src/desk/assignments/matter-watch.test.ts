import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clock, DAY } from "../../core/clock";
import {
  appendMatterEvent,
  projectMatterLog,
} from "../../memory/matters/matter-events";
import { appendMatter, findMatter } from "../../memory/matters/matter-store";
import { MATTER_LOG } from "../../memory/memory-files";
import { on, setup } from "../test-support/test-desk";
import { finish, register, setWait } from "./assignment-writes";

// #2662: a matter watch clears when its worker's wait has no message or payment trigger, and when its assignment ends.

const watchOf = (id: string) =>
  projectMatterLog().matters.find((m) => m.id === id)?.watch;
const linesOf = (id: string) =>
  readFileSync(MATTER_LOG, "utf8")
    .split("\n")
    .filter((l) => l.includes(id)).length;

test("desk-matter-watch-clears: a time-only wait and a finish clear the matter's watch; a stale carry cannot put it back", async () => {
  const { desk, dir } = setup();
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
  const agent = register(desk, {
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
  await setWait(desk, on(desk, agent), messageWait);
  expect(watchOf(matterId)?.triggers).toEqual([
    { chat: "chat-plumber", from_me: false },
  ]);
  const stale = findMatter(matterId);
  if (!stale) {
    throw new Error("the matter is in the log");
  }

  await setWait(desk, on(desk, agent), { events: [], reason: "Later", until });
  expect(watchOf(matterId)).toBeUndefined();
  // A clear on a matter with no watch writes no line.
  const lines = linesOf(matterId);
  await setWait(desk, on(desk, agent), { events: [], reason: "Later", until });
  expect(linesOf(matterId)).toBe(lines);
  // An observer's write from the snapshot read before the clear is stale: it never puts the watch back.
  expect(stale.wait).toBeDefined();
  expect(appendMatter({ ...stale, rev: stale.rev + 1 })).toBeUndefined();
  expect(watchOf(matterId)).toBeUndefined();

  await setWait(desk, on(desk, agent), messageWait);
  expect(watchOf(matterId)).toBeDefined();
  await finish(desk, on(desk, agent), "done");
  expect(watchOf(matterId)).toBeUndefined();
});

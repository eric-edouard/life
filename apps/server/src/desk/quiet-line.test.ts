import { expect, test } from "bun:test";
import { clock, HOUR } from "../core/clock";
import { agentsNow } from "../host/agents-now";
import { register } from "./agent-actions";
import { ANA, ahead, callDoorOf, setup } from "./test-desk";

// An agent's quiet line (the owner's decisions of 28 Nov 2026, ticket 31), over a fake runtime and made-up projects.

const lineOf = (db: Parameters<typeof agentsNow>[0], id: string) => {
  const a = agentsNow(db, clock().getTime()).find((x) => x.id === id);
  return { doing: a?.doing, eta: a?.eta };
};

test("the quiet line: the door's set_wait and write_notes write it when given `doing` (a new one replaces its eta), keep it when not or when the wait is refused, and the agent's read shows it", async () => {
  const t = setup();
  const id = register(t.desk, {
    brief: "Test: tidy the made-up recipe folder",
    folder: t.dir,
    project: "test-recipes",
    runtime: "fake",
  });
  expect(lineOf(t.desk.db, id)).toEqual({ doing: null, eta: null });
  const eta = ahead(2 * HOUR);
  const wait = { events: [ANA], reason: "the next batch", until: ahead(HOUR) };
  await callDoorOf(t, id, "set_wait", {
    ...wait,
    doing: "Sorting the 2023 recipes",
    eta,
  });
  expect(lineOf(t.desk.db, id)).toEqual({
    doing: "Sorting the 2023 recipes",
    eta,
  });
  // A wait refused (too soon) writes no line.
  await callDoorOf(t, id, "set_wait", {
    ...wait,
    doing: "Refused",
    until: ahead(1000),
  });
  // An eta alone is refused, never dropped: nothing is written.
  expect(
    await callDoorOf(t, id, "write_notes", { eta, text: "eta alone" })
  ).toContain("give `doing` with `eta`");
  await callDoorOf(t, id, "write_notes", { text: "notes, no line" });
  expect(lineOf(t.desk.db, id).doing).toBe("Sorting the 2023 recipes");
  await callDoorOf(t, id, "write_notes", {
    doing: "Checking the photos",
    text: "notes",
  });
  expect(lineOf(t.desk.db, id)).toEqual({
    doing: "Checking the photos",
    eta: null,
  });
  // The caretaker's work is his complaints: no quiet line, as no notes, on its read.
  const caretaker = register(t.desk, {
    brief: "Test: the caretaker",
    folder: t.dir,
    role: "caretaker",
    runtime: "fake",
    steps: ["obs_000000000001"],
  });
  await callDoorOf(t, caretaker, "write_notes", {
    doing: "Fixing the complaint",
    text: "notes",
  });
  expect(lineOf(t.desk.db, caretaker).doing).toBeNull();
});

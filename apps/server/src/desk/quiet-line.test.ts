import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { clock, HOUR } from "../core/clock";
import { agentsNow } from "../host/agents-now";
import { quietLineOf, readNotes } from "../host/desk-read";
import { register } from "./agent-actions";
import { ANA, advance, ahead, callDoorOf, on, setup } from "./test-desk";

// An agent's quiet line (the owner's decisions of 28 Nov 2026, ticket 31), over a fake runtime and made-up projects.

afterEach(() => setSystemTime());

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
  const past = ahead(-1);
  const before = on(t.desk, id);
  expect(
    await callDoorOf(t, id, "set_wait", {
      ...wait,
      doing: "Past wait",
      eta: past,
      reason: "replace the current wait",
    })
  ).toContain("`eta` cannot be in the past");
  expect(on(t.desk, id).wait_reason).toBe(before.wait_reason);
  expect(
    await callDoorOf(t, id, "write_notes", {
      doing: "Past notes",
      eta: past,
      text: "replace these notes",
    })
  ).toContain("`eta` cannot be in the past");
  expect(readNotes(on(t.desk, id))).toBe("notes");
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

test("the quiet line uses the submission instant even if a wait finishes later", async () => {
  const t = setup();
  const id = register(t.desk, {
    brief: "Test: record when the work was reported",
    folder: t.dir,
    runtime: "fake",
  });
  const who = await import("../memory/who");
  const people = await who.readPeople();
  const read = spyOn(who, "readPeople").mockImplementation(() =>
    Promise.resolve().then(() => {
      advance(20);
      return people;
    })
  );
  try {
    const at = clock().toISOString();
    const response = await callDoorOf(t, id, "set_wait", {
      doing: "The files are sorted",
      eta: at,
      events: [ANA],
      reason: "the next batch",
      until: ahead(HOUR),
    });
    expect(response).toContain('"isError":false');
    expect(clock().toISOString()).not.toBe(at);
    expect(quietLineOf(t.desk.db, on(t.desk, id).id)).toMatchObject({
      at,
      doing: "The files are sorted",
      eta: at,
    });
  } finally {
    read.mockRestore();
  }
});

test("concurrent quiet-line updates on one assignment keep submission order", async () => {
  const t = setup();
  const id = register(t.desk, {
    brief: "Test: preserve submission order across overlapping updates",
    folder: t.dir,
    runtime: "fake",
  });
  const assignmentId = on(t.desk, id).id;
  const who = await import("../memory/who");
  const people = await who.readPeople();
  let enteredFirst!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    enteredFirst = resolve;
  });
  let releaseFirst!: () => void;
  let calls = 0;
  const read = spyOn(who, "readPeople").mockImplementation(async () => {
    calls += 1;
    if (calls === 1) {
      enteredFirst();
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      advance(20);
    }
    return people;
  });
  const deskStore = await import("./desk-store");
  const realOrder = deskStore.inQuietLineOrder;
  let queuedSecond!: () => void;
  const secondQueued = new Promise<void>((resolve) => {
    queuedSecond = resolve;
  });
  let queued = 0;
  const orderSpy = spyOn(deskStore, "inQuietLineOrder").mockImplementation(
    (db, idArg, run) => {
      queued += 1;
      const p = realOrder(db, idArg, run);
      if (queued === 3) {
        queuedSecond();
      }
      return p;
    }
  );
  try {
    await callDoorOf(t, id, "write_notes", {
      doing: "Initial step",
      text: "initial",
    });
    const initialRev = quietLineOf(t.desk.db, assignmentId)?.rev;
    expect(initialRev).toBeTruthy();

    const firstAt = clock().toISOString();
    const first = callDoorOf(t, id, "set_wait", {
      doing: "Earlier wait",
      eta: firstAt,
      events: [ANA],
      reason: "earlier",
      until: ahead(HOUR),
    });
    await firstEntered;
    const secondAt = clock().toISOString();
    const secondEta = ahead(5 * 60_000);
    // 5 minutes + 10 ms ahead at submission: valid when submitted, past the 5-minute floor after the first wait advances 20 ms.
    const secondUntil = ahead(5 * 60_000 + 10);
    const second = callDoorOf(t, id, "set_wait", {
      doing: "Later wait in same millisecond",
      eta: secondEta,
      events: [ANA],
      reason: "later",
      until: secondUntil,
    });
    await secondQueued;
    releaseFirst();
    const [firstRes, secondRes] = await Promise.all([first, second]);
    expect(firstRes).toContain('"isError":false');
    expect(secondRes).toContain('"isError":false');
    const saved = quietLineOf(t.desk.db, assignmentId);
    expect(saved).toMatchObject({
      at: secondAt,
      doing: "Later wait in same millisecond",
      eta: secondEta,
    });
    expect(saved?.rev).toBeTruthy();
    expect(saved?.rev).not.toBe(initialRev);
  } finally {
    orderSpy.mockRestore();
    read.mockRestore();
  }
});

test("queued write_notes is refused if the assignment moves to another agent while waiting", async () => {
  const t = setup();
  const id = register(t.desk, {
    brief: "Test: refuse queued notes after assignment handover",
    folder: t.dir,
    runtime: "fake",
  });
  const other = register(t.desk, {
    brief: "Test: new assignment holder",
    folder: t.dir,
    runtime: "fake",
  });
  const assignmentId = on(t.desk, id).id;
  const who = await import("../memory/who");
  const people = await who.readPeople();
  let enteredFirst!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    enteredFirst = resolve;
  });
  let releaseFirst!: () => void;
  const read = spyOn(who, "readPeople").mockImplementation(async () => {
    enteredFirst();
    await new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    return people;
  });
  const deskStore = await import("./desk-store");
  const realOrder = deskStore.inQuietLineOrder;
  let queuedSecond!: () => void;
  const secondQueued = new Promise<void>((resolve) => {
    queuedSecond = resolve;
  });
  let queued = 0;
  const orderSpy = spyOn(deskStore, "inQuietLineOrder").mockImplementation(
    (db, idArg, run) => {
      queued += 1;
      const p = realOrder(db, idArg, run);
      if (queued === 2) {
        queuedSecond();
      }
      return p;
    }
  );
  try {
    const first = callDoorOf(t, id, "set_wait", {
      doing: "Earlier wait",
      events: [ANA],
      reason: "earlier",
      until: ahead(HOUR),
    });
    await firstEntered;
    const second = callDoorOf(t, id, "write_notes", {
      doing: "Stale notes",
      text: "must not overwrite",
    });
    await secondQueued;
    t.desk.db.run("update assignment set agent_id = ? where id = ?", [
      other,
      assignmentId,
    ]);
    releaseFirst();
    const [firstRes, secondRes] = await Promise.all([first, second]);
    expect(firstRes).toContain("assignment is no longer yours");
    expect(secondRes).toContain("assignment is no longer yours");
    expect(quietLineOf(t.desk.db, assignmentId)).toBeUndefined();
  } finally {
    orderSpy.mockRestore();
    read.mockRestore();
  }
});

test.each(["missing table", "missing revision", "current query failure"])(
  "agent reads a quiet line with %s",
  (shape) => {
    const { desk, dir } = setup();
    const id = register(desk, {
      brief: "Test: read quiet work",
      folder: dir,
      runtime: "fake",
    });
    if (shape === "current query failure") {
      desk.db.run("alter table quiet_line rename column doing to broken");
      expect(() => lineOf(desk.db, id)).toThrow("no such column: doing");
      return;
    }
    if (shape === "missing table") {
      desk.db.run("drop table quiet_line");
    } else {
      desk.db.run("alter table quiet_line drop column rev");
      desk.db.run(
        "insert into quiet_line (assignment_id, doing, at) values (?, 'Old line', ?)",
        [on(desk, id).id, clock().toISOString()]
      );
    }
    expect(lineOf(desk.db, id)).toEqual({ doing: null, eta: null });
  }
);

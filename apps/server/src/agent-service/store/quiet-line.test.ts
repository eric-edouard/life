import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  assignmentOf,
  readNotes,
} from "../../agent-service-reads/agent-service-read";
import { quietLineOf } from "../../agent-service-reads/thread-reads";
import { clock, HOUR } from "../../core/clock";
import { agentsNow } from "../../host/agents/agents-now";
import { register } from "../assignments/assignment-writes";
import { askAssignment } from "../main-session/main-questions";
import {
  ANA,
  advance,
  ahead,
  callAgentToolOf,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";

// An agent's quiet line (the owner's decisions of 28 Nov 2026, ticket 31), over a fake runtime and made-up projects.

afterEach(() => setSystemTime());

const lineOf = (db: Parameters<typeof agentsNow>[0], id: string) => {
  const a = agentsNow(db, clock().getTime()).find((x) => x.id === id);
  return { doing: a?.doing, eta: a?.eta };
};

test("the quiet line: the agent tool server's set_assignment_wake_conditions and replace_matter_work_notes write it when given `doing` (a new one replaces its eta), keep it when not or when the wait is refused, and the agent's read shows it", async () => {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test: tidy the made-up recipe folder",
    folder: t.dir,
    runtime: "fake",
  });
  expect(lineOf(t.agentService.db, id)).toEqual({ doing: null, eta: null });
  const eta = ahead(2 * HOUR);
  const wait = { events: [ANA], reason: "the next batch", until: ahead(HOUR) };
  await callAgentToolOf(t, id, "set_assignment_wake_conditions", {
    ...wait,
    doing: "Sorting the 2023 recipes",
    eta,
  });
  expect(lineOf(t.agentService.db, id)).toEqual({
    doing: "Sorting the 2023 recipes",
    eta,
  });
  // A wait refused (too soon) writes no line.
  await callAgentToolOf(t, id, "set_assignment_wake_conditions", {
    ...wait,
    doing: "Refused",
    until: ahead(1000),
  });
  // An eta alone is refused, never dropped: nothing is written.
  expect(
    await callAgentToolOf(t, id, "replace_matter_work_notes", {
      eta,
      text: "eta alone",
    })
  ).toContain("give `doing` with `eta`");
  await callAgentToolOf(t, id, "replace_matter_work_notes", {
    text: "notes, no line",
  });
  expect(lineOf(t.agentService.db, id).doing).toBe("Sorting the 2023 recipes");
  await callAgentToolOf(t, id, "replace_matter_work_notes", {
    doing: "Checking the photos",
    text: "notes",
  });
  expect(lineOf(t.agentService.db, id)).toEqual({
    doing: "Checking the photos",
    eta: null,
  });
  const past = ahead(-1);
  const before = on(t.agentService, id);
  expect(
    await callAgentToolOf(t, id, "set_assignment_wake_conditions", {
      ...wait,
      doing: "Past wait",
      eta: past,
      reason: "replace the current wait",
    })
  ).toContain("`eta` cannot be in the past");
  expect(on(t.agentService, id).wait_reason).toBe(before.wait_reason);
  expect(
    await callAgentToolOf(t, id, "replace_matter_work_notes", {
      doing: "Past notes",
      eta: past,
      text: "replace these notes",
    })
  ).toContain("`eta` cannot be in the past");
  expect(readNotes(on(t.agentService, id))).toBe("notes");
  expect(lineOf(t.agentService.db, id)).toEqual({
    doing: "Checking the photos",
    eta: null,
  });
  // The caretaker's work is his complaints: no quiet line, as no notes, on its read.
  const caretaker = register(t.agentService, {
    brief: "Test: the caretaker",
    folder: t.dir,
    matter: "obs_000000000001",
    role: "caretaker",
    runtime: "fake",
  });
  await callAgentToolOf(t, caretaker, "replace_matter_work_notes", {
    doing: "Fixing the complaint",
    text: "notes",
  });
  expect(lineOf(t.agentService.db, caretaker).doing).toBeNull();
});

test("the quiet line uses the submission instant even if a wait finishes later", async () => {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test: record when the work was reported",
    folder: t.dir,
    runtime: "fake",
  });
  const who = await import("../../memory/people/read-people");
  const people = await who.readPeople();
  const read = spyOn(who, "readPeople").mockImplementation(() =>
    Promise.resolve().then(() => {
      advance(20);
      return people;
    })
  );
  try {
    const at = clock().toISOString();
    const response = await callAgentToolOf(
      t,
      id,
      "set_assignment_wake_conditions",
      {
        doing: "The files are sorted",
        eta: at,
        events: [ANA],
        reason: "the next batch",
        until: ahead(HOUR),
      }
    );
    expect(response).toContain('"isError":false');
    expect(clock().toISOString()).not.toBe(at);
    expect(
      quietLineOf(t.agentService.db, on(t.agentService, id).id)
    ).toMatchObject({
      at,
      doing: "The files are sorted",
      eta: at,
    });
  } finally {
    read.mockRestore();
  }
});

/** Pauses the first `set_assignment_wake_conditions` at `readPeople` and signals when a later queued agent tool server call enters `inQuietLineOrder`. */
async function pauseFirstWait(waitForQueueAt = 2, advanceMs = 0) {
  const who = await import("../../memory/people/read-people");
  const people = await who.readPeople();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  const read = spyOn(who, "readPeople").mockImplementation(async () => {
    reads += 1;
    if (reads === 1) {
      entered.resolve();
      await release.promise;
      if (advanceMs) {
        advance(advanceMs);
      }
    }
    return people;
  });
  const agentServiceStore = await import("./agent-service-writes");
  const realOrder = agentServiceStore.inQuietLineOrder;
  const queued = Promise.withResolvers<void>();
  let orderCalls = 0;
  const orderSpy = spyOn(
    agentServiceStore,
    "inQuietLineOrder"
  ).mockImplementation((db, idArg, run) => {
    orderCalls += 1;
    const p = realOrder(db, idArg, run);
    if (orderCalls === waitForQueueAt) {
      queued.resolve();
    }
    return p;
  });
  return {
    entered: entered.promise,
    queued: queued.promise,
    release: () => release.resolve(),
    restore: () => {
      orderSpy.mockRestore();
      read.mockRestore();
    },
  };
}

const waitFieldsOf = (
  db: Parameters<typeof assignmentOf>[0],
  assignmentId: string
) => {
  const row = assignmentOf(db, assignmentId);
  return {
    wait_events: row?.wait_events,
    wait_is_default: row?.wait_is_default,
    wait_reason: row?.wait_reason,
    wait_until: row?.wait_until,
  };
};

test("concurrent quiet-line updates on one assignment keep submission order", async () => {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test: preserve submission order across overlapping updates",
    folder: t.dir,
    runtime: "fake",
  });
  const assignmentId = on(t.agentService, id).id;
  const gate = await pauseFirstWait(3, 20);
  const agentServiceStore = await import("./agent-service-writes");
  const realWrite = agentServiceStore.writeQuietLine;
  const revs: string[] = [];
  const writeSpy = spyOn(
    agentServiceStore,
    "writeQuietLine"
  ).mockImplementation((db, idArg, q, at) => {
    const r = realWrite(db, idArg, q, at);
    const rev = quietLineOf(db, idArg)?.rev;
    if (rev) {
      revs.push(rev);
    }
    return r;
  });
  try {
    await callAgentToolOf(t, id, "replace_matter_work_notes", {
      doing: "Initial step",
      text: "initial",
    });
    const firstAt = clock().toISOString();
    const first = callAgentToolOf(t, id, "set_assignment_wake_conditions", {
      doing: "Earlier wait",
      eta: firstAt,
      events: [ANA],
      reason: "earlier",
      until: ahead(HOUR),
    });
    await gate.entered;
    const secondAt = clock().toISOString();
    const secondEta = ahead(5 * 60_000);
    // 5 minutes + 10 ms ahead at submission: valid when submitted, past the 5-minute floor after the first wait advances 20 ms.
    const secondUntil = ahead(5 * 60_000 + 10);
    const second = callAgentToolOf(t, id, "set_assignment_wake_conditions", {
      doing: "Later wait in same millisecond",
      eta: secondEta,
      events: [ANA],
      reason: "later",
      until: secondUntil,
    });
    await gate.queued;
    gate.release();
    const [firstRes, secondRes] = await Promise.all([first, second]);
    expect(firstRes).toContain('"isError":false');
    expect(secondRes).toContain('"isError":false');
    const saved = quietLineOf(t.agentService.db, assignmentId);
    expect(saved).toMatchObject({
      at: secondAt,
      doing: "Later wait in same millisecond",
      eta: secondEta,
    });
    expect(new Set(revs).size).toBe(3);
    expect(saved?.rev).toBe(revs[2]);
  } finally {
    writeSpy.mockRestore();
    gate.restore();
  }
});

test("paused set_assignment_wake_conditions and queued replace_matter_work_notes cannot overwrite after handover, Stop, or an unread question", async () => {
  // 1. Handover during set_assignment_wake_conditions: new holder's wait, notes and quiet line remain intact.
  {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test: refuse paused mutations after handover",
      folder: t.dir,
      runtime: "fake",
    });
    const other = register(t.agentService, {
      brief: "Test: new assignment holder",
      folder: t.dir,
      runtime: "fake",
    });
    const assignmentId = on(t.agentService, id).id;
    const gate = await pauseFirstWait(2);
    try {
      const first = callAgentToolOf(t, id, "set_assignment_wake_conditions", {
        doing: "Old holder wait",
        events: [ANA],
        reason: "old reason",
        until: ahead(HOUR),
      });
      await gate.entered;
      const second = callAgentToolOf(t, id, "replace_matter_work_notes", {
        doing: "Old holder notes",
        text: "must not overwrite",
      });
      await gate.queued;
      const movedUntil = ahead(3 * HOUR);
      seeding(t.agentService.db).run(
        "update assignment set agent_id = ?, wait_events = ?, wait_until = ?, wait_reason = ?, wait_is_default = ? where id = ?",
        [other, "[]", movedUntil, "moved to you", 1, assignmentId]
      );
      const expectedWait = waitFieldsOf(t.agentService.db, assignmentId);
      const row = assignmentOf(t.agentService.db, assignmentId);
      const expectedNotes = row ? readNotes(row) : "";
      gate.release();
      const [firstRes, secondRes] = await Promise.all([first, second]);
      expect(firstRes).toContain("assignment is no longer yours");
      expect(secondRes).toContain("assignment is no longer yours");
      expect(waitFieldsOf(t.agentService.db, assignmentId)).toEqual(
        expectedWait
      );
      expect(row ? readNotes(row) : "").toBe(expectedNotes);
      expect(quietLineOf(t.agentService.db, assignmentId)).toBeUndefined();
    } finally {
      gate.restore();
    }
  }

  // 2. Owner Stop during set_assignment_wake_conditions: queued notes and resumed wait are both refused.
  {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test: refuse paused mutations after Stop",
      folder: t.dir,
      runtime: "fake",
    });
    const assignmentId = on(t.agentService, id).id;
    const gate = await pauseFirstWait(2);
    try {
      const expectedWait = waitFieldsOf(t.agentService.db, assignmentId);
      const row = assignmentOf(t.agentService.db, assignmentId);
      const expectedNotes = row ? readNotes(row) : "";
      const first = callAgentToolOf(t, id, "set_assignment_wake_conditions", {
        doing: "Before stop",
        events: [ANA],
        reason: "before stop",
        until: ahead(HOUR),
      });
      await gate.entered;
      const second = callAgentToolOf(t, id, "replace_matter_work_notes", {
        doing: "After stop",
        text: "must not write after stop",
      });
      await gate.queued;
      seeding(t.agentService.db).run(
        "update agent set status = 'stopped' where id = ?",
        [id]
      );
      gate.release();
      const [firstRes, secondRes] = await Promise.all([first, second]);
      expect(firstRes).toContain("is not active");
      expect(secondRes).toContain("is not active");
      expect(waitFieldsOf(t.agentService.db, assignmentId)).toEqual(
        expectedWait
      );
      expect(row ? readNotes(row) : "").toBe(expectedNotes);
      expect(quietLineOf(t.agentService.db, assignmentId)).toBeUndefined();
    } finally {
      gate.restore();
    }
  }

  // 3. Unread Ask Life question arriving during set_assignment_wake_conditions: wait is refused without mutation.
  {
    const t = setup();
    const id = register(t.agentService, {
      brief:
        "Test: refuse set_assignment_wake_conditions when an unread question arrives",
      folder: t.dir,
      runtime: "fake",
    });
    const assignmentId = on(t.agentService, id).id;
    const gate = await pauseFirstWait(99);
    try {
      const expectedWait = waitFieldsOf(t.agentService.db, assignmentId);
      const first = callAgentToolOf(t, id, "set_assignment_wake_conditions", {
        doing: "Waiting before question",
        events: [ANA],
        reason: "waiting",
        until: ahead(HOUR),
      });
      await gate.entered;
      askAssignment(t.agentService, assignmentId, "What is the status?");
      gate.release();
      const firstRes = await first;
      expect(firstRes).toContain("read_assignment_question");
      expect(waitFieldsOf(t.agentService.db, assignmentId)).toEqual(
        expectedWait
      );
      expect(quietLineOf(t.agentService.db, assignmentId)).toBeUndefined();
    } finally {
      gate.restore();
    }
  }
});

test.each(["missing table", "current query failure"])(
  "agent reads a quiet line with %s",
  (shape) => {
    const { agentService, dir } = setup();
    const id = register(agentService, {
      brief: "Test: read quiet work",
      folder: dir,
      runtime: "fake",
    });
    if (shape === "current query failure") {
      seeding(agentService.db).run(
        "alter table quiet_line rename column doing to broken"
      );
      expect(() => lineOf(agentService.db, id)).toThrow(
        "no such column: doing"
      );
      return;
    }
    seeding(agentService.db).run("drop table quiet_line");
    expect(lineOf(agentService.db, id)).toEqual({ doing: null, eta: null });
  }
);

test("the quiet line's rules, in code: 80 characters, no link, no tool name; a refused line writes nothing", async () => {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test: tidy the made-up recipe folder",
    folder: t.dir,
    runtime: "fake",
  });
  const refusals = await Promise.all(
    [
      "x".repeat(81),
      "Reading https://example.com/recipes",
      "Opening [the folder](life:file_1)",
      "Calling set_assignment_wake_conditions on the batch",
    ].map((doing) =>
      callAgentToolOf(t, id, "replace_matter_work_notes", {
        doing,
        text: "notes",
      })
    )
  );
  expect(refusals).toEqual([
    expect.stringContaining("80"),
    expect.stringContaining("no link"),
    expect.stringContaining("no link"),
    expect.stringContaining("names no tool"),
  ]);
  expect(lineOf(t.agentService.db, id).doing).toBeNull();
});

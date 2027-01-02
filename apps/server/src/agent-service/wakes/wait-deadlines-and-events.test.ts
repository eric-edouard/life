import { expect, test as it } from "bun:test";

import {
  agentOf,
  agentWaitOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { AGENT_CHOICES } from "../../core/paths";
import { flagsOf } from "../../host/agents/agents-now";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

it("W1: the store refuses an open assignment with no deadline", () => {
  const { agentService } = setup();
  expect(() =>
    seeding(agentService.db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by) values ('asg_x', 'agt_x', ?, 'owner')",
      [clock().toISOString()]
    )
  ).toThrow();
});

it("W2: a wait in the past or over 365 days is refused, and the old wait stands", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  const before = currentAssignmentOf(agentService.db, id)?.wait_until;
  const refused = await Promise.all(
    [ahead(-MIN), ahead(366 * DAY)].map((until) =>
      setAssignmentWakeConditions(agentService, on(agentService, id), {
        events: [],
        reason: "r",
        until,
      })
    )
  );
  for (const r of refused) {
    expect(r).toHaveProperty("error");
  }
  // A filter on someone Life doesn't know would never match: refused, as the connector's poll refuses it.
  expect(
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [{ from_me: false, person: "Nobody Madeup" }],
      reason: "r",
      until: ahead(HOUR),
    })
  ).toEqual({ error: "No one goes by Nobody Madeup" });
  // A part of a name resolves no one: the refusal says who it could be (her whole name resolves: events.test.ts).
  expect(
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [{ from_me: false, person: "Ana" }],
      reason: "r",
      until: ahead(HOUR),
    })
  ).toEqual({ error: "No one goes by Ana; near it: Test Ana (test-ana)" });
  expect(currentAssignmentOf(agentService.db, id)?.wait_until).toBe(before);
});

it("W3: after set_assignment_wake_conditions, no turn before the deadline, one right after", async () => {
  const { agentService, turns, waiting } = setup();
  const id = await waiting(HOUR);
  expect(openTurn(agentService.db, id)).toBeNull();
  advance(HOUR - MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  advance(MIN + 5000);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

it("W4: a turn ending with no set_assignment_wake_conditions is reminded once; set then, no default wait", async () => {
  const { agentService, end, fake, turns } = setup();
  const id = register(agentService, {
    brief: "b",
    folder: "/",
    runtime: "fake",
  });
  await wakeDue(agentService);
  await end(id);
  expect(fake.said.at(-1)?.message).toContain("set_assignment_wake_conditions");
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await end(id);
  expect(turns(id)).toEqual([{ cause: "deadline", outcome: "waited" }]);
  expect(currentAssignmentOf(agentService.db, id)?.wait_is_default).toBe(0);
});

it("W5: the reminded turn ending with nothing gets the default wait: old filters, 24 h, flagged", async () => {
  const { agentService, end, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(agentService);
  await end(id);
  await end(id);
  const a = currentAssignmentOf(agentService.db, id);
  expect(turns(id).at(-1)?.outcome).toBe("default_wait");
  expect(a?.wait_until).toBe(ahead(DAY));
  expect(JSON.parse(a?.wait_events ?? "")).toEqual([ANA]);
  const g = agentOf(agentService.db, id);
  expect(
    a && g && flagsOf(agentWaitOf(g, a), null, 0, clock().getTime()).defaultWait
  ).toBe(true);
});

it("W6: a failure mid-turn leaves its events queued and retries at 5 minutes", async () => {
  const { agentService, end, eventRow, queue, turns, waiting } = setup();
  const id = await waiting();
  queue(id, "e1");
  advance(10 * MIN);
  await wakeDue(agentService);
  await end(id, true);
  expect(turns(id).at(-1)?.outcome).toBe("failed");
  expect(eventRow(id, "e1")?.consumed_at).toBeNull();
  advance(4 * MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(2);
  advance(MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
});

it("W7: a matching message wakes a waiting agent once its last turn is 10 minutes old; others don't", async () => {
  const { agentService, turns, waiting, write } = setup();
  const id = await waiting(DAY);
  await pollMessages(agentService, readPeopleOnce());
  write("Test Bruno");
  advance(3 * MIN);
  write();
  await pollMessages(agentService, readPeopleOnce());
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  advance(7 * MIN + 30_000);
  await pollMessages(agentService, readPeopleOnce());
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "event", outcome: null });
  expect(agentService.db.query("select event_id from event").all()).toEqual([
    { event_id: "whatsapp:m2" },
  ]);
});

it("W8: an event during a turn waits in the queue; a turn starts after the first ends", async () => {
  const { agentService, end, eventRow, turns, waiting, write } = setup();
  const id = await waiting();
  await pollMessages(agentService, readPeopleOnce());
  advance(HOUR);
  await wakeDue(agentService);
  const m = write();
  await pollMessages(agentService, readPeopleOnce());
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "r",
    until: ahead(DAY),
  });
  await end(id);
  expect(eventRow(id, m)).toEqual({
    consumed_at: null,
    dropped_at: null,
    handed: 0,
  });
  advance(10 * MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "event", outcome: null });
  expect(eventRow(id, m)?.handed).toBe(1);
});

it("W9: an event read twice is handed once, then a new reply and a changed deadline each wake once", async () => {
  const { agentService, end, eventRow, turns, waiting, write } = setup();
  const id = await waiting();
  await pollMessages(agentService, readPeopleOnce());
  const start = agentService.db
    .query<{ value: string }, []>("select value from cursor")
    .get();
  if (!start) {
    throw new Error("missing cursor");
  }
  const m = write();
  await pollMessages(agentService, readPeopleOnce());
  seeding(agentService.db).run("update cursor set value = ?", [start.value]);
  await pollMessages(agentService, readPeopleOnce());
  expect(
    agentService.db.query("select count(*) as n from event").get()
  ).toEqual({
    n: 1,
  });
  advance(10 * MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(2);
  expect(eventRow(id, m)?.handed).toBe(1);

  const waitAgain = async (delay: number) => {
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [ANA],
      reason: "Next reply",
      until: ahead(delay),
    });
    await end(id);
  };
  await waitAgain(HOUR);
  advance(11 * MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(2);
  const reply = write();
  await pollMessages(agentService, readPeopleOnce());
  advance(2 * MIN);
  await wakeDue(agentService);
  expect(eventRow(id, reply)?.handed).toBe(1);
  await waitAgain(2 * HOUR);
  advance(HOUR);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(3);
  advance(HOUR + MIN);
  await wakeDue(agentService);
  await wakeDue(agentService);
  expect(turns(id).map((t) => t.cause)).toEqual([
    "deadline",
    "event",
    "event",
    "deadline",
  ]);
});

it("W10: killed before the transaction commits, the next poll reads the same events", async () => {
  const { agentService, path, waiting, write } = setup();
  await waiting();
  await pollMessages(agentService, readPeopleOnce());
  const m = write();
  seeding(agentService.db).run(
    "create trigger test_killed before insert on cursor begin select raise(abort, 'test: killed'); end"
  );
  await expect(pollMessages(agentService, readPeopleOnce())).rejects.toThrow();
  expect(
    agentService.db.query("select count(*) as n from event").get()
  ).toEqual({
    n: 0,
  });
  const again = { ...agentService, db: openAgentServiceStore(path) };
  seeding(again.db).run("drop trigger test_killed");
  await pollMessages(again, readPeopleOnce());
  expect(again.db.query("select event_id from event").all()).toEqual([
    { event_id: m },
  ]);
});

for (const release of ["expiry", "queued event"]) {
  it(`a default sweep stays due across a reserve hold, then starts once on ${release}`, async () => {
    const { agentService, end, turns, waiting, queue } = setup();
    const id = await waiting();
    const high = () =>
      writeJson(AGENT_CHOICES, {
        at: clock().toISOString(),
        instances: [
          {
            instanceId: "fake",
            driver: "test",
            label: "Test",
            models: [{ id: "small", name: "Small", options: [] }],
          },
        ],
        reservePercent: 75,
        accounts: [
          {
            instanceId: "fake",
            reserves: [
              {
                model: "small",
                over: true,
                observedAt: clock().toISOString(),
                expiresAt: ahead(30_000),
              },
            ],
          },
        ],
      });
    advance(HOUR);
    high();
    await wakeDue(agentService);
    expect(openTurn(agentService.db, id)).toBeTruthy();
    await end(id);
    await end(id);
    advance(DAY);
    high();
    const before = currentAssignmentOf(agentService.db, id);
    await wakeDue(agentService);
    expect(turns(id)).toHaveLength(2);
    expect(currentAssignmentOf(agentService.db, id)).toEqual(before);
    if (release === "expiry") advance(30_000);
    else queue(id, "e1");
    await wakeDue(agentService);
    high();
    await wakeDue(agentService);
    expect(turns(id)).toHaveLength(3);
    expect(openTurn(agentService.db, id)).toBeTruthy();
  });
}

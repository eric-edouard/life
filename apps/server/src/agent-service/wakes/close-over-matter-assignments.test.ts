import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  queuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { leasedAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import { matterWorkOf } from "../../agent-service-reads/move-read";
import { clock, DAY, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import type { ListenedSource } from "../../events/events";
import { asksFor } from "../../host/owner-requests/asks";
import { MATTER_OVER_OUTCOME } from "../../memory/matters/held-matters";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterNow } from "../../records/matter-event";
import type { SourceEvent } from "../../records/source";
import { tick } from "../agent-service-cycle";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  parkAgentMatterWork,
  saveCursor,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { on } from "../test-support/test-desk";
import { asgOf, seeding } from "../test-support/test-desk";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { assignNextMatters } from "./assign-next-matters";
import {
  endAgentsOnOverMatters,
  MATTER_DONE_OUTCOME,
  MATTER_MERGED_DUPLICATE_OUTCOME,
  MATTER_MISSING_OUTCOME,
  matterEndOutcomeOf,
} from "./close-over-matter-assignments";

/** The by-id matter read these tests spy on. */
const READ_BY_ID = "readMatterById";

// `close-over-matter-assignments.ts` is retired as a waker (#2443, C2): no more embedding `matter.related` wakes.
// Only `endAgentsOnOverMatters` remains to release worker leases once their matter closes or goes missing.

const T0 = Date.UTC(2026, 10, 18, 9, 0);
const MATTER_A = "matter_00000000e001";

function openLoggedMatter(matterId: string, at = clock().toISOString()) {
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Ana has her beads",
    kind: "opened",
    matterId,
    origin: "ask",
    people: ["person:ana"],
    primary: { at, ref: `msg:whatsapp|open-${matterId}` },
    projects: [],
  });
}

function setup(matterId = MATTER_A) {
  setSystemTime(new Date(T0));
  const messages: SourceEvent[] = [];
  const desk: AgentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-net-")), "desk.sqlite")
    ),
    runtimes: { fake: fakeRuntime().runtime },
    sources: [
      {
        incoming: (from: number) => ({
          end: messages.length + 1,
          rows: messages
            .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
            .filter((r) => r.row >= from),
        }),
        kind: "chat",
        label: "WhatsApp",
        name: "whatsapp",
        read: () => messages,
        silentAfter: 0,
      } as ListenedSource,
    ],
  };
  let page = asksFor(AGENT_SERVICE_ID);
  while (page.asks.length > 0) {
    page = asksFor(AGENT_SERVICE_ID, page.cursor);
  }
  saveCursor(desk.db, "asks", page.cursor);
  const agent = register(desk, {
    brief: "b",
    folder: "/",
    matter: matterId,
    runtime: "fake",
  });
  const write = (chat: string, text: string, fromMe = false) => {
    const id = `whatsapp:m${messages.length + 1}`;
    messages.push({
      at: clock().toISOString(),
      chat,
      fromMe,
      id,
      sender: chat,
      source: "whatsapp",
      text,
    });
    return id;
  };
  return { agent, desk, write };
}

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  setSystemTime();
  rmSync(MATTER_LOG, { force: true });
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
});

async function mockPeople() {
  const who = await import("../../memory/people/read-people");
  const basePeople = await who.readPeople();
  spies.push(
    spyOn(who, "readPeople").mockResolvedValue({
      ...basePeople,
      refOf: (s: string) =>
        s.startsWith("person:") ? s.replace("-voice", "") : null,
      resolve: (s: string) => (s === "Test Ana" ? "person:ana" : null),
      truth: {
        ...basePeople.truth,
        people: [],
        projects: [],
      },
    } as never)
  );
}

// Regression case: one-watch-retire-matter-net-wakes
test("one-watch-retire-matter-net-wakes: pollMessages queues only explicit wait matches and never emits matter.related wide-net wakes", async () => {
  await mockPeople();
  const { agent, desk, write } = setup();
  openLoggedMatter(MATTER_A);
  seeding(desk.db).run(
    "update assignment set wait_events = ? where agent_id = ?",
    [JSON.stringify([{ chat: "Test Ana", from_me: false }]), agent]
  );
  await pollMessages(desk, readPeopleOnce());
  const fromAna = write("Test Ana", "ok");
  write("Test Shop", "The beads are ready for pickup on Friday");
  write("Test Bob", "Dinner tonight? The plumber came by");
  await pollMessages(desk, readPeopleOnce());
  const events = queuedEvents(desk.db, asgOf(desk, agent));
  expect(events.map((e) => [e.name, e.event_id])).toEqual([
    ["message.received", fromAna],
  ]);
});

test("set_assignment_wake_conditions on a matter assignment writes the matter's watch event in matter-log.jsonl, and closing it by code releases the lease", async () => {
  const { agent, desk } = setup();
  const matterId = "matter_00000000c299";
  const now = clock().toISOString();
  openLoggedMatter(matterId, now);
  const asgId = openAssignment(desk, agent, {
    matter: matterId,
    openedBy: "desk",
  });
  const asg = desk.db
    .query<ReturnType<typeof on>, [string]>(
      "select * from assignment where id = ?"
    )
    .get(asgId) as ReturnType<typeof on>;
  const until = new Date(T0 + DAY).toISOString();
  const set = await setWait(desk, asg, {
    events: [{ chat: "chat-shop", from_me: false }],
    reason: "Waiting for shop delivery confirmation",
    until,
  });
  expect("wait" in set && set.wait).toBeTruthy();

  const afterWatch = readMatterById(matterId);
  expect(afterWatch?.watch).toEqual({
    ends: false,
    expects: "Waiting for shop delivery confirmation",
    since: now,
    // No deadline: the assignment's `wait_until` is its one.
    triggers: [{ chat: "chat-shop", from_me: false }],
  });

  // Closing the log-only matter by code closes its assignment and releases its `matter_work` lease.
  expect(leasedAssignmentOf(desk.db, matterId)).toBeDefined();
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    ending: "done",
    kind: "closed",
    matterId,
    refs: [{ at: new Date(T0 + MIN).toISOString(), ref: "msg:whatsapp|done1" }],
  });
  await endAgentsOnOverMatters(desk);
  expect(leasedAssignmentOf(desk.db, matterId)).toBeUndefined();
  const closedAsg = desk.db
    .query<{ outcome: string | null }, [string]>(
      "select outcome from assignment where id = ?"
    )
    .get(asgId);
  expect(closedAsg?.outcome).toBe(MATTER_DONE_OUTCOME);
});

test("a closing matter ends a handed-out agent as over while his own keeps going; closing the matter ends both", async () => {
  const { agent, desk } = setup();
  openLoggedMatter(MATTER_A);
  const handed = register(desk, {
    brief: "b",
    folder: "/",
    matter: MATTER_A,
    runtime: "fake",
  });
  seeding(desk.db).run(
    "update assignment set opened_by = 'desk' where agent_id = ?",
    [handed]
  );
  for (const id of [agent, handed]) {
    seeding(desk.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [new Date(T0 + DAY).toISOString(), id]
    );
  }
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    kind: "closing",
    matterId: MATTER_A,
    refs: [
      { at: new Date(T0 + MIN).toISOString(), ref: "msg:whatsapp|closing1" },
    ],
  });
  await tick(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("active");
  expect(agentOf(desk.db, handed)?.status).toBe("ended");
  expect(currentAssignmentOf(desk.db, handed)?.outcome).toBe(
    MATTER_OVER_OUTCOME
  );

  appendMatterEvent({
    at: new Date(T0 + 2 * MIN).toISOString(),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: MATTER_A,
    refs: [],
  });
  await tick(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("ended");
  expect(currentAssignmentOf(desk.db, agent)?.outcome).toBe(
    MATTER_DONE_OUTCOME
  );
});

// Regression case: assignment-on-missing-matter-closes
test("assignment-on-missing-matter-closes: an open assignment whose matter is absent from the log closes with an explicit outcome", async () => {
  const missing = "matter_00000000dead";
  const { agent, desk } = setup(missing);
  openLoggedMatter(MATTER_A);
  const asgId = asgOf(desk, agent);
  expect(leasedAssignmentOf(desk.db, missing)).toBeDefined();
  await endAgentsOnOverMatters(desk);
  expect(leasedAssignmentOf(desk.db, missing)).toBeUndefined();
  expect(agentOf(desk.db, agent)?.status).toBe("ended");
  const closedAsg = desk.db
    .query<{ outcome: string | null }, [string]>(
      "select outcome from assignment where id = ?"
    )
    .get(asgId);
  expect(closedAsg?.outcome).toBe(MATTER_MISSING_OUTCOME);
});

// Regression case: missing-matter-log-closes-nothing
for (const unavailable of [
  "absent",
  "unreadable",
  "empty",
  "truncated",
] as const) {
  test(`missing-matter-log-closes-nothing: ${unavailable} log preserves assignments and leases`, async () => {
    const missing = "matter_00000000dead";
    const { agent, desk } = setup(missing);
    openLoggedMatter(MATTER_A);
    // Warm the index before losing access to the source of truth.
    expect(readMatterById(MATTER_A)).toBeDefined();
    if (unavailable === "absent") {
      rmSync(MATTER_LOG);
    } else if (unavailable === "unreadable") {
      chmodSync(MATTER_LOG, 0);
    } else {
      writeFileSync(
        MATTER_LOG,
        unavailable === "empty" ? "" : readFileSync(MATTER_LOG).subarray(0, 20)
      );
    }
    try {
      await endAgentsOnOverMatters(desk);
      expect(agentOf(desk.db, agent)?.status).toBe("active");
      expect(currentAssignmentOf(desk.db, agent)?.outcome).toBeNull();
      expect(leasedAssignmentOf(desk.db, missing)).toBeDefined();
    } finally {
      if (unavailable === "unreadable") {
        chmodSync(MATTER_LOG, 0o600);
      }
    }
  });
}

// Regression case: log-vanishes-mid-tick-closes-nothing
test("log-vanishes-mid-tick-closes-nothing: an unavailable read discards closures already found in the tick", async () => {
  const { agent, desk } = setup();
  openLoggedMatter(MATTER_A);
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: MATTER_A,
    refs: [],
  });
  const other = register(desk, {
    brief: "b",
    folder: "/",
    matter: MATTER_A,
    runtime: "fake",
  });
  const matterIndex = await import("../../memory/matters/matter-index-reads");
  const read = matterIndex.readMatterById;
  let calls = 0;
  spies.push(
    spyOn(matterIndex, READ_BY_ID).mockImplementation((...args) => {
      calls += 1;
      if (calls === 2) {
        rmSync(MATTER_LOG);
      }
      return read(...args);
    })
  );
  await endAgentsOnOverMatters(desk);
  expect(calls).toBe(2);
  for (const id of [agent, other]) {
    expect(agentOf(desk.db, id)?.status).toBe("active");
    expect(currentAssignmentOf(desk.db, id)?.outcome).toBeNull();
  }
  expect(leasedAssignmentOf(desk.db, MATTER_A)).toBeDefined();
});

test("an open assignment on a merged matter follows the merge map: stays open while target is open, closes once target closes", async () => {
  const target = "matter_00000000e002";
  const { agent, desk } = setup(MATTER_A);
  openLoggedMatter(MATTER_A);
  openLoggedMatter(target);
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    into: target,
    kind: "merged_into",
    matterId: MATTER_A,
  });
  await endAgentsOnOverMatters(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("active");

  appendMatterEvent({
    at: new Date(T0 + 2 * MIN).toISOString(),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: target,
    refs: [],
  });
  await endAgentsOnOverMatters(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("ended");
  expect(currentAssignmentOf(desk.db, agent)?.outcome).toBe(
    MATTER_DONE_OUTCOME
  );
});

const ALIAS_B = "matter_00000000e002";
const MERGE_TARGET = "matter_00000000e003";

function mergedAssignments(
  chained = false,
  openedBy: "desk" | "owner" = "desk"
) {
  const { agent, desk } = setup();
  for (const id of [MATTER_A, ALIAS_B, MERGE_TARGET]) {
    openLoggedMatter(id);
  }
  const other = register(desk, {
    brief: "b",
    folder: "/",
    matter: ALIAS_B,
    runtime: "fake",
  });
  for (const [matterId, into] of [
    [MATTER_A, chained ? ALIAS_B : MERGE_TARGET],
    [ALIAS_B, MERGE_TARGET],
  ] as const) {
    appendMatterEvent({
      at: new Date(T0 + MIN).toISOString(),
      by: "code",
      into,
      kind: "merged_into",
      matterId,
    });
  }
  const first = asgOf(desk, agent);
  const second = asgOf(desk, other);
  seeding(desk.db).run(
    "update assignment set opened_by = ? where id in (?, ?)",
    [openedBy, first, second]
  );
  return { desk, first, second };
}

const handOutBookOf = (id: string, at: string) => ({
  facts: {
    decisions: [],
    dismissed: new Set<string>(),
    isHis: () => true,
    isParked: () => false,
  },
  matters: [
    {
      id,
      nextStep: { kind: "do", text: "Prepare the next delivery" } as never,
      projects: [],
      steps: [{ at, ref: "obs_00000000e003" }],
    },
  ],
});

// Regression case: merged-aliases-keep-one-assignment
for (const chained of [false, true]) {
  test(`merged-aliases-keep-one-assignment: ${chained ? "chained" : "parallel"} aliases keep first, direct target wins`, async () => {
    const { desk, first, second } = mergedAssignments(chained);
    expect(
      leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id
    ).toBe(first);
    await endAgentsOnOverMatters(desk);
    expect(assignmentOf(desk.db, first)?.closed_at).toBeNull();
    expect(assignmentOf(desk.db, second)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
    expect(matterWorkOf(desk.db, ALIAS_B)).toBeNull();
    expect(leasedAssignmentOf(desk.db, ALIAS_B)).toBeDefined();
    expect(leasedAssignmentOf(desk.db, MATTER_A)).toBeDefined();
    await endAgentsOnOverMatters(desk);
    expect(
      leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id
    ).toBe(first);

    const anotherAlias = register(desk, {
      brief: "b",
      folder: "/",
      matter: ALIAS_B,
      runtime: "fake",
    });
    seeding(desk.db).run(
      "update assignment set opened_by = 'desk' where id = ?",
      [asgOf(desk, anotherAlias)]
    );
    const direct = register(desk, {
      brief: "b",
      folder: "/",
      matter: MERGE_TARGET,
      runtime: "fake",
    });
    const winner = asgOf(desk, direct);
    await endAgentsOnOverMatters(desk);
    for (const id of [first, asgOf(desk, anotherAlias)]) {
      expect(assignmentOf(desk.db, id)?.outcome).toBe(
        MATTER_MERGED_DUPLICATE_OUTCOME
      );
    }
    expect(assignmentOf(desk.db, winner)?.closed_at).toBeNull();
    expect(agentOf(desk.db, direct)?.status).toBe("active");
    expect(leasedAssignmentOf(desk.db, MERGE_TARGET)).toBeDefined();
    expect(
      leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id
    ).toBe(winner);
  });
}

for (const target of ["closed", "missing"] as const) {
  test(`merged-aliases-keep-one-assignment: ${target} target closes all aliases with lifecycle outcome`, async () => {
    const { desk, first, second } = mergedAssignments();
    if (target === "closed") {
      appendMatterEvent({
        at: new Date(T0 + 2 * MIN).toISOString(),
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: MERGE_TARGET,
        refs: [],
      });
    } else {
      // A readable log with aliases pointing to a target absent from it.
      const events = readFileSync(MATTER_LOG, "utf8").trim().split("\n");
      writeFileSync(
        MATTER_LOG,
        `${events
          .filter((line) => {
            const e = JSON.parse(line);
            return !(e.kind === "opened" && e.matterId === MERGE_TARGET);
          })
          .join("\n")}\n`
      );
    }
    await endAgentsOnOverMatters(desk);
    for (const id of [first, second]) {
      expect(assignmentOf(desk.db, id)?.outcome).toBe(
        target === "closed" ? MATTER_DONE_OUTCOME : MATTER_MISSING_OUTCOME
      );
    }
  });
}

test("merged-aliases-keep-one-assignment: stopped direct worker cannot hide the active alias", async () => {
  const { desk, first, second } = mergedAssignments();
  const direct = register(desk, {
    brief: "b",
    folder: "/",
    matter: MERGE_TARGET,
    runtime: "fake",
  });
  seeding(desk.db).run("update agent set status = 'stopped' where id = ?", [
    direct,
  ]);
  parkAgentMatterWork(desk.db, direct);
  expect(leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id).toBe(
    first
  );
  await endAgentsOnOverMatters(desk);
  for (const id of [first, asgOf(desk, direct)]) {
    expect(assignmentOf(desk.db, id)?.closed_at).toBeNull();
  }
  expect(assignmentOf(desk.db, second)?.outcome).toBe(
    MATTER_MERGED_DUPLICATE_OUTCOME
  );
});

test("merged-aliases-keep-one-assignment: two direct assignments are never duplicate closures", async () => {
  const { desk, first, second } = mergedAssignments();
  const direct = [0, 1].map(() =>
    register(desk, {
      brief: "b",
      folder: "/",
      matter: MERGE_TARGET,
      runtime: "fake",
    })
  );
  const watch = {
    ends: false,
    expects: "payment arrives",
    triggers: [{ channels: ["payments" as const] }],
  };
  appendMatterEvent({
    at: new Date(T0 + 2 * MIN).toISOString(),
    by: "code",
    kind: "watch",
    matterId: MERGE_TARGET,
    watch,
  });
  await endAgentsOnOverMatters(desk);
  expect(readMatterById(MERGE_TARGET)?.watch).toMatchObject(watch);
  for (const id of [first, second]) {
    expect(assignmentOf(desk.db, id)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
  }
  for (const agent of direct) {
    expect(assignmentOf(desk.db, asgOf(desk, agent))?.closed_at).toBeNull();
  }
  expect(leasedAssignmentOf(desk.db, MERGE_TARGET)).toBeDefined();
});

test("merged-aliases-keep-one-assignment: owner-started alias beats a direct desk hand-out without clearing the target watch", async () => {
  const { desk, first, second } = mergedAssignments(false, "owner");
  const worker = register(desk, { brief: "b", folder: "/", runtime: "fake" });
  const handedOut = openAssignment(desk, worker, {
    matter: MERGE_TARGET,
    openedBy: "desk",
  });
  const watch = {
    ends: false,
    expects: "payment arrives",
    triggers: [{ channels: ["payments" as const] }],
  };
  appendMatterEvent({
    at: new Date(T0 + 2 * MIN).toISOString(),
    by: "code",
    kind: "watch",
    matterId: MERGE_TARGET,
    watch,
  });
  expect(leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id).toBe(
    first
  );
  await endAgentsOnOverMatters(desk);
  expect(assignmentOf(desk.db, first)?.closed_at).toBeNull();
  expect(assignmentOf(desk.db, second)?.closed_at).toBeNull();
  for (const id of [handedOut]) {
    expect(assignmentOf(desk.db, id)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
  }
  expect(readMatterById(MERGE_TARGET)?.watch).toMatchObject(watch);
  expect(leasedAssignmentOf(desk.db, MATTER_A)).toBeDefined();
  expect(leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id).toBe(
    first
  );
  await endAgentsOnOverMatters(desk);
  expect(assignmentOf(desk.db, first)?.closed_at).toBeNull();
  const at = new Date(T0 + 3 * MIN).toISOString();
  setSystemTime(new Date(at));
  appendMatterEvent({
    at,
    by: "owner",
    kind: "step",
    matterId: MERGE_TARGET,
    owes: "life",
    refs: [],
    text: "Prepare the next delivery",
  });
  let reads = 0;
  expect(
    await assignNextMatters(desk, () => {
      reads += 1;
      return Promise.resolve(handOutBookOf(MERGE_TARGET, at));
    })
  ).toEqual([]);
  expect(reads).toBe(1);
  expect(matterWorkOf(desk.db, MATTER_A)?.lease).toBe("idle");
  const wakeReads = await import("../../agent-service-reads/matter-wake-reads");
  spies.push(spyOn(wakeReads, "leasedAssignmentOf").mockReturnValue(undefined));
  setSystemTime(new Date(clock().getTime() + 11 * MIN));
  expect(
    await assignNextMatters(desk, async () => handOutBookOf(MERGE_TARGET, at))
  ).toHaveLength(1);
});

test("merged-aliases-keep-one-assignment: both owner-started aliases stay open", async () => {
  const { desk, first, second } = mergedAssignments(false, "owner");
  await endAgentsOnOverMatters(desk);
  for (const id of [first, second]) {
    expect(assignmentOf(desk.db, id)?.closed_at).toBeNull();
  }
  expect(leasedAssignmentOf(desk.db, MERGE_TARGET, readMergedInto())?.id).toBe(
    first
  );
});

// Compound: the hand-out must refuse every id that wake routing gives to a live carrier.
for (const chained of [false, true]) {
  for (const id of [MATTER_A, ALIAS_B, MERGE_TARGET]) {
    test(`merged-aliases-keep-one-assignment: hand-out refuses ${id} (${chained ? "chain" : "parallel"})`, async () => {
      const { desk, first } = mergedAssignments(chained);
      await endAgentsOnOverMatters(desk);
      const deskRead = await import(
        "../../agent-service-reads/agent-service-read"
      );
      // Isolate the lease guard even for the carrier's own id, which also has an assignment hold.
      spies.push(spyOn(deskRead, "heldByAgents").mockReturnValue([]));
      expect(matterWorkOf(desk.db, MATTER_A)?.lease).toBe("idle");
      expect(leasedAssignmentOf(desk.db, id)?.id).toBe(first);
      expect(
        await assignNextMatters(desk, async () =>
          handOutBookOf(id, clock().toISOString())
        )
      ).toEqual([]);
      const wakeReads = await import(
        "../../agent-service-reads/matter-wake-reads"
      );
      spies.push(
        spyOn(wakeReads, "leasedAssignmentOf").mockReturnValue(undefined)
      );
      setSystemTime(new Date(clock().getTime() + 11 * MIN));
      expect(
        await assignNextMatters(desk, async () =>
          handOutBookOf(id, clock().toISOString())
        )
      ).toHaveLength(1);
    });
  }
}

test("merged-aliases-keep-one-assignment: null after a proposed duplicate discards every closure", async () => {
  const { desk, first, second } = mergedAssignments();
  register(desk, {
    brief: "b",
    folder: "/",
    matter: MERGE_TARGET,
    runtime: "fake",
  });
  const matterIndex = await import("../../memory/matters/matter-index-reads");
  const read = matterIndex.readMatterById;
  let calls = 0;
  spies.push(
    spyOn(matterIndex, READ_BY_ID).mockImplementation((...args) => {
      calls += 1;
      return calls === 2 ? null : read(...args);
    })
  );
  await endAgentsOnOverMatters(desk);
  expect(calls).toBe(2);
  for (const id of [first, second]) {
    expect(assignmentOf(desk.db, id)?.closed_at).toBeNull();
  }
  expect(leasedAssignmentOf(desk.db, MATTER_A)).toBeDefined();
  expect(leasedAssignmentOf(desk.db, ALIAS_B)).toBeDefined();
});

test("matterEndOutcomeOf: closed ends any, closing only desk-opened, open neither, missing closes with explicit outcome", () => {
  const of = (m: Pick<MatterNow, "lifecycle" | "mergedInto"> | undefined) =>
    (["owner", "desk"] as const).map((openedBy) =>
      matterEndOutcomeOf(openedBy, m as MatterNow | undefined)
    );
  expect(of({ lifecycle: "closed" })).toEqual([
    MATTER_DONE_OUTCOME,
    MATTER_DONE_OUTCOME,
  ]);
  expect(of({ lifecycle: "closing" })).toEqual([null, MATTER_OVER_OUTCOME]);
  expect(of({ lifecycle: "open" })).toEqual([null, null]);
  expect(of(undefined)).toEqual([
    MATTER_MISSING_OUTCOME,
    MATTER_MISSING_OUTCOME,
  ]);
});

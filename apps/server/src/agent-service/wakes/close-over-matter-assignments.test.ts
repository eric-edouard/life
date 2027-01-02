import { afterEach, expect, test as it, setSystemTime, spyOn } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { matterWorkOf } from "../../agent-service-reads/move-read";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { clock, DAY, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { asksFor } from "../../host/acts/asks";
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
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { on } from "../test-support/test-agent-service";
import { asgOf, seeding } from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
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
  const agentService: AgentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-net-")), "agent-service.sqlite")
    ),
    runtimes: { fake: fakeRuntime().runtime },
    sources: [
      {
        incoming: (from = 0) => ({
          end: messages.length + 1,
          rows: messages
            .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
            .filter((r) => r.row >= from),
        }),
        kind: "chat",
        label: "WhatsApp",
        name: "whatsapp",
        read: () => messages,
        onMap: false,
        silentAfter: 0,
      },
    ],
  };
  let page = asksFor(AGENT_SERVICE_ID);
  while (page.asks.length > 0) {
    page = asksFor(AGENT_SERVICE_ID, page.cursor);
  }
  saveCursor(agentService.db, "asks", page.cursor);
  const agent = register(agentService, {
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
  return { agent, agentService, write };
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
        s.startsWith("person:") ? s.replace("-voice", "") : s,
      resolve: (s: string) => (s === "Test Ana" ? "person:ana" : null),
      truth: {
        ...basePeople.truth,
        people: [],
        projects: [],
      },
    })
  );
}

// Regression case: one-watch-retire-matter-net-wakes
it("one-watch-retire-matter-net-wakes: pollMessages queues only explicit wait matches and never emits matter.related wide-net wakes", async () => {
  await mockPeople();
  const { agent, agentService, write } = setup();
  openLoggedMatter(MATTER_A);
  seeding(agentService.db).run(
    "update assignment set wait_events = ? where agent_id = ?",
    [JSON.stringify([{ chat: "Test Ana", from_me: false }]), agent]
  );
  await pollMessages(agentService, readPeopleOnce());
  const fromAna = write("Test Ana", "ok");
  write("Test Shop", "The beads are ready for pickup on Friday");
  write("Test Bob", "Dinner tonight? The plumber came by");
  await pollMessages(agentService, readPeopleOnce());
  const events = queuedEvents(agentService.db, asgOf(agentService, agent));
  expect(events.map((e) => [e.name, e.event_id])).toEqual([
    ["message.received", fromAna],
  ]);
});

it("set_assignment_wake_conditions on a matter assignment writes the matter's watch event in matter-log.jsonl, and closing it by code releases the lease", async () => {
  const { agent, agentService } = setup();
  const matterId = "matter_00000000c299";
  const now = clock().toISOString();
  openLoggedMatter(matterId, now);
  const asgId = openAssignment(agentService, agent, {
    matter: matterId,
    openedBy: "agent_service",
  });
  const asg = agentService.db
    .query<ReturnType<typeof on>, [string]>(
      "select * from assignment where id = ?"
    )
    .get(asgId);
  if (!asg) {
    throw new Error("missing assignment");
  }
  const until = new Date(T0 + DAY).toISOString();
  const set = await setAssignmentWakeConditions(agentService, asg, {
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
    triggers: [{ chat: "chat-shop", from_me: false }],
    until,
  });

  // Closing the log-only matter by code closes its assignment and releases its `matter_work` lease.
  expect(activeAssignmentOfMatter(agentService.db, matterId)).toBeDefined();
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    ending: "done",
    kind: "closed",
    matterId,
    refs: [{ at: new Date(T0 + MIN).toISOString(), ref: "msg:whatsapp|done1" }],
  });
  await endAgentsOnOverMatters(agentService);
  expect(activeAssignmentOfMatter(agentService.db, matterId)).toBeUndefined();
  const closedAsg = agentService.db
    .query<{ outcome: string | null }, [string]>(
      "select outcome from assignment where id = ?"
    )
    .get(asgId);
  expect(closedAsg?.outcome).toBe(MATTER_DONE_OUTCOME);
});

it("a closing matter ends an automatically assigned agent as over while his own keeps going; closing the matter ends both", async () => {
  const { agent, agentService } = setup();
  openLoggedMatter(MATTER_A);
  const handed = register(agentService, {
    brief: "b",
    folder: "/",
    matter: MATTER_A,
    runtime: "fake",
  });
  seeding(agentService.db).run(
    "update assignment set opened_by = 'agent_service' where agent_id = ?",
    [handed]
  );
  for (const id of [agent, handed]) {
    seeding(agentService.db).run(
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
  await tick(agentService);
  expect(agentOf(agentService.db, agent)?.status).toBe("active");
  expect(agentOf(agentService.db, handed)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, handed)?.outcome).toBe(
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
  await tick(agentService);
  expect(agentOf(agentService.db, agent)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, agent)?.outcome).toBe(
    MATTER_DONE_OUTCOME
  );
});

// Regression case: assignment-on-missing-matter-closes
it("assignment-on-missing-matter-closes: an open assignment whose matter is absent from the log closes with an explicit outcome", async () => {
  const missing = "matter_00000000dead";
  const { agent, agentService } = setup(missing);
  openLoggedMatter(MATTER_A);
  const asgId = asgOf(agentService, agent);
  expect(activeAssignmentOfMatter(agentService.db, missing)).toBeDefined();
  await endAgentsOnOverMatters(agentService);
  expect(activeAssignmentOfMatter(agentService.db, missing)).toBeUndefined();
  expect(agentOf(agentService.db, agent)?.status).toBe("ended");
  const closedAsg = agentService.db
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
  it(`missing-matter-log-closes-nothing: ${unavailable} log preserves assignments and leases`, async () => {
    const missing = "matter_00000000dead";
    const { agent, agentService } = setup(missing);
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
      await endAgentsOnOverMatters(agentService);
      expect(agentOf(agentService.db, agent)?.status).toBe("active");
      expect(currentAssignmentOf(agentService.db, agent)?.outcome).toBeNull();
      expect(activeAssignmentOfMatter(agentService.db, missing)).toBeDefined();
    } finally {
      if (unavailable === "unreadable") {
        chmodSync(MATTER_LOG, 0o600);
      }
    }
  });
}

// Regression case: log-vanishes-mid-tick-closes-nothing
it("log-vanishes-mid-tick-closes-nothing: an unavailable read discards closures already found in the tick", async () => {
  const { agent, agentService } = setup();
  openLoggedMatter(MATTER_A);
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: MATTER_A,
    refs: [],
  });
  const other = register(agentService, {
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
  await endAgentsOnOverMatters(agentService);
  expect(calls).toBe(2);
  for (const id of [agent, other]) {
    expect(agentOf(agentService.db, id)?.status).toBe("active");
    expect(currentAssignmentOf(agentService.db, id)?.outcome).toBeNull();
  }
  expect(activeAssignmentOfMatter(agentService.db, MATTER_A)).toBeDefined();
});

it("an open assignment on a merged matter follows the merge map: stays open while target is open, closes once target closes", async () => {
  const target = "matter_00000000e002";
  const { agent, agentService } = setup(MATTER_A);
  openLoggedMatter(MATTER_A);
  openLoggedMatter(target);
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    into: target,
    kind: "merged_into",
    matterId: MATTER_A,
  });
  await endAgentsOnOverMatters(agentService);
  expect(agentOf(agentService.db, agent)?.status).toBe("active");

  appendMatterEvent({
    at: new Date(T0 + 2 * MIN).toISOString(),
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: target,
    refs: [],
  });
  await endAgentsOnOverMatters(agentService);
  expect(agentOf(agentService.db, agent)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, agent)?.outcome).toBe(
    MATTER_DONE_OUTCOME
  );
});

const ALIAS_B = "matter_00000000e002";
const MERGE_TARGET = "matter_00000000e003";

function mergedAssignments(
  chained = false,
  openedBy: "agent_service" | "owner" = "agent_service"
) {
  const { agent, agentService } = setup();
  for (const id of [MATTER_A, ALIAS_B, MERGE_TARGET]) {
    openLoggedMatter(id);
  }
  const other = register(agentService, {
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
  const first = asgOf(agentService, agent);
  const second = asgOf(agentService, other);
  seeding(agentService.db).run(
    "update assignment set opened_by = ? where id in (?, ?)",
    [openedBy, first, second]
  );
  return { agentService, first, second };
}

// Regression case: merged-aliases-keep-one-assignment
for (const chained of [false, true]) {
  it(`merged-aliases-keep-one-assignment: ${chained ? "chained" : "parallel"} aliases keep first, direct target wins`, async () => {
    const { agentService, first, second } = mergedAssignments(chained);
    expect(
      activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
        ?.id
    ).toBe(first);
    await endAgentsOnOverMatters(agentService);
    expect(assignmentOf(agentService.db, first)?.closed_at).toBeNull();
    expect(assignmentOf(agentService.db, second)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
    expect(matterWorkOf(agentService.db, ALIAS_B)).toBeNull();
    expect(activeAssignmentOfMatter(agentService.db, ALIAS_B)).toBeDefined();
    expect(activeAssignmentOfMatter(agentService.db, MATTER_A)).toBeDefined();
    await endAgentsOnOverMatters(agentService);
    expect(
      activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
        ?.id
    ).toBe(first);

    const anotherAlias = register(agentService, {
      brief: "b",
      folder: "/",
      matter: ALIAS_B,
      runtime: "fake",
    });
    seeding(agentService.db).run(
      "update assignment set opened_by = 'agent_service' where id = ?",
      [asgOf(agentService, anotherAlias)]
    );
    const direct = register(agentService, {
      brief: "b",
      folder: "/",
      matter: MERGE_TARGET,
      runtime: "fake",
    });
    const winner = asgOf(agentService, direct);
    await endAgentsOnOverMatters(agentService);
    for (const id of [first, asgOf(agentService, anotherAlias)]) {
      expect(assignmentOf(agentService.db, id)?.outcome).toBe(
        MATTER_MERGED_DUPLICATE_OUTCOME
      );
    }
    expect(assignmentOf(agentService.db, winner)?.closed_at).toBeNull();
    expect(agentOf(agentService.db, direct)?.status).toBe("active");
    expect(
      activeAssignmentOfMatter(agentService.db, MERGE_TARGET)
    ).toBeDefined();
    expect(
      activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
        ?.id
    ).toBe(winner);
  });
}

for (const target of ["closed", "missing"] as const) {
  it(`merged-aliases-keep-one-assignment: ${target} target closes all aliases with lifecycle outcome`, async () => {
    const { agentService, first, second } = mergedAssignments();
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
      const MatterLogLine = z.object({
        kind: z.string(),
        matterId: z.string().optional(),
      });
      writeFileSync(
        MATTER_LOG,
        `${events
          .filter((line) => {
            const e = MatterLogLine.parse(JSON.parse(line));
            return !(e.kind === "opened" && e.matterId === MERGE_TARGET);
          })
          .join("\n")}\n`
      );
    }
    await endAgentsOnOverMatters(agentService);
    for (const id of [first, second]) {
      expect(assignmentOf(agentService.db, id)?.outcome).toBe(
        target === "closed" ? MATTER_DONE_OUTCOME : MATTER_MISSING_OUTCOME
      );
    }
  });
}

it("merged-aliases-keep-one-assignment: stopped direct worker cannot hide the active alias", async () => {
  const { agentService, first, second } = mergedAssignments();
  const direct = register(agentService, {
    brief: "b",
    folder: "/",
    matter: MERGE_TARGET,
    runtime: "fake",
  });
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [direct]
  );
  expect(
    activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
      ?.id
  ).toBe(first);
  await endAgentsOnOverMatters(agentService);
  for (const id of [first, asgOf(agentService, direct)]) {
    expect(assignmentOf(agentService.db, id)?.closed_at).toBeNull();
  }
  expect(assignmentOf(agentService.db, second)?.outcome).toBe(
    MATTER_MERGED_DUPLICATE_OUTCOME
  );
});

it("merged-aliases-keep-one-assignment: two direct assignments are never duplicate closures", async () => {
  const { agentService, first, second } = mergedAssignments();
  const direct = [0, 1].map(() =>
    register(agentService, {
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
  await endAgentsOnOverMatters(agentService);
  expect(readMatterById(MERGE_TARGET)?.watch).toMatchObject(watch);
  for (const id of [first, second]) {
    expect(assignmentOf(agentService.db, id)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
  }
  for (const agent of direct) {
    expect(
      assignmentOf(agentService.db, asgOf(agentService, agent))?.closed_at
    ).toBeNull();
  }
  expect(activeAssignmentOfMatter(agentService.db, MERGE_TARGET)).toBeDefined();
});

it("merged-aliases-keep-one-assignment: owner-started alias beats an assignment made by the agent service without clearing the target watch", async () => {
  const { agentService, first, second } = mergedAssignments(false, "owner");
  const worker = register(agentService, {
    brief: "b",
    folder: "/",
    runtime: "fake",
  });
  const handedOut = openAssignment(agentService, worker, {
    matter: MERGE_TARGET,
    openedBy: "agent_service",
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
  expect(
    activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
      ?.id
  ).toBe(first);
  await endAgentsOnOverMatters(agentService);
  expect(assignmentOf(agentService.db, first)?.closed_at).toBeNull();
  expect(assignmentOf(agentService.db, second)?.closed_at).toBeNull();
  for (const id of [handedOut]) {
    expect(assignmentOf(agentService.db, id)?.outcome).toBe(
      MATTER_MERGED_DUPLICATE_OUTCOME
    );
  }
  expect(readMatterById(MERGE_TARGET)?.watch).toMatchObject(watch);
  expect(activeAssignmentOfMatter(agentService.db, MATTER_A)).toBeDefined();
  expect(
    activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
      ?.id
  ).toBe(first);
  await endAgentsOnOverMatters(agentService);
  expect(assignmentOf(agentService.db, first)?.closed_at).toBeNull();
  expect(matterWorkOf(agentService.db, MATTER_A)?.lease).toBe("idle");
});

it("merged-aliases-keep-one-assignment: both owner-started aliases stay open", async () => {
  const { agentService, first, second } = mergedAssignments(false, "owner");
  await endAgentsOnOverMatters(agentService);
  for (const id of [first, second]) {
    expect(assignmentOf(agentService.db, id)?.closed_at).toBeNull();
  }
  expect(
    activeAssignmentOfMatter(agentService.db, MERGE_TARGET, readMergedInto())
      ?.id
  ).toBe(first);
});

it("merged-aliases-keep-one-assignment: null after a proposed duplicate discards every closure", async () => {
  const { agentService, first, second } = mergedAssignments();
  register(agentService, {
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
  await endAgentsOnOverMatters(agentService);
  expect(calls).toBe(2);
  for (const id of [first, second]) {
    expect(assignmentOf(agentService.db, id)?.closed_at).toBeNull();
  }
  expect(activeAssignmentOfMatter(agentService.db, MATTER_A)).toBeDefined();
  expect(activeAssignmentOfMatter(agentService.db, ALIAS_B)).toBeDefined();
});

it("matterEndOutcomeOf: closed ends any, closing only assignments opened by the agent service, open neither, missing closes with explicit outcome", () => {
  const of = (m: Pick<MatterNow, "lifecycle" | "mergedInto"> | undefined) =>
    (["owner", "agent_service"] as const).map((openedBy) =>
      matterEndOutcomeOf(openedBy, m)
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

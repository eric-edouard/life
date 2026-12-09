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
import { clock, DAY, MIN } from "../../core/clock";
import { DESK_AGENT } from "../../core/names";
import {
  agentOf,
  currentAssignmentOf,
  queuedEvents,
} from "../../desk-store/desk-read";
import { hasLiveMatterLease } from "../../desk-store/move-read";
import type { ListenedSource } from "../../events/events";
import { asksFor } from "../../host/asks";
import { MATTER_OVER_OUTCOME } from "../../memory/matters/held-matters";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { readMatterByIdIndexed } from "../../memory/matters/matter-index";
import { MATTER_LOG } from "../../memory/memory-files";
import type { MatterNow } from "../../records/matter-event";
import type { SourceEvent } from "../../records/source";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import { tick } from "../desk-tick";
import { type Desk, openDesk, saveCursor } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { asgOf, type on } from "../test-support/test-desk";
import { pollMessages, readPeopleOnce } from "./desk-polls";
import {
  endAgentsOnOverMatters,
  MATTER_DONE_OUTCOME,
  MATTER_MISSING_OUTCOME,
  matterEndOutcomeOf,
} from "./matter-net";

// `matter-net.ts` is retired as a waker (#2443, C2): no more embedding `matter.related` wakes.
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
  const desk: Desk = {
    db: openDesk(join(mkdtempSync(join(tmpdir(), "life-net-")), "desk.sqlite")),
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
  let page = asksFor(DESK_AGENT);
  while (page.asks.length > 0) {
    page = asksFor(DESK_AGENT, page.cursor);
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
  const who = await import("../../memory/who");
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
  desk.db.run("update assignment set wait_events = ? where agent_id = ?", [
    JSON.stringify([{ chat: "Test Ana", from_me: false }]),
    agent,
  ]);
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

test("set_wait on a matter assignment writes the matter's watch event in matter-log.jsonl, and closing it by code releases the lease", async () => {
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

  const afterWatch = readMatterByIdIndexed(matterId);
  expect(afterWatch?.watch).toEqual({
    ends: false,
    expects: "Waiting for shop delivery confirmation",
    since: now,
    // No deadline: the assignment's `wait_until` is its one.
    triggers: [{ chat: "chat-shop", from_me: false }],
  });

  // Closing the log-only matter by code closes its assignment and releases its `matter_work` lease.
  expect(hasLiveMatterLease(desk.db, matterId)).toBe(true);
  appendMatterEvent({
    at: new Date(T0 + MIN).toISOString(),
    by: "code",
    ending: "done",
    kind: "closed",
    matterId,
    refs: [{ at: new Date(T0 + MIN).toISOString(), ref: "msg:whatsapp|done1" }],
  });
  await endAgentsOnOverMatters(desk);
  expect(hasLiveMatterLease(desk.db, matterId)).toBe(false);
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
  desk.db.run("update assignment set opened_by = 'desk' where agent_id = ?", [
    handed,
  ]);
  for (const id of [agent, handed]) {
    desk.db.run("update assignment set wait_until = ? where agent_id = ?", [
      new Date(T0 + DAY).toISOString(),
      id,
    ]);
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
  expect(hasLiveMatterLease(desk.db, missing)).toBe(true);
  await endAgentsOnOverMatters(desk);
  expect(hasLiveMatterLease(desk.db, missing)).toBe(false);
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
    expect(readMatterByIdIndexed(MATTER_A)).toBeDefined();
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
      expect(hasLiveMatterLease(desk.db, missing)).toBe(true);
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
  const matterIndex = await import("../../memory/matters/matter-index");
  const read = matterIndex.readMatterByIdIndexed;
  let calls = 0;
  spies.push(
    spyOn(matterIndex, "readMatterByIdIndexed").mockImplementation(
      (...args) => {
        calls += 1;
        if (calls === 2) {
          rmSync(MATTER_LOG);
        }
        return read(...args);
      }
    )
  );
  await endAgentsOnOverMatters(desk);
  expect(calls).toBe(2);
  for (const id of [agent, other]) {
    expect(agentOf(desk.db, id)?.status).toBe("active");
    expect(currentAssignmentOf(desk.db, id)?.outcome).toBeNull();
  }
  expect(hasLiveMatterLease(desk.db, MATTER_A)).toBe(true);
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

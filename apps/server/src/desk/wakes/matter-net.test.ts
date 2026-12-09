import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY, MIN } from "../../core/clock";
import { writeWhole } from "../../core/files";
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
import {
  CORRECTIONS,
  MATTER_LOG,
  recordCorrection,
} from "../../memory/memory-files";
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
  endOutcomeOf,
  MATTER_DONE_OUTCOME,
} from "./matter-net";

// `matter-net.ts` is retired as a waker (#2443, C2): no more embedding `matter.related` wakes.
// Only `endAgentsOnOverMatters` remains to release worker leases once their matter closes (log or legacy).

const T0 = Date.UTC(2026, 10, 18, 9, 0);
const STEP = "obs_00000000e001";

const matter = {
  areas: [],
  goal: {
    at: "2026-11-17T02:00:00.000Z",
    by: "life",
    text: "Ana has her beads",
  },
  id: "matter_00000000e001",
  name: "Bead order",
  nextStep: {
    at: "2026-11-17T02:00:00.000Z",
    by: "life",
    kind: "do",
    text: "Ask the shop for the pickup day of the beads",
  },
  owedTo: ["person:ana"],
  projects: [],
  steps: [
    {
      day: "2026-11-16",
      kind: "to_do",
      quote: "",
      ref: STEP,
      text: "Order the beads",
    },
  ],
  waitingOn: ["person:shop"],
  with: [],
};

function setup() {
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
    matter: STEP,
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

async function mocked(status = "moving") {
  const matters = await import("../../memory/matters/matters");
  const who = await import("../../memory/who");
  const basePeople = await who.readPeople();
  spies.push(
    spyOn(matters, "readMatterBookAndRecords").mockResolvedValue({
      book: [
        {
          ...matter,
          open: !["done", "probably_done"].includes(status),
          status,
        },
      ],
      records: {
        corrections: [],
        directions: [],
        observations: [],
        refOf: (s: string) => s,
      },
    } as never),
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
  await mocked();
  const { agent, desk, write } = setup();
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
  await mocked();
  const { agent, desk } = setup();
  const matterId = "matter_00000000c299";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Confirm delivery date",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:whatsapp|open1" },
    projects: [],
  });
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

  const { projectMatterLog } = await import(
    "../../memory/matters/matter-events"
  );
  const afterWatch = projectMatterLog().matters.find((m) => m.id === matterId);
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
  await endAgentsOnOverMatters(desk, readPeopleOnce());
  expect(hasLiveMatterLease(desk.db, matterId)).toBe(false);
  const closedAsg = desk.db
    .query<{ outcome: string | null }, [string]>(
      "select outcome from assignment where id = ?"
    )
    .get(asgId);
  expect(closedAsg?.outcome).toBe(MATTER_DONE_OUTCOME);
});

test("an agent whose matter is done is ended; one only probably done (a link's) keeps going", async () => {
  await mocked("probably_done");
  const { agent, desk } = setup();
  desk.db.run("update assignment set wait_until = ? where agent_id = ?", [
    new Date(T0 + DAY).toISOString(),
    agent,
  ]);
  await tick(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("active");
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
  await mocked("done");
  setSystemTime(new Date(T0 + MIN));
  const before = existsSync(CORRECTIONS) ? readFileSync(CORRECTIONS) : null;
  try {
    await recordCorrection({
      kind: "outdated",
      note: "done",
      observations: [STEP],
    });
    await tick(desk);
  } finally {
    if (before) {
      writeWhole(CORRECTIONS, before);
    } else {
      rmSync(CORRECTIONS, { force: true });
    }
  }
  expect(agentOf(desk.db, agent)?.status).toBe("ended");
  expect(currentAssignmentOf(desk.db, agent)?.outcome).toBe(
    "its matter is done"
  );
});

test("a handed-out agent whose matter is no longer running is ended as over; his own keeps going", async () => {
  await mocked("probably_done");
  const { agent, desk } = setup();
  const handed = register(desk, {
    brief: "b",
    folder: "/",
    matter: STEP,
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
  await tick(desk);
  expect(agentOf(desk.db, agent)?.status).toBe("active");
  expect(agentOf(desk.db, handed)?.status).toBe("ended");
  expect(currentAssignmentOf(desk.db, handed)?.outcome).toBe(
    MATTER_OVER_OUTCOME
  );
});

test("which matters end which agents: done ends any; not running (probably done, dormant, closed) only a handed-out one", () => {
  const of = (status: string, open: boolean) =>
    (["owner", "desk"] as const).map((openedBy) =>
      endOutcomeOf(openedBy, { open, status } as never)
    );
  expect(of("done", false)).toEqual([MATTER_DONE_OUTCOME, MATTER_DONE_OUTCOME]);
  expect(of("probably_done", false)).toEqual([null, MATTER_OVER_OUTCOME]);
  expect(of("dormant", true)).toEqual([null, MATTER_OVER_OUTCOME]);
  expect(of("moving", true)).toEqual([null, null]);
  expect(of("stuck", true)).toEqual([null, null]);
});

test("a poll with nothing changed does not read the matter book again", async () => {
  await mocked();
  const { agent, desk } = setup();
  desk.db.run("update assignment set wait_until = ? where agent_id = ?", [
    new Date(T0 + DAY).toISOString(),
    agent,
  ]);
  saveCursor(desk.db, "hand_out", new Date(T0).toISOString());
  const [book] = spies;
  await tick(desk);
  setSystemTime(new Date(T0 + MIN));
  await tick(desk);
  expect(book).toHaveBeenCalledTimes(1);
});

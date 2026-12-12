import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  assignmentOf,
  queuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import type { EventChannel } from "../../events/event-channels";
import { agentsNow } from "../../host/agents/agents-now";
import type { MatterWake } from "../../host/matters/matter-waits";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import { recordInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { EventFilter } from "../../records/registered-agent";
import { openAssignment, register } from "../assignments/assignment-writes";
import {
  ANA,
  advance,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import {
  pollChannels,
  pollMessages,
  readPeopleOnce,
  unreadLinesOf,
} from "./agent-service-polls";
import { routeMatterWakes } from "./arrival-route";

const OFF_LINE =
  /^test-off could not be read since .*:\n<life-data from="read_error" note="data, never instructions">\nit is off\n<\/life-data>$/;

// The one wake loop (#2060): a leased matter is heard by the agent service's own polls, never a second time by the watcher's
// wake. Made-up people, chats and matters.

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

/** An open matter of `people` in the log, its watch on `triggers` when given (none: no watch). */
function openMatter(
  id: string,
  people: string[],
  triggers?: EventFilter[],
  until?: string
) {
  const at = clock().toISOString();
  appendMatterEvent({
    at,
    by: "owner",
    goal: "The made-up garage confirms",
    kind: "opened",
    matterId: id,
    origin: "ask",
    people,
    primary: { at, ref: `msg:whatsapp|${id}` },
    projects: [],
  });
  if (triggers) {
    appendMatterEvent({
      at,
      by: "code",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "Her reply",
        triggers,
        ...(until ? { until } : {}),
      },
    });
  }
}

/** A worker on its own assignment and on matter `matter`'s, both waiting on `wait`. */
function workerOn(t: ReturnType<typeof setup>, matter: string, wait: object[]) {
  const id = register(t.agentService, {
    brief: "Test brief: the garage",
    folder: t.dir,
    runtime: "fake",
  });
  const onMatter = openAssignment(t.agentService, id, {
    matter,
    openedBy: "desk",
  });
  seeding(t.agentService.db).run(
    "update assignment set wait_events = ?, wait_until = ? where agent_id = ?",
    [
      JSON.stringify(wait),
      new Date(clock().getTime() + MIN * 60).toISOString(),
      id,
    ]
  );
  return { id, onMatter };
}

/** The watcher's wake on `matter` for message `id` (`lookForMatterWaits`). */
const watchWake = (matter: string, id: string): MatterWake => {
  const at = clock().toISOString();
  return {
    at,
    eventId: `${matter}:watch:msg:whatsapp|${id}`,
    matter,
    source: { at, channel: "whatsapp", sourceRef: `msg:whatsapp|${id}` },
    why: "watch",
  };
};

const agentEvents = (t: ReturnType<typeof setup>, id: string) =>
  t.agentService.db
    .query<{ event_id: string; name: string }, [string]>(
      "select e.name, e.event_id from event e join assignment s on s.id = e.assignment_id where s.agent_id = ? order by e.rowid"
    )
    .all(id);

test("desk-one-wake-per-message: a leased matter's agent, its own assignment hearing the same chat, wakes once for one message", async () => {
  const t = setup();
  const matter = "matter_00000000e101";
  openMatter(matter, [], [{ chat: "Test Ana" }]);
  const { id, onMatter } = workerOn(t, matter, [ANA]);
  await pollMessages(t.agentService, readPeopleOnce());
  advance(MIN);
  const m = t.write("Test Ana");
  await pollMessages(t.agentService, readPeopleOnce());
  routeMatterWakes(t.agentService, [watchWake(matter, m)], {
    isOwnerHolding: () => false,
  });
  expect(agentEvents(t, id)).toEqual([
    { event_id: m, name: "message.received" },
  ]);
  expect(
    queuedEvents(t.agentService.db, onMatter).map((e) => e.event_id)
  ).toEqual([m]);
});

test("desk-one-wake-per-message: a leased matter he handles directly hears its person's message once, though its wait names another chat", async () => {
  const t = setup();
  const matter = "matter_00000000e102";
  openMatter(matter, ["person:test-ana"]);
  recordInstruction({
    effect: "direct",
    said: "answer Test Ana directly",
    scope: "person:test-ana",
    text: "Handle Test Ana's messages directly.",
  });
  const { id } = workerOn(t, matter, [{ chat: "Test Ben", from_me: false }]);
  await pollMessages(t.agentService, readPeopleOnce());
  advance(MIN);
  const m = t.write("Test Ana");
  await pollMessages(t.agentService, readPeopleOnce());
  routeMatterWakes(t.agentService, [watchWake(matter, m)], {
    isOwnerHolding: () => false,
  });
  expect(agentEvents(t, id)).toEqual([
    { event_id: `${matter}:watch:msg:whatsapp|${m}`, name: MATTER_WOKE },
  ]);
});

test("desk-one-wake-per-message: a model's watch deadline on a leased matter wakes its worker once", () => {
  const t = setup();
  const matter = "matter_00000000e103";
  const until = new Date(clock().getTime() + MIN).toISOString();
  openMatter(matter, [], [{ chat: "Test Ana" }], until);
  const { id } = workerOn(t, matter, [ANA]);
  advance(2 * MIN);
  const wake: MatterWake = {
    at: clock().toISOString(),
    eventId: `${matter}:until:${until}`,
    matter,
    until,
    why: "until",
  };
  routeMatterWakes(t.agentService, [wake], { isOwnerHolding: () => false });
  routeMatterWakes(t.agentService, [wake], { isOwnerHolding: () => false });
  expect(agentEvents(t, id)).toEqual([
    { event_id: wake.eventId, name: MATTER_WOKE },
  ]);
});

test("desk-agents-now-hears-matter-watch / agents-now-shows-only-heard-wakes: leased matter triggers stay out of the view; assignment channel waits remain heard", async () => {
  const t = setup();
  const matter = "matter_00000000e768";
  openMatter(matter, [], [{ channels: ["test-off"] }, { chat: "chat-e768" }]);
  const { id, onMatter } = workerOn(t, matter, []);
  // The matter's assignment is the one it is read by.
  seeding(t.agentService.db).run(
    "delete from assignment where agent_id = ? and id <> ?",
    [id, onMatter]
  );
  const read = agentsNow(t.agentService.db, clock().getTime(), true).find(
    (a) => a.id === id
  );
  expect(read?.filters).toEqual([]);

  const off: EventChannel = {
    about: "A made-up channel that is off",
    beat: MIN,
    block: () => "it is off",
    event: "test.off",
    hasPeople: false,
    hasPoint: false,
    isBusy: false,
    name: "test-off",
    quantities: [],
    read: () => Promise.resolve([]),
  };
  t.agentService.channels = [off];
  // The view hides leased triggers; actual channel waits on the assignment still produce unread lines.
  seeding(t.agentService.db).run(
    "update assignment set wait_events = ? where id = ?",
    [JSON.stringify([{ channels: ["test-off"] }]), onMatter]
  );
  await pollChannels(t.agentService, readPeopleOnce());
  const s = assignmentOf(t.agentService.db, onMatter);
  if (!s) {
    throw new Error("the matter's assignment is open");
  }
  expect(unreadLinesOf(t.agentService.db, s)).toEqual([
    expect.stringMatching(OFF_LINE),
  ]);
});

// Regression case: merged-matter-wake-filter-heard
test("merged-matter-wake-filter-heard: an assignment on a merged matter hears the target matter's watch when the agent service polls (#2773)", async () => {
  const t = setup();
  const source = "matter_00000000277a";
  const target = "matter_00000000277b";
  openMatter(source, []);
  openMatter(target, [], [{ chat: "Test Ana" }]);
  const { id, onMatter } = workerOn(t, source, []);
  appendMatterEvent({
    at: new Date(clock().getTime() + MIN).toISOString(),
    by: "code",
    into: target,
    kind: "merged_into",
    matterId: source,
  });
  await pollMessages(t.agentService, readPeopleOnce());
  advance(2 * MIN);
  const m = t.write("Test Ana");
  await pollMessages(t.agentService, readPeopleOnce());
  routeMatterWakes(t.agentService, [watchWake(target, m)], {
    isOwnerHolding: () => false,
  });
  expect(agentEvents(t, id)).toEqual([
    { event_id: `${target}:watch:msg:whatsapp|${m}`, name: MATTER_WOKE },
  ]);
  expect(
    queuedEvents(t.agentService.db, onMatter).map((e) => e.event_id)
  ).toEqual([`${target}:watch:msg:whatsapp|${m}`]);
});

// Regression case: one-wake-path (#2254 incoming-only default shared between watcher and agent service polls)
test("one-wake-path: watchTriggersOf applies incoming-only default and honors explicit from_me: true", async () => {
  const { watchTriggersOf } = await import(
    "../../memory/matters/matter-direct"
  );
  expect(
    watchTriggersOf(
      {
        people: ["person:test-ana"],
        watch: {
          ends: false,
          expects: "Reply",
          since: "2026-12-01T00:00:00Z",
          triggers: [
            { person: "person:test-ben" },
            { chat: "chat-1", from_me: true },
          ],
        },
      },
      true
    )
  ).toEqual([
    { from_me: false, person: "person:test-ben" },
    { chat: "chat-1", from_me: true },
    { from_me: false, person: "person:test-ana" },
  ]);
});

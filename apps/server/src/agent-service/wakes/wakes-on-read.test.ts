import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { agentsNow } from "../../host/agents/agents-now";
import {
  readAgentsOnMatter,
  readRegisteredAgents,
} from "../../host/agents/registered-agents";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readPeople } from "../../memory/people/read-people";
import type { EventFilter } from "../../records/registered-agent";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { asgOf, seeding } from "../test-support/test-agent-service";

// What `readRegisteredAgents` adds from the agent service's store: `wakesOn` while an agent waits, `statusSince` by status, the
// chat names of the agent's own events, its open card and its wide net. Made-up agents, chats and a card.

const DM = "33600000001@s.whatsapp.net";
const filter = (f: Partial<EventFilter>): EventFilter => ({
  from_me: false,
  ...f,
});

// Through the agent service's store: statuses, the chat names of the agent's own events, the open card, the wide net.

const folder = mkdtempSync(join(tmpdir(), "life-wakes-on-"));
rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
setSettings({
  agentService: {
    defaultSelection: { instanceId: "claude", model: "default" },
  },
});
afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({ agentService: null });
});

test("an agent's read: wakesOn while it waits, [] otherwise, and statusSince by status", async () => {
  const agentService: AgentService = {
    db: openAgentServiceStore(),
    runtimes: { claude: fakeRuntime().runtime },
  };
  const on = (id: string, filters: EventFilter[]) =>
    seeding(agentService.db).run(
      "update assignment set wait_events = ?, wait_until = ? where agent_id = ?",
      [JSON.stringify(filters), "2026-11-25T09:00:00.000Z", id]
    );
  const turn = (id: string, endedAt: string | null) =>
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?, ?, 'start', '2026-11-20T08:00:00.000Z', ?, ?)",
      [
        id,
        asgOf(agentService, id),
        endedAt,
        typeof endedAt === "string" && endedAt !== "" ? "waited" : null,
      ]
    );
  const event = (id: string, chatName: string) =>
    seeding(agentService.db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'whatsapp:e1', 'message.received', ?, '2026-11-20T08:30:00.000Z')",
      [
        asgOf(agentService, id),
        JSON.stringify({
          at: "2026-11-20T08:30:00.000Z",
          chat: DM,
          chatName,
          id: "whatsapp:e1",
          person: null,
          source: "whatsapp",
        }),
      ]
    );
  const onMatter = register(agentService, {
    brief: "Test brief",
    folder,
    matter: "matter_00000000c001",
    runtime: "claude",
  });
  // Its matter, and an agent on a matter the book doesn't hold.
  const matters = await import("../../memory/matters/matters");
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    {
      id: "matter_00000000c001",
      name: "Test matter",
      status: "moving",
      steps: [{ ref: "obs_00000000c001" }],
    },
  ] as never);
  const lost = register(agentService, {
    brief: "Test brief",
    folder,
    runtime: "claude",
  });
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    ["matter_00000000c002", asgOf(agentService, lost)]
  );
  const onItsOwn = register(agentService, {
    brief: "Test brief",
    folder,
    runtime: "claude",
  });
  const running = register(agentService, {
    brief: "Test brief",
    folder,
    runtime: "claude",
  });
  const stopped = register(agentService, {
    brief: "Test brief",
    folder,
    runtime: "claude",
  });
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [stopped]
  );
  const ended = register(agentService, {
    brief: "Test brief",
    folder,
    runtime: "claude",
  });
  // Ended a day ago by the clock, so the test never ages out of the read's window.
  const agentEndedAt = new Date(clock().getTime() - DAY).toISOString();
  seeding(agentService.db).run(
    "update agent set status = 'ended', ended_at = ? where id = ?",
    [agentEndedAt, ended]
  );

  const chatWait = [filter({ chat: DM })];
  for (const id of [onMatter, lost, onItsOwn, running, stopped]) {
    on(id, chatWait);
  }
  turn(onMatter, "2026-11-20T08:10:00.000Z");
  turn(onItsOwn, "2026-11-20T08:20:00.000Z");
  turn(running, null);
  // Only the matter's agent has heard from that chat: another's name for it is not shown to this one.
  event(onMatter, "Test Ben");
  const deadline = new Date(clock().getTime() + 2 * DAY).toISOString();
  const card = await submitOwnerRequest("planner", {
    agent: onMatter,
    context: "A made-up reason to ask.",
    deadline,
    onSilence: null,
    options: [
      { id: "yes", label: "Send it" },
      { id: "no", label: "Not now" },
    ],
    question: "Send Ben the quote?",
    title: "The quote",
  });

  const read = await readRegisteredAgents();
  const by = (id: string) => read.agents.find((a) => a.id === id);
  expect(by(onMatter)?.statusSince).toBe("2026-11-20T08:10:00.000Z");
  expect(by(onMatter)?.wakesOn).toEqual([
    {
      calls: true,
      chat: { app: "whatsapp", group: false, name: "Test Ben" },
      fromHim: false,
      kind: "message",
    },
    {
      deadline,
      kind: "answer",
      question: "Send Ben the quote?",
      requestForOwner: card.id,
    },
    { kind: "wide_net" },
  ]);
  // An agent on its own has no wide net, and no name for a chat only another agent heard from.
  expect(by(onItsOwn)?.wakesOn).toEqual([
    {
      calls: true,
      chat: { app: null, group: null, name: null },
      fromHim: false,
      kind: "message",
    },
  ]);
  // Its matter is in no book: nothing listens near it.
  expect(by(lost)?.wakesOn.map((l) => l.kind)).toEqual(["message"]);
  expect(by(running)).toMatchObject({
    status: "running",
    statusSince: "2026-11-20T08:00:00.000Z",
    wakesOn: [],
  });
  expect(by(stopped)).toMatchObject({ statusSince: null, wakesOn: [] });
  expect(by(ended)).toMatchObject({
    statusSince: agentEndedAt,
    wakesOn: [],
  });
  // What an agent has asked, filters and the chats it has heard from stay inside: they are not on the wire.
  expect(by(onMatter)).not.toHaveProperty("filters");
  expect(by(onMatter)).not.toHaveProperty("chatsSeen");

  // The matter's read carries the same lines, without what they are made of.
  const [onIt] = readAgentsOnMatter("matter_00000000c001", await readPeople());
  expect(onIt?.wakesOn).toEqual(by(onMatter)?.wakesOn ?? []);
  expect(onIt).not.toHaveProperty("filters");
  expect(onIt).not.toHaveProperty("chatsSeen");
  // A filter's raw chat id never reaches the connector's wait.
  expect(JSON.stringify([by(onMatter), onIt])).not.toContain(DM);

  // The status snapshot's rows never look at the chats an agent heard from; the wake reads do, in its newest 200 events.
  const t = clock().getTime();
  expect(
    agentsNow(agentService.db, t).find((a) => a.id === onMatter)?.chatsSeen
  ).toEqual({});
  expect(
    agentsNow(agentService.db, t, true).find((a) => a.id === onMatter)
      ?.chatsSeen
  ).toEqual({ [DM]: { name: "Test Ben", source: "whatsapp" } });
  for (let i = 0; i < 200; i += 1) {
    seeding(agentService.db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'message.received', '{\"chat\":\"other\"}', '2026-11-20T09:00:00.000Z')",
      [asgOf(agentService, onMatter), `whatsapp:o${i}`]
    );
  }
  expect(
    agentsNow(agentService.db, t, true).find((a) => a.id === onMatter)
      ?.chatsSeen
  ).toEqual({});
  book.mockRestore();
});

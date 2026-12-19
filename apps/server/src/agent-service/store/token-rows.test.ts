import { afterAll, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { tokensSince } from "../../agent-service-reads/agent-service-turn-reads";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import {
  automaticAssignmentReportRowsOf,
  readAgentSection,
  tokenRowsOf,
} from "../../host/agents/registered-agents";
import * as speakers from "../../sources/voice-server/voice-server-speakers";
import { seeding } from "../test-support/test-agent-service";
import { openAgentServiceStore } from "./agent-service-writes";

// The nightly report's token rows: turns summed by his local day and by matter, from made-up turns. The test zones
// have him in Jakarta (UTC+7) until 6 Oct 2026.

rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
setSettings({
  agentService: {
    defaultSelection: { instanceId: "claude", model: "default" },
  },
});
afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({ agentService: null });
});

const turn = (agentId: string, endedAt: string, i: number, c = 0, o = 0) => ({
  agent_id: agentId,
  assignment_id: agentId,
  ended_at: endedAt,
  tokens_cached: c,
  tokens_in: i,
  tokens_out: o,
});

test("tokens are summed by his local day of the turn's end: 23:30 UTC is the next day in Jakarta; matters are keyed by id; input shows its cached part", () => {
  const bakery = { id: "matter_1", name: "Test bakery order" };
  const rows = tokenRowsOf(
    [
      turn("a", "2026-09-10T10:00:00.000Z", 100, 40, 10),
      turn("a", "2026-09-10T23:30:00.000Z", 200, 0, 20),
      turn("b", "2026-09-10T11:00:00.000Z", 1),
      turn("c", "2026-09-10T11:00:00.000Z", 2),
    ],
    (id) =>
      ({
        a: bakery,
        b: { id: "matter_2", name: "Test bakery order" },
      })[id]
  );
  expect(rows).toEqual([
    { name: "Tokens · 2026-09-10", relation: "143 in (40 cached) · 10 out" },
    { name: "Tokens · 2026-09-11", relation: "200 in (0 cached) · 20 out" },
    { name: "Tokens · no matter", relation: "2 in (0 cached) · 0 out" },
    {
      name: "Tokens · Test bakery order",
      relation: "340 in (40 cached) · 30 out",
    },
    { name: "Tokens · Test bakery order", relation: "1 in (0 cached) · 0 out" },
  ]);
});

test("a turn running across a report is not listed; once ended it shows in the next window", async () => {
  const db = openAgentServiceStore();
  const run = (
    agent: string,
    ended: string | null,
    tokens: [number, number, number]
  ) =>
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, tokens_in, tokens_cached, tokens_out) values (?, ?, 'start', '2026-09-09T10:00:00.000Z', ?, ?, ?, ?)",
      [agent, `asg_${agent}`, ended, ...tokens]
    );
  run("agt_old", "2026-09-09T11:00:00.000Z", [5, 0, 5]);
  run("agt_one", "2026-09-10T10:00:00.000Z", [7, 3, 2]);
  run("agt_one", null, [0, 0, 0]);
  const since = "2026-09-10T00:00:00.000Z";
  expect(tokensSince(db, since).map((t) => t.tokens_in)).toEqual([7]);
  const { rows } = await readAgentSection(since);
  expect(rows).toContainEqual({
    name: "Tokens · 2026-09-10",
    relation: "10 in (3 cached) · 2 out",
  });
  expect(rows).toContainEqual({
    name: "Tokens · no matter",
    relation: "10 in (3 cached) · 2 out",
  });
  // The running turn ends after that report: the next window holds it.
  seeding(db).run(
    "update turn set ended_at = '2026-09-11T10:00:00.000Z', tokens_in = 9 where ended_at is null"
  );
  expect(
    tokensSince(db, "2026-09-10T10:00:00.000Z").map((t) => t.tokens_in)
  ).toEqual([9]);
});

test("automatic assignment rows: how many started, how many have an answered card, and each that never began or ended having asked no card", () => {
  const agents = [
    { closed_at: null, id: "a", why_not_started: null },
    { closed_at: "2026-11-20T10:00:00Z", id: "b", why_not_started: null },
    {
      closed_at: "2026-11-20T10:00:00Z",
      id: "c",
      why_not_started: "it did not begin",
    },
    { closed_at: "2026-11-20T10:00:00Z", id: "d", why_not_started: null },
  ];
  const none = { answered: new Set<string>(), everAsked: new Set<string>() };
  expect(automaticAssignmentReportRowsOf([], none, () => undefined)).toEqual(
    []
  );
  expect(
    automaticAssignmentReportRowsOf(
      agents,
      { answered: new Set(["a", "d"]), everAsked: new Set(["a", "d"]) },
      (id) => ({ name: `Test matter ${id}` })
    )
  ).toEqual([
    {
      name: "Automatic matter assignments",
      relation: "4 started · 2 answered",
    },
    { name: "Hand-out · Test matter b", relation: "ended with no card" },
    {
      name: "Hand-out · Test matter c",
      relation: "never began: it did not begin",
    },
  ]);
});

test("needs-you-without-voice: the number of matters that need him never waits for the naming queue", async () => {
  openAgentServiceStore().close();
  const queue = spyOn(speakers, "readNamingQueue").mockReturnValue(
    Promise.withResolvers<never>().promise
  );
  try {
    const { needsYou } = await readAgentSection("2026-09-10T00:00:00.000Z");
    expect(needsYou).toBe(0);
    expect(queue).not.toHaveBeenCalled();
  } finally {
    queue.mockRestore();
  }
});

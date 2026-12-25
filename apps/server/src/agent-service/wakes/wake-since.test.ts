import { afterEach, expect, setSystemTime, test } from "bun:test";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { DEFAULT_SETTLE_MS } from "../contracts/wake-rule";
import {
  advance,
  asgOf,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

// A deadline wake says since when to sweep; an event wake and a first turn do not. Made-up agent and chat.

afterEach(() => {
  setSystemTime();
});

const SINCE = "since your last turn ended";

test("a deadline wake after an ended turn states when that turn ended", async () => {
  const { agentService, fake, waiting } = setup();
  await waiting(HOUR);
  const endedAt = clock().toISOString();
  advance(HOUR + MIN);
  await wakeDue(agentService);
  const wake = fake.said.at(-1)?.message ?? "";
  expect(wake).toContain("Woken by the agent service: deadline.");
  expect(wake).toContain(
    `Your last turn ended at ${endedAt}: sweep what happened since then on your subject`
  );
});

test("an event wake says nothing of it", async () => {
  const { agentService, fake, waiting, write } = setup();
  await waiting(DAY);
  await pollMessages(agentService, readPeopleOnce());
  advance(HOUR);
  write();
  await pollMessages(agentService, readPeopleOnce());
  advance(DEFAULT_SETTLE_MS);
  await wakeDue(agentService);
  const wake = fake.said.at(-1)?.message ?? "";
  expect(wake).toContain("Woken by the agent service: event.");
  expect(wake).not.toContain(SINCE);
});

test("a first turn says nothing of it", async () => {
  const { agentService, fake, waiting } = setup();
  await waiting(HOUR);
  expect(fake.said.some((s) => s.message.includes(SINCE))).toBe(false);
  expect(agentService.db.query("select 1 from turn").all()).toHaveLength(1);
});

test("a deadline wake that starts a fresh session (the old one is gone) carries the same line after the packet", async () => {
  const { agentService, fake, waiting } = setup();
  const id = await waiting(HOUR);
  const endedAt = clock().toISOString();
  fake.sessions.delete(agentOf(agentService.db, id)?.session ?? "");
  advance(HOUR + MIN);
  await wakeDue(agentService);
  const start = fake.said.at(-1)?.message ?? "";
  expect(start).toContain("## Your matter, as read now");
  expect(start).toContain(`Your last turn ended at ${endedAt}: sweep`);
});

test("agent-service-since-line-skips-failed: a failed turn and five cut ones after it never move the since-line", async () => {
  const { agentService, fake, waiting } = setup();
  const id = await waiting(HOUR);
  const endedAt = clock().toISOString();
  advance(10 * MIN);
  const at = clock().toISOString();
  for (const outcome of ["failed", "cut", "cut", "cut", "cut", "cut"]) {
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?, ?, 'deadline', ?3, ?3, ?3, ?)",
      [id, asgOf(agentService, id), at, outcome]
    );
  }
  advance(HOUR);
  await wakeDue(agentService);
  expect(fake.said.at(-1)?.message ?? "").toContain(
    `Your last turn ended at ${endedAt}: sweep`
  );
});

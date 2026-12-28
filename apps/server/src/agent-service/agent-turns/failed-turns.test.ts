import { afterEach, expect, setSystemTime, test } from "bun:test";

import { isEventHandedToTurn } from "../../agent-service-reads/agent-reads";
import { currentAssignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { setSettings } from "../../core/settings";
import { ASK_TOLD, OWNER_REQUEST_ANSWERED } from "../../events/events";
import {
  advance,
  ahead,
  asgOf,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";

// A failed turn, its retries and what it drops (the wait contract, W11): a try counts only for a turn that began.
// Made-up agents and events, over the fake runtime.

afterEach(() => {
  setSystemTime();
  setSettings((now) => ({
    agentService: { ...now.agentService, requestedWorkSince: undefined },
  }));
});

test("W11: an event handed to every failing turn that began is dropped, flagged, and the default wait stands", async () => {
  const { agentService, end, eventRow, fake, queue, turns, waiting } = setup();
  const id = await waiting();
  queue(id, "e1");
  advance(10 * MIN);
  for (const wait of [0, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await wakeDue(agentService);
    await end(id, true);
  }
  expect(turns(id).map((t) => t.outcome)).toEqual([
    "waited",
    "failed",
    "failed",
    "failed",
    "failed",
  ]);
  // Each turn begun and ended is a log line; a failed one is an error.
  const turnLines = logEvents(
    logFileOf(clock().toISOString()),
    "agent-service.turn"
  ).filter((l) => l.assignment === asgOf(agentService, id));
  expect(turnLines.filter((l) => l.phase === "begun")).toHaveLength(5);
  expect(
    turnLines
      .filter((l) => l.phase === "ended")
      .map((l) => [l.outcome, l.ok])
      .slice(-2)
  ).toEqual([
    ["failed", false],
    ["failed", false],
  ]);
  const row = eventRow(id, "e1");
  // Dropped at its fourth hand (counted across the failed turns); once settled, the ledger forgets its rows.
  expect(row?.dropped_at).not.toBeNull();
  expect(row?.handed).toBe(0);
  expect(currentAssignmentOf(agentService.db, id)?.wait_is_default).toBe(1);
  advance(HOUR);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(5);
  // At the default wait's deadline a new run of failures starts: retried at 5 minutes, not another 24 hours.
  fake.isFailing = true;
  advance(DAY);
  await wakeDue(agentService);
  advance(5 * MIN);
  await wakeDue(agentService);
  expect(turns(id).slice(-2)).toEqual([
    { cause: "deadline", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
  ]);
});

// Finding 2 of the action pipeline review (20 Nov 2026): an hour offline, or a runtime out of quota, dropped his
// answer after 4 tries that never ran, and he never knew the agent did not act on it.
test("W11b: offline, turns that never begin drop nothing: his answer stays queued, tried again at the last retry's gap, never at once", async () => {
  const { agentService, eventRow, fake, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "dec_1.answered", OWNER_REQUEST_ANSWERED);
  fake.isFailing = true;
  for (const wait of [0, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await wakeDue(agentService);
  }
  expect(turns(id)).toEqual([
    { cause: "deadline", outcome: "waited" },
    { cause: "answer", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
  ]);
  expect(eventRow(id, "dec_1.answered")).toEqual({
    consumed_at: null,
    dropped_at: null,
    handed: 0,
  });
  advance(19 * MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(5);
  advance(MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: "failed" });
  // Back online: the next try begins, and counts.
  fake.isFailing = false;
  advance(5 * MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
  expect(eventRow(id, "dec_1.answered")?.handed).toBe(1);
});

test("W11c: a blocked runtime starts no turn, so no try is spent; his answer wakes the agent once it answers", async () => {
  const { agentService, fake, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "dec_2.answered", OWNER_REQUEST_ANSWERED);
  fake.blocked = "Test: out of quota";
  await wakeDue(agentService);
  advance(HOUR);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  fake.blocked = undefined;
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
});

// 21 Dec 2026: the embedded T3 threw before every turn began (an adapter capability read), and a Matter's standing
// assignment was closed as "failed: released compute" after its retries, though its agent never ran once.
test("W11d: in requests-only mode, a Matter's retries that never began keep it open on its own wait, tried again after the last gap", async () => {
  const { agentService, fake, seed, turns, waiting } = setup();
  setSettings((now) => ({
    agentService: { ...now.agentService, requestedWorkSince: ahead(0) },
  }));
  advance(MIN);
  const id = await waiting();
  const asg = asgOf(agentService, id);
  // A real Matter's deadline is its watch's `matter.woke`, not a SQL wait.
  seed.run(
    "update assignment set matter_id = ?, wait_until = null where id = ?",
    ["matter_test_repair", asg]
  );
  seed.run("update turn set matter_id = ? where assignment_id = ?", [
    "matter_test_repair",
    asg,
  ]);
  fake.isFailing = true;
  advance(HOUR);
  seed.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'matter.woke', ?, ?)",
    [asg, "mw_1", JSON.stringify({ why: "until" }), clock().toISOString()]
  );
  for (const wait of [0, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await wakeDue(agentService);
  }
  expect(turns(id).slice(1)).toEqual([
    { cause: "deadline", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
    { cause: "retry", outcome: "failed" },
  ]);
  const s = currentAssignmentOf(agentService.db, id);
  expect(s?.id).toBe(asg);
  expect(s?.closed_at).toBeNull();
  expect(s?.wait_is_default).toBe(0);
  // Its deadline event is still queued, yet nothing starts before the last retry's gap.
  advance(MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(5);
  advance(19 * MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: "failed" });
  // The runtime is healthy again: the next try begins.
  fake.isFailing = false;
  advance(5 * MIN);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
});

test("W11e: a Matter's retries that began and failed still release it", async () => {
  const { agentService, end, seed, waiting } = setup();
  const id = await waiting();
  const asg = asgOf(agentService, id);
  seed.run("update assignment set matter_id = ? where id = ?", [
    "matter_test_repair",
    asg,
  ]);
  for (const wait of [HOUR, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await wakeDue(agentService);
    await end(id, true);
  }
  const row = agentService.db
    .query<{ closed_at: string | null; outcome: string | null }, [string]>(
      "select closed_at, outcome from assignment where id = ?"
    )
    .get(asg);
  expect(row?.closed_at).not.toBeNull();
  expect(row?.outcome).toBe("failed: released compute without default timer");
});

// 28 Dec 2026: a Matter's work stopped mid-turn by a usage limit was closed after its quick retries, hours before the reset.
/** In requests-only mode, a Matter's work he handed on, woken by its own deadline alone, failing begun turn after begun turn on a limit. */
const limitedMatter = async (hoursToReset: number) => {
  const { agentService, fake, seed, waiting } = setup();
  setSettings((now) => ({
    agentService: { ...now.agentService, requestedWorkSince: ahead(0) },
  }));
  advance(MIN);
  const id = await waiting();
  const asg = asgOf(agentService, id);
  // What woke it is its only way back: no wait of its own.
  seed.run(
    "update assignment set matter_id = ?, wait_until = null, wait_events = '[]' where id = ?",
    ["matter_test_repair", asg]
  );
  seed.run("update turn set matter_id = ? where assignment_id = ?", [
    "matter_test_repair",
    asg,
  ]);
  const at = clock().toISOString();
  const entry = Number(
    seed.run(
      "insert into thread_entry (asked_at, words) values (?, 'Find a plumber')",
      [at]
    ).lastInsertRowid
  );
  seed.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_1', ?, ?, 'research', ?)",
    [entry, asg, at]
  );
  seed.run("insert into cursor (name, value) values (?, ?)", [
    `work:${entry}:ask_1`,
    JSON.stringify({ ask: "ask_1" }),
  ]);
  // It took his ask in on an earlier turn.
  seed.run(
    "insert into event (assignment_id, event_id, name, payload, received_at, consumed_at) values (?, 'ask_1', ?, ?, ?, ?)",
    [asg, ASK_TOLD, JSON.stringify({ ask: "ask_1" }), at, at]
  );
  advance(HOUR);
  seed.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'matter.woke', ?, ?)",
    [asg, "mw_1", JSON.stringify({ why: "until" }), clock().toISOString()]
  );
  const resetsAt = ahead(hoursToReset * HOUR);
  /** Whether a turn starts now. */
  const isWoken = async () => {
    const before = fake.said.length;
    await wakeDue(agentService);
    return fake.said.length > before;
  };
  const fail = async (isLimited: boolean) => {
    const wasWoken = await isWoken();
    fake.exit(fake.said.at(-1)?.ref ?? "", false, {
      failure: "provider",
      ...(isLimited && {
        providerFailure: "usage_limit" as const,
        providerUsage: {
          limit: { kind: "session", resetsAt, windowDurationMins: 300 },
          provider: "Codex",
        },
      }),
    });
    await Bun.sleep(5);
    return wasWoken;
  };
  const woken: boolean[] = [];
  for (const wait of [0, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    woken.push(await fail(true));
  }
  expect(woken).toEqual([true, true, true, true]);
  return {
    fail,
    isHanded: () => isEventHandedToTurn(agentService.db, "mw_1"),
    isQueued: () =>
      agentService.db
        .query(
          "select 1 from event where event_id = 'mw_1' and consumed_at is null and dropped_at is null"
        )
        .get() !== null,
    isOpen: () =>
      agentService.db
        .query<{ closed_at: string | null }, [string]>(
          "select closed_at from assignment where id = ?"
        )
        .get(asg)?.closed_at === null,
    isWoken,
    replies: () =>
      agentService.db
        .query<{ answer: string }, [number]>(
          "select answer from thread_entry where follows = ?"
        )
        .all(entry)
        .map((r) => r.answer),
  };
};

test("W11f: a known usage limit keeps a Matter's work and what woke it, tells him once and resumes after the reset", async () => {
  const m = await limitedMatter(3);
  expect(m.isOpen()).toBe(true);
  // What it took in stays on record as handed: his Undo of an answer it read is still refused (`isTakenOf`).
  expect(m.isHanded()).toBe(true);
  // Tried again while the limit holds: he is not told twice.
  advance(20 * MIN);
  expect(await m.fail(true)).toBe(true);
  expect(m.replies()).toHaveLength(1);
  expect(m.replies()[0]).toContain("Codex reached its 5-hour limit");
  advance(3 * HOUR);
  // The limit spent none of its tries: one other failure after the reset is retried with what woke it.
  expect(await m.fail(false)).toBe(true);
  expect(m.isQueued()).toBe(true);
  advance(10 * MIN);
  expect(await m.isWoken()).toBe(true);
});

test("W11g: a usage limit with no reset ahead still releases a Matter's work, and he is told", async () => {
  const m = await limitedMatter(-1);
  expect(m.isOpen()).toBe(false);
  expect(m.replies()).toHaveLength(1);
  expect(m.replies()[0]).toContain("Codex reached its 5-hour limit");
});

test("worker usage_limit failure reports provider limit and local reset without leaking raw errors", async () => {
  const { agentService, fake, queue, seed, waiting } = setup();
  const id = await waiting();
  const asg = asgOf(agentService, id);
  const entry = Number(
    seed.run(
      "insert into thread_entry (asked_at, words) values (?, 'Compare hotel rates')",
      [clock().toISOString()]
    ).lastInsertRowid
  );
  seed.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_1', ?, ?, 'research', ?)",
    [entry, asg, clock().toISOString()]
  );
  seed.run("insert into cursor (name, value) values (?, ?)", [
    `work:${entry}:ask_1`,
    JSON.stringify({ ask: "ask_1" }),
  ]);
  queue(id, "ask_1", ASK_TOLD);
  advance(10 * MIN);
  const resetAt = new Date(clock().getTime() + 3 * HOUR).toISOString();
  for (const wait of [0, 5 * MIN, 10 * MIN, 20 * MIN]) {
    advance(wait);
    await wakeDue(agentService);
    const ref = fake.said.at(-1)?.ref ?? "";
    fake.exit(ref, false, {
      failure: "provider",
      providerFailure: "usage_limit",
      providerUsage: {
        limit: { kind: "session", resetsAt: resetAt, windowDurationMins: 300 },
        provider: "Codex",
      },
      why: "private-token-123 quota exhausted",
    });
    await Bun.sleep(5);
  }
  const reply = agentService.db
    .query<{ answer: string | null }, [number]>(
      "select answer from thread_entry where follows = ?"
    )
    .get(entry);
  expect(reply?.answer).toContain("Codex reached its 5-hour limit until");
  expect(reply?.answer).not.toContain("private-token-123");
});

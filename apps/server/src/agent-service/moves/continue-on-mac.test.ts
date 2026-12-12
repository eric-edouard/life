import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentChangeOf,
  agentInRole,
  agentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { logEvents, logFileOf } from "../../core/log";
import { CLAUDE_HOME } from "../../core/platform";
import { untilAnswers } from "../../core/proc";
import { requested } from "../../host/acts/change-todo-item";
import { agentsNow } from "../../host/agents/agents-now";
import {
  TERMINAL_ENTRYPOINT,
  TERMINAL_SESSIONS,
} from "../../host/agents/open-session-records";
import { ask } from "../../host/owner-requests/asks";
import { tick } from "../agent-service-cycle";
import { register } from "../assignments/assignment-writes";
import { advance, seeding, setup } from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { applyAgentChanges } from "./agent-changes";
import { BUSY, takeBackIfLeft } from "./continue-on-mac";

// His tap "Continue on your Mac" (22 Nov 2026): refused while a turn runs; while open there the desk holds its wakes;
// once he closes it, they resume on their own. Made-up agents, sessions and Terminal record (this test's own).

const RECORD = join(TERMINAL_SESSIONS, `${process.pid}.json`);

afterEach(() => {
  setSystemTime();
  rmSync(RECORD, { force: true });
});

let n = 0;
/** His tap, as his app's `change_registered_agent` records it; the desk applies it; what it did. */
async function tapped(
  desk: ReturnType<typeof setup>["desk"],
  agent: string,
  action: "continue_on_mac" | "stop" | "resume" = "continue_on_mac",
  ago = 0
) {
  n += 1;
  const line = ask(
    requested(
      `continue-test-${n}`,
      "Continue on your Mac",
      new Date(clock().getTime() - ago).toISOString()
    ),
    {
      agent: AGENT_SERVICE_ID,
      agentChange: { action, agent },
      confidence: "high",
    },
    "connector",
    "asked in a chat",
    clock().getTime() - ago
  );
  await applyAgentChanges(desk);
  return agentChangeOf(desk.db, line.id);
}

test("a stop asked 30 minutes before the desk read it still applies; another ask that old is refused", async () => {
  const { desk } = setup();
  const id = register(desk, {
    brief: "Test brief: follow up with Ana",
    folder: "/tmp",
    runtime: "fake",
  });
  expect((await tapped(desk, id, "resume", 30 * MIN))?.error).toStartWith(
    "asked over 10 minutes"
  );
  expect((await tapped(desk, id, "stop", 30 * MIN))?.error).toBeNull();
  expect(agentOf(desk.db, id)?.status).toBe("stopped");
});

test("refused while its turn runs: nothing opens", async () => {
  const { desk, fake } = setup();
  const id = register(desk, {
    brief: "Test brief: follow up with Ana",
    folder: "/tmp",
    runtime: "fake",
  });
  await wakeDue(desk);
  expect((await tapped(desk, id))?.error).toBe(BUSY);
  expect(fake.continued).toEqual([]);
});

test("open on his Mac, its wakes wait; closed there, they resume with what came in", async () => {
  const { desk, fake, queue, turns, waiting } = setup();
  const id = await waiting(HOUR);
  const session = agentOf(desk.db, id)?.session ?? "";
  expect((await tapped(desk, id))?.error).toBeNull();
  expect(fake.continued).toEqual([session]);
  // Asked once: the desk reading his asks again opens nothing more.
  await applyAgentChanges(desk);
  expect(fake.continued).toHaveLength(1);

  // A second tap while it is open there is refused.
  expect((await tapped(desk, id))?.error).toBe(
    "its session is already open on your Mac"
  );

  // The launcher's record: the agent reads as open in Terminal.
  mkdirSync(TERMINAL_SESSIONS, { recursive: true });
  writeFileSync(
    RECORD,
    JSON.stringify({
      entrypoint: TERMINAL_ENTRYPOINT,
      pid: process.pid,
      sessionId: session,
      startedAt: clock().getTime(),
    })
  );
  const read = () =>
    agentsNow(desk.db, clock().getTime()).find((a) => a.id === id);
  expect(read()?.sessionOpenIn).toBe("terminal");

  const before = turns(id).length;
  queue(id, "whatsapp:m1");
  advance(10 * MIN);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(before);

  // He closes it: pi and its record are gone, and the next tick wakes it on its own.
  const s = fake.sessions.get(session);
  if (s) {
    s.running = false;
  }
  rmSync(RECORD);
  await wakeDue(desk);
  expect(turns(id).length).toBeGreaterThan(before);
  expect(read()?.sessionOpenIn ?? null).toBeNull();
});

test("a runtime that can't open on his Mac is refused by name", async () => {
  const { desk, fake, waiting } = setup();
  const id = await waiting(HOUR);
  const { continueOnMac: _, ...rest } = fake.runtime;
  desk.runtimes.fake = rest;
  expect((await tapped(desk, id))?.error).toBe("not for fake yet");
});

/**
 * A process of this test's recorded as Life's launcher on `session`, its last write `quietFor` ago: named as the launcher, or
 * (`isOther`) any other process that took a dead launcher's pid. Named from its spawn, never by a shell's `exec`: `ps`
 * catching that exec prints `(bash)`, the desk drops the record, and the holder sleeps out the test's time.
 */
async function holder(session: string, quietFor: number, isOther = false) {
  // The launcher's script as its command line names it (`isHolderOf`); another process merely naming it is not.
  const argv0 = isOther ? "sleep pi-terminal" : "/made/up/pi-terminal.ts";
  const p = Bun.spawn(["sleep", "60"], { argv0 });
  // Recorded once `ps` reads its name: before its exec it still reads as this test's bun, and the desk drops the record.
  await untilAnswers(
    async () =>
      Bun.spawnSync(["ps", "-o", "command=", "-p", String(p.pid)])
        .stdout.toString()
        .startsWith(argv0) || undefined,
    `${argv0} started`,
    20_000,
    10
  );
  mkdirSync(TERMINAL_SESSIONS, { recursive: true });
  writeFileSync(
    join(TERMINAL_SESSIONS, `${p.pid}.json`),
    JSON.stringify({
      entrypoint: TERMINAL_ENTRYPOINT,
      pid: p.pid,
      sessionId: session,
      startedAt: clock().getTime() - quietFor,
      status: "idle",
      statusUpdatedAt: clock().getTime() - quietFor,
    })
  );
  return p;
}

test("he left it on his Mac: quiet 10 minutes, Life takes it back for a due wake, once; quieter than that, it stays his", async () => {
  const { desk, fake, queue, waiting } = setup();
  const id = await waiting(HOUR);
  const session = agentOf(desk.db, id)?.session ?? "";
  await tapped(desk, id);
  queue(id, "whatsapp:m1");
  advance(10 * MIN);
  const taken = () =>
    logEvents(logFileOf(clock().toISOString()), "desk.session_taken_back")
      .length;
  const before = taken();

  const busy = await holder(session, 9 * MIN);
  await wakeDue(desk);
  expect(busy.killed || busy.exitCode !== null).toBe(false);
  busy.kill();
  await busy.exited;

  const other = await holder(session, 11 * MIN, true);
  await wakeDue(desk);
  expect(other.exitCode).toBeNull();
  // Its record is dropped: the pid's new owner never holds the agent's wakes.
  expect(existsSync(join(TERMINAL_SESSIONS, `${other.pid}.json`))).toBe(false);
  other.kill();
  await other.exited;
  rmSync(join(TERMINAL_SESSIONS, `${other.pid}.json`), { force: true });

  const left = await holder(session, 11 * MIN);
  await wakeDue(desk);
  await wakeDue(desk);
  expect(await left.exited).not.toBe(0);
  expect(taken() - before).toBe(1);
  rmSync(join(TERMINAL_SESSIONS, `${left.pid}.json`), { force: true });
  const s = fake.sessions.get(session);
  if (s) {
    s.running = false;
  }
});

test("the main session, sitting in his Claude app's sidebar: his app's hold is taken back once he left it, with no wake due (26 Nov 2026)", async () => {
  const { desk } = setup();
  await tick(desk, false);
  const main = agentInRole(desk.db, "main");
  expect(main?.status).toBe("active");
  seeding(desk.db).run(
    "update agent set session = 'sess-main-test' where id = ?",
    [main?.id ?? ""]
  );
  const busy = await holder("sess-main-test", 9 * MIN);
  await tick(desk, false);
  expect(busy.exitCode).toBeNull();
  busy.kill();
  await busy.exited;
  rmSync(join(TERMINAL_SESSIONS, `${busy.pid}.json`), { force: true });

  const left = await holder("sess-main-test", 11 * MIN);
  await tick(desk, false);
  expect(await left.exited).not.toBe(0);
  rmSync(join(TERMINAL_SESSIONS, `${left.pid}.json`), { force: true });
});

test("claude-holder-substring: a Claude record's pid is signalled only while it runs Claude itself, never a process whose command merely says claude", async () => {
  const dir = join(CLAUDE_HOME, "sessions");
  mkdirSync(dir, { recursive: true });
  const bin = join(mkdtempSync(join(tmpdir(), "life-holder-")), "claude");
  copyFileSync("/bin/sleep", bin);
  /** A process recorded by his Claude app on `session`, quiet 11 minutes: `argv` run until `ps` reads `comm` as `named`. */
  const recorded = async (session: string, argv: string[], argv0: string) => {
    const p = Bun.spawn(argv, { argv0 });
    await untilAnswers(
      async () =>
        Bun.spawnSync(["ps", "-o", "command=", "-p", String(p.pid)])
          .stdout.toString()
          .startsWith(argv0) || undefined,
      `${argv0} started`,
      20_000,
      10
    );
    writeFileSync(
      join(dir, `${p.pid}.json`),
      JSON.stringify({
        entrypoint: "claude-desktop",
        pid: p.pid,
        sessionId: session,
        startedAt: clock().getTime() - 11 * MIN,
        status: "idle",
        statusUpdatedAt: clock().getTime() - 11 * MIN,
      })
    );
    return p;
  };
  const agent = (session: string) =>
    ({ id: AGENT_SERVICE_ID, runtime: "claude", session }) as AgentRow;
  // A reused pid whose command line says "claude" but runs another program.
  const other = await recorded("sess-holder-1", ["sleep", "60"], "claude");
  await takeBackIfLeft(agent("sess-holder-1"));
  expect(other.exitCode).toBeNull();
  other.kill();
  await other.exited;
  rmSync(join(dir, `${other.pid}.json`), { force: true });
  // Claude itself (its program named claude): taken back.
  const own = await recorded("sess-holder-2", [bin, "60"], bin);
  await takeBackIfLeft(agent("sess-holder-2"));
  expect(await own.exited).not.toBe(0);
  rmSync(join(dir, `${own.pid}.json`), { force: true });
});

test("pi-terminal-spend-uncounted: what his run on his Mac spent becomes one continued_on_mac turn once it lets go, counted from the session's last row", async () => {
  const { desk, fake, queue, waiting } = setup();
  const id = await waiting(HOUR);
  const session = agentOf(desk.db, id)?.session ?? "";
  const lastEnd = desk.db
    .query<{ at: string }, [string]>(
      "select max(ended_at) as at from turn where agent_id = ?"
    )
    .get(id)?.at;
  const asked: string[] = [];
  desk.runtimes.fake = {
    ...fake.runtime,
    readSpentSince: (_ref: string, since: string) => {
      asked.push(since);
      return {
        billedUsd: 0.25,
        contextFirst: null,
        contextLast: null,
        tokensCached: 0,
        tokensIn: 3000,
        tokensOut: 200,
      };
    },
  };
  await tapped(desk, id);
  queue(id, "whatsapp:m1");
  advance(10 * MIN);
  // Open on his Mac: the wake waits, nothing read yet.
  await wakeDue(desk);
  expect(asked).toEqual([]);
  // He let go: its spend is read from the session's last row, once, before the wake runs.
  const s = fake.sessions.get(session);
  if (s) {
    s.running = false;
  }
  await wakeDue(desk);
  expect(asked).toEqual([lastEnd ?? ""]);
  const spent = desk.db
    .query<
      { begun_at: string | null; cost_usd: number; tokens_in: number },
      [string]
    >(
      "select begun_at, cost_usd, tokens_in from turn where agent_id = ? and cause = 'continued_on_mac'"
    )
    .all(id);
  expect(spent).toEqual([{ begun_at: null, cost_usd: 0.25, tokens_in: 3000 }]);
});

test("terminal-spend-without-wake: opened on his Mac and closed before any wake was due, its spend is still counted at the next wake", async () => {
  const { desk, fake, queue, waiting } = setup();
  const id = await waiting(HOUR);
  const session = agentOf(desk.db, id)?.session ?? "";
  const asked: string[] = [];
  desk.runtimes.fake = {
    ...fake.runtime,
    readSpentSince: (_ref: string, since: string) => {
      asked.push(since);
      return {
        contextFirst: null,
        contextLast: null,
        tokensCached: 0,
        tokensIn: 1000,
        tokensOut: 50,
      };
    },
  };
  await tapped(desk, id);
  // He chats there and closes it; no wake came due meanwhile.
  const s = fake.sessions.get(session);
  if (s) {
    s.running = false;
  }
  queue(id, "whatsapp:m1");
  advance(10 * MIN);
  await wakeDue(desk);
  expect(asked).toHaveLength(1);
  expect(
    desk.db
      .query<{ tokens_in: number }, [string]>(
        "select tokens_in from turn where agent_id = ? and cause = 'continued_on_mac'"
      )
      .all(id)
  ).toEqual([{ tokens_in: 1000 }]);
});

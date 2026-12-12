import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { clock, HOUR, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { HOME } from "../../core/platform";
import { agentsNow, queuedWordsOf } from "../../host/agents/agents-now";
import { agentLine } from "../../host/agents/registered-agents";
import { advance, setup } from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";

// The 22 Nov incident: his Claude app kept a process on an agent's session for hours, and its wakes waited silently.
// A wake on a session open outside the agent service still waits, and now says so: one log line per opening, and the agent's
// read names where it is open. Made-up agent, session record and process (this test's own).

const RECORDS = join(HOME, ".claude", "sessions");

afterEach(() => {
  setSystemTime();
  rmSync(join(RECORDS, `${process.pid}.json`), { force: true });
});

const opened = () =>
  logEvents(logFileOf(clock().toISOString()), "desk.session_open");

test("a due wake on a session open in his Claude app waits, is logged once, and shows on the agent", async () => {
  const { agentService, fake, queue, turns, waiting } = setup();
  const id = await waiting(HOUR);
  const session = agentOf(agentService.db, id)?.session ?? "";
  const before = opened().length;
  // His app opens the session: the runtime reads it running, and Claude's record names this process.
  const s = fake.sessions.get(session);
  if (s) {
    s.running = true;
  }
  mkdirSync(RECORDS, { recursive: true });
  writeFileSync(
    join(RECORDS, `${process.pid}.json`),
    JSON.stringify({
      entrypoint: "claude-desktop",
      pid: process.pid,
      sessionId: session,
      startedAt: clock().getTime(),
    })
  );
  const turnsBefore = turns(id).length;
  advance(HOUR + MIN);
  await wakeDue(agentService);
  advance(MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(turnsBefore);
  expect(opened().length - before).toBe(1);
  expect(opened().at(-1)).toMatchObject({ agent: id, runtime: "fake" });

  const a = agentsNow(agentService.db, clock().getTime()).find(
    (x) => x.id === id
  );
  expect(a?.sessionOpenIn).toBe("claude_app");
  expect(a?.sessionOpenSince).toEqual(expect.any(String));
  expect(a?.amber).toContain("session open in your Claude app");
  expect(agentLine(a ?? ({} as never))).toContain(
    "session open in your Claude app"
  );
  // Waiting for it there: what queued for it, oldest first, in words, at most 10.
  for (let i = 0; i < 12; i += 1) {
    queue(id, `made-up-${i}`, i === 0 ? "decision.answered" : undefined);
  }
  const queued = agentsNow(agentService.db, clock().getTime()).find(
    (x) => x.id === id
  )?.queued;
  expect(queued).toHaveLength(10);
  expect(queued).toContain("your answer to its card");
  expect(
    queuedWordsOf([
      {
        name: "message.received",
        payload: JSON.stringify({ chatName: "Kim Doe", source: "whatsapp" }),
      },
    ])
  ).toEqual(["a message in Kim Doe (whatsapp)"]);
  // Every live agent service event in words, never its wire name.
  for (const name of [
    "call.ended",
    "conversation.recorded",
    "decision.revision_asked",
    "main_question",
    "matter.handed_back",
    "matter.woke",
    "payment.booked",
    "reply.reacted",
    "stay.arrived",
    "t3_thread.changed",
  ]) {
    expect(queuedWordsOf([{ name, payload: "{}" }])).not.toEqual([name]);
  }

  // His app lets go: the wake runs, and the agent shows nothing open.
  if (s) {
    s.running = false;
  }
  rmSync(join(RECORDS, `${process.pid}.json`));
  await wakeDue(agentService);
  expect(turns(id).length).toBeGreaterThan(turnsBefore);
  expect(
    agentsNow(agentService.db, clock().getTime()).find((x) => x.id === id)
      ?.sessionOpenIn ?? null
  ).toBeNull();
});

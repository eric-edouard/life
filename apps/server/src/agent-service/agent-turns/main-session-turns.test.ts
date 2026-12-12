import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  agentOf,
  currentAssignmentOf,
  MAIN_ASK,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_SESSION_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { register } from "../assignments/assignment-writes";
import {
  askMainSession,
  isAsking,
  STOP_NEEDS_KEY,
  STOPPED,
  stopMainSession,
} from "../main-session/main-session";
import { messageOf } from "../main-session/main-session-prompt";
import {
  askEntryOf,
  openEntry,
  recordTold,
} from "../main-session/thread-entries";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import { sessionRuntime } from "../runtimes/session-runtime";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { BEGIN_WITHIN_MS } from "../wakes/wake-rule";
import {
  endLostTurns,
  endTurnsCutByRestart,
  endUnbegunTurns,
} from "./recover-agent-turns";
import { claimAgentTurn, rollbackUnstartedTurn } from "./run-agent-turn";

// Ask Life turn lifecycle tests: atomic claim+link, SessionLive rollback, post-dispatch restart, keyed Stop (a keyless one refused),
// sessionRuntime opening abort, and endUnbegunTurns ownership (Stage 2A, #1975). Made-up fixtures.

afterEach(() => {
  setSystemTime();
  setSettings({ desk: null });
});

test("atomic claim + link and SessionLive rollback: clears thread_entry.turn_id so numeric turn ID reuse never attaches a dangling link", () => {
  const { agentService } = setup();
  const mainId = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const a = agentOf(agentService.db, mainId);
  const s = currentAssignmentOf(agentService.db, mainId);
  if (!(a && s)) {
    throw new Error("Test: missing main agent");
  }
  const entryA = openEntry(agentService.db, { key: "ask-a", words: "First" });
  const turn1 = claimAgentTurn(agentService.db, {
    agent: a,
    assignmentId: s.id,
    cause: MAIN_ASK,
    threadEntryId: entryA,
  });
  expect(turn1).not.toBeNull();
  expect(askEntryOf(agentService.db, "ask-a")?.turn_id).toBe(turn1);

  expect(rollbackUnstartedTurn(agentService.db, turn1 ?? 0)).toBe(true);
  expect(turnOf(agentService.db, turn1 ?? 0)).toBeNull();
  expect(askEntryOf(agentService.db, "ask-a")?.turn_id).toBeNull();

  const entryB = openEntry(agentService.db, { key: "ask-b", words: "Second" });
  const turn2 = claimAgentTurn(agentService.db, {
    agent: a,
    assignmentId: s.id,
    cause: MAIN_ASK,
    threadEntryId: entryB,
  });
  expect(turn2).toBe(turn1);
  expect(askEntryOf(agentService.db, "ask-a")?.turn_id).toBeNull();
  expect(askEntryOf(agentService.db, "ask-b")?.turn_id).toBe(turn2);
});

test("post-dispatch restart: cut main_ask turn leaves turn_id intact so retry refuses auto-replay and endLostTurns settles unwatched main_ask as failed", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const inFlight = askMainSession(
    t.agentService,
    { key: "k-cut", words: "Book the flight" },
    () => undefined
  );
  await flush();
  expect(t.fake.said).toHaveLength(1);

  const restarted = { ...t.agentService, db: openAgentServiceStore(t.path) };
  endTurnsCutByRestart(restarted);
  const entry = askEntryOf(restarted.db, "k-cut");
  expect(entry?.turn_id).not.toBeNull();
  expect(entry?.answered_at).toBeNull();
  expect(turnOf(restarted.db, entry?.turn_id ?? 0)?.outcome).toBe("cut");

  const retried = await askMainSession(
    restarted,
    { key: "k-cut", words: "Book the flight" },
    () => undefined
  );
  expect(retried).toMatchObject({ kind: "error" });
  expect(t.fake.said).toHaveLength(1);

  t.fake.exit(t.fake.said[0]?.ref ?? "", false, { why: "cancelled" });
  await inFlight;

  const t2 = setup();
  const mainId = register(t2.agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const s = currentAssignmentOf(t2.agentService.db, mainId);
  const tid = Number(
    seeding(t2.agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, outcome) values (?, ?, ?, ?, 'replied')",
      [mainId, s?.id ?? "", MAIN_ASK, clock().toISOString()]
    ).lastInsertRowid
  );
  await endLostTurns(t2.agentService);
  expect(turnOf(t2.agentService.db, tid)?.outcome).toBe("failed");
});

test("keyed Stop: cancels queued ask immediately, cancels opening ask before prompt starts, leaves next ask alone on stale key, and refuses a Stop without its key", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  // The queue's Stop: a runtime that can't steer, so the second ask waits its turn.
  t.fake.isSteerless = true;

  const ask1 = askMainSession(
    t.agentService,
    { key: "k-1", words: "First" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  const ask2 = askMainSession(
    t.agentService,
    { key: "k-2", words: "Second" },
    () => undefined
  );
  expect(isAsking(t.agentService, "k-2")).toBe(true);
  expect(await stopMainSession(t.agentService, "k-2")).toBeUndefined();
  expect(await ask2).toMatchObject({ kind: "error", what: STOPPED });
  t.fake.hear(ref, { kind: "words", text: "Done 1." });
  t.fake.exit(ref);
  expect(await ask1).toMatchObject({ kind: "reply", text: "Done 1." });
  expect(t.fake.said).toHaveLength(1);

  const ask3 = askMainSession(
    t.agentService,
    { key: "k-3", words: "Third" },
    () => undefined
  );
  await flush();
  expect(await stopMainSession(t.agentService, "k-1")).toBe(
    "Life is not answering anything now."
  );
  t.fake.hear(ref, { kind: "words", text: "Done 3." });
  t.fake.exit(ref);
  expect(await ask3).toMatchObject({ kind: "reply", text: "Done 3." });

  const openingGate = Promise.withResolvers<void>();
  t.fake.duringTalk = async () => {
    await openingGate.promise;
  };
  const ask4 = askMainSession(
    t.agentService,
    { key: "k-4", words: "Fourth" },
    () => undefined
  );
  await flush();
  const saidBefore = t.fake.said.length;
  expect(await stopMainSession(t.agentService, "k-4")).toBeUndefined();
  openingGate.resolve();
  expect(await ask4).toMatchObject({ kind: "error", what: STOPPED });
  expect(t.fake.said.length).toBe(saidBefore);
  expect(askEntryOf(t.agentService.db, "k-4")?.turn_id).toBeNull();
  t.fake.duringTalk = undefined;

  const ask5 = askMainSession(
    t.agentService,
    { key: "k-5", words: "Fifth" },
    () => undefined
  );
  await flush();
  const res = await agentToolRequestHandler(t.agentService)(
    new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
      body: JSON.stringify({ key: "k-5", stop: true }),
      headers: {
        authorization: `Bearer ${localKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  expect(await res.json()).toEqual({ done: true });
  expect(await ask5).toMatchObject({ kind: "error", what: STOPPED });

  // A Stop without its ask's key is refused: it never guesses which ask he meant.
  const keyless = await agentToolRequestHandler(t.agentService)(
    new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
      body: JSON.stringify({ stop: true }),
      headers: {
        authorization: `Bearer ${localKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  expect(await keyless.json()).toEqual({
    done: false,
    why: STOP_NEEDS_KEY,
  });
});

test("sessionRuntime.talk aborts during open when signal fires and never prompts", async () => {
  const opened = Promise.withResolvers<void>();
  let prompted = false;
  let closed = false;
  const rt = sessionRuntime(
    {
      block: async () => undefined,
      link: (r) => `test://${r}`,
      readExchanges: () => Promise.resolve([]),
      readSessionState: async () => "idle",
    },
    async (_a, _resume, _opening) => {
      await opened.promise;
      return {
        close: () => {
          closed = true;
          return Promise.resolve();
        },
        exited: new Promise(() => undefined),
        prompt: () => {
          prompted = true;
          return {
            begun: Promise.resolve(),
            ended: Promise.resolve({ ok: true }),
          };
        },
        ref: "ses_new",
        steer: () => Promise.resolve(false),
        stop: async () => undefined,
      };
    }
  );
  const ac = new AbortController();
  const talking = rt.talk(
    {
      agentToolConnection: { key: "k", url: "http://127.0.0.1" },
      effort: null,
      folder: "/tmp",
      id: "agt_1",
      model: null,
      title: "Agent: Ask Life",
    },
    null,
    "Hello",
    () => undefined,
    ac.signal
  );
  ac.abort();
  opened.resolve();
  await expect(talking).rejects.toThrow("cancelled");
  expect(prompted).toBe(false);
  expect(closed).toBe(true);
});

test("endUnbegunTurns leaves watched MAIN_ASK turns to main-session's own limit so thread_entry settles atomically", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  t.fake.holdBegun();
  const pending = askMainSession(
    t.agentService,
    { key: "k-unbegun", words: "Still thinking" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said[0]?.ref ?? "";
  advance(BEGIN_WITHIN_MS + MIN);
  await endUnbegunTurns(t.agentService);
  const entry = askEntryOf(t.agentService.db, "k-unbegun");
  expect(turnOf(t.agentService.db, entry?.turn_id ?? 0)?.ended_at).toBeNull();
  t.fake.begin(ref);
  t.fake.hear(ref, { kind: "words", text: "Here it is." });
  t.fake.exit(ref);
  expect(await pending).toMatchObject({ kind: "reply", text: "Here it is." });
  expect(askEntryOf(t.agentService.db, "k-unbegun")?.answer).toBe(
    "Here it is."
  );
});

test("desk-rollback-untells-cards: an ask whose turn is rolled back hides none of the cards its prompt was told from the next ask", async () => {
  const { agentService } = setup();
  const mainId = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const a = agentOf(agentService.db, mainId);
  const s = currentAssignmentOf(agentService.db, mainId);
  if (!(a && s)) {
    throw new Error("Test: missing main agent");
  }
  openEntry(agentService.db, { key: "ask-first", words: "First" });
  advance(10 * MIN);
  const { id: card } = await submitOwnerRequest("planner", {
    context: "A made-up nudge.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "ok", label: "Nudge them" },
      { id: "wait", label: "Wait" },
    ],
    question: "Call the made-up garage?",
    title: "Call the made-up garage",
  });
  recordDelivered(card, { rules: ["test"], verdict: "deliver" }, clock());
  advance(10 * MIN);
  const entryA = openEntry(agentService.db, { key: "ask-a", words: "Ask A" });
  const turn = claimAgentTurn(agentService.db, {
    agent: a,
    assignmentId: s.id,
    cause: MAIN_ASK,
    threadEntryId: entryA,
  });
  const promptA = messageOf(agentService.db, { words: "Ask A" }, entryA);
  expect(promptA.told).toEqual([card]);
  recordTold(agentService.db, entryA, promptA.told);
  expect(rollbackUnstartedTurn(agentService.db, turn ?? 0)).toBe(true);

  advance(10 * MIN);
  const entryB = openEntry(agentService.db, { key: "ask-b", words: "Ask B" });
  expect(messageOf(agentService.db, { words: "Ask B" }, entryB).told).toEqual([
    card,
  ]);
});

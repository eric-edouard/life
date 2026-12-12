import { expect, test } from "bun:test";
import {
  agentOf,
  openTurn,
  selectQueuedEvents,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { register } from "../assignments/assignment-writes";
import { spendingStopInTurn } from "../owner-requests/spending-stop";
import type { Connection } from "../runtimes/session-runtime";
import { sessionRuntime } from "../runtimes/session-runtime";
import { flush, on, seeding, setup } from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { trackActiveTurn } from "./active-turns";
import {
  closeAssignment,
  fenceOpenTurn,
  stopAndSettleOpenTurn,
} from "./recover-agent-turns";
import { claimAgentTurn } from "./run-agent-turn";
import { markTurnBegun } from "./settle-agent-turn";

// Stage 2B execution reliability regressions (#1976): durable ask/handoff receipts, durable turn-input membership
// across restart, versioned card re-answers behind the public event ID, question lifetime across failed unbegun turns,
// spend-approval wait binding, and wedged begun-turn recovery. Made-up fixtures only.

test("a new session whose process is gone before its run ended is listed in his app, and its turn settles with real usage", async () => {
  const { desk } = setup();
  const exited = Promise.withResolvers<void>();
  const done = Promise.withResolvers<{
    ok: boolean;
    usage: {
      contextFirst: number | null;
      contextLast: number | null;
      tokensCached: number;
      tokensIn: number;
      tokensOut: number;
    };
  }>();
  // Mirror codex-app-runtime's 2-hop chain: exited.then -> resolve -> done.then -> tracked.then.
  const ended = done.promise.then((r) => r).then((r) => r);
  exited.promise.then(() => {
    done.resolve({
      ok: true,
      usage: {
        contextFirst: 100,
        contextLast: 100,
        tokensCached: 0,
        tokensIn: 50,
        tokensOut: 25,
      },
    });
  });
  const listGate = Promise.withResolvers<void>();
  let listStarted = false;

  const rt = sessionRuntime(
    {
      block: () => Promise.resolve(undefined),
      link: (ref) => `test://${ref}`,
      listInApp: async () => {
        listStarted = true;
        await listGate.promise;
      },
      readExchanges: () => Promise.resolve([]),
      readSessionState: () => Promise.resolve("idle"),
    },
    () =>
      Promise.resolve({
        close: () => Promise.resolve(),
        exited: exited.promise,
        prompt: () => ({
          begun: Promise.resolve(),
          ended,
        }),
        ref: "sess_list_race",
        steer: () => Promise.resolve(false),
        stop: () => Promise.resolve(),
      } satisfies Connection)
  );
  desk.runtimes = { fake: rt };

  const agent = register(desk, { brief: "Start race agent", runtime: "fake" });
  await wakeDue(desk);
  await flush();
  const turn = openTurn(desk.db, agent);
  expect(turn?.begun_at).not.toBeNull();
  // Process exit drives the 2-hop run.ended chain.
  exited.resolve();
  await flush();
  expect(listStarted).toBe(true);
  listGate.resolve();
  await flush();
  expect(await rt.state("sess_list_race")).toBe("idle");
  expect(turnOf(desk.db, turn?.id ?? 0)?.outcome).toBe("default_wait");
});

test("closeAssignment cancels an opening turn without a session and settles it as finished; stopAndSettleOpenTurn closes a stalled turn as failed", async () => {
  const { desk } = setup();
  const agentA = register(desk, { brief: "Opening agent", runtime: "fake" });
  const aA = agentOf(desk.db, agentA);
  const sA = on(desk, agentA);
  if (!aA) {
    throw new Error("Test: missing agentA");
  }
  const nowIso = clock().toISOString();
  seeding(desk.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_close', 'message.received', '{}', ?)",
    [sA.id, nowIso]
  );
  const turnA = claimAgentTurn(desk.db, {
    agent: aA,
    assignmentId: sA.id,
    cause: "event",
    selectedEvents: selectQueuedEvents(desk.db, sA.id),
  });
  if (turnA === null) {
    throw new Error("Test: claim failed");
  }
  expect(markTurnBegun(desk.db, turnA)).toBe(true);
  let cancelledA = false;
  trackActiveTurn(desk.db, turnA, {
    cancel: () => {
      cancelledA = true;
    },
  });
  // No session recorded on turnA yet, yet closeAssignment cancels its in-process handle and settles as finished.
  await closeAssignment(desk, sA.id, "done by test");
  expect(cancelledA).toBe(true);
  expect(turnOf(desk.db, turnA)?.outcome).toBe("finished");
  expect(
    desk.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_close'"
      )
      .get(sA.id)?.consumed_at
  ).not.toBeNull();

  // stopAndSettleOpenTurn (used by agent-changes.ts stop) cancels and closes a stalled turn as failed directly.
  const agentB = register(desk, { brief: "Stalled agent", runtime: "fake" });
  const aB = agentOf(desk.db, agentB);
  const sB = on(desk, agentB);
  if (!aB) {
    throw new Error("Test: missing agentB");
  }
  const turnB = claimAgentTurn(desk.db, {
    agent: aB,
    assignmentId: sB.id,
    cause: "deadline",
  });
  if (turnB === null) {
    throw new Error("Test: claimB failed");
  }
  let cancelledB = false;
  trackActiveTurn(desk.db, turnB, {
    cancel: () => {
      cancelledB = true;
    },
  });
  await stopAndSettleOpenTurn(desk, agentB, {
    ok: false,
    why: "he stopped its agent",
  });
  expect(cancelledB).toBe(true);
  expect(turnOf(desk.db, turnB)?.outcome).toBe("failed");

  // Live watchTurnRun with a recorded session: closeAssignment settles as "finished" and consumes handed events
  // before stopOpenRun triggers run.ended({ ok: false }), and fenceOpenTurn preserves its `why`.
  const agentC = register(desk, {
    brief: "Live watched agent",
    runtime: "fake",
  });
  const sC = on(desk, agentC);
  seeding(desk.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_live_close', 'message.received', '{}', ?)",
    [sC.id, nowIso]
  );
  await wakeDue(desk);
  await flush();
  const liveTurnC = openTurn(desk.db, agentC);
  expect(liveTurnC?.session).not.toBeNull();
  expect(liveTurnC?.begun_at).not.toBeNull();
  await closeAssignment(desk, sC.id, "done while live");
  await flush();
  expect(turnOf(desk.db, liveTurnC?.id ?? 0)?.outcome).toBe("finished");
  expect(
    desk.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_live_close'"
      )
      .get(sC.id)?.consumed_at
  ).not.toBeNull();

  const agentD = register(desk, {
    brief: "Live unbegun agent",
    runtime: "fake",
  });
  const sD = on(desk, agentD);
  const { fake } = setup();
  fake.holdBegun();
  desk.runtimes = { fake: fake.runtime };
  await wakeDue(desk);
  await flush();
  const liveTurnD = openTurn(desk.db, agentD);
  expect(liveTurnD?.session).not.toBeNull();
  expect(liveTurnD?.begun_at).toBeNull();
  await fenceOpenTurn(desk, agentD, (id) => id === sD.id, "moved to codex");
  await flush();
  expect(turnOf(desk.db, liveTurnD?.id ?? 0)?.outcome).toBe("failed");
  expect(
    desk.db
      .query<{ why_not_started: string | null }, [string]>(
        "select why_not_started from assignment where id = ?"
      )
      .get(sD.id)?.why_not_started
  ).toBe("moved to codex");
});

test("a plan runtime's turns count toward the spending stop at their model's list price (R2)", async () => {
  const { desk } = setup();
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();
  // A Claude turn on his plan: no bill (`cost_usd` null), a million output tokens of Opus.
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, model, tokens_in, tokens_cached, tokens_out) values (?, ?, 'deadline', ?, ?, ?, 'finished', 'claude:opus', 0, 0, 1000000)",
    [agent, s.id, at, at, at]
  );
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
    [agent, s.id, clock().toISOString()]
  );
  expect(await spendingStopInTurn(desk, agent, 0)).toContain(
    "past its spending stop"
  );
});

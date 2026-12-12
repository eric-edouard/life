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
import { flush, on, seeding, setup } from "../test-support/test-agent-service";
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
  const { agentService } = setup();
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
  agentService.runtimes = { fake: rt };

  const agent = register(agentService, {
    brief: "Start race agent",
    runtime: "fake",
  });
  await wakeDue(agentService);
  await flush();
  const turn = openTurn(agentService.db, agent);
  expect(turn?.begun_at).not.toBeNull();
  // Process exit drives the 2-hop run.ended chain.
  exited.resolve();
  await flush();
  expect(listStarted).toBe(true);
  listGate.resolve();
  await flush();
  expect(await rt.state("sess_list_race")).toBe("idle");
  expect(turnOf(agentService.db, turn?.id ?? 0)?.outcome).toBe("default_wait");
});

test("closeAssignment cancels an opening turn without a session and settles it as finished; stopAndSettleOpenTurn closes a stalled turn as failed", async () => {
  const { agentService } = setup();
  const agentA = register(agentService, {
    brief: "Opening agent",
    runtime: "fake",
  });
  const aA = agentOf(agentService.db, agentA);
  const sA = on(agentService, agentA);
  if (!aA) {
    throw new Error("Test: missing agentA");
  }
  const nowIso = clock().toISOString();
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_close', 'message.received', '{}', ?)",
    [sA.id, nowIso]
  );
  const turnA = claimAgentTurn(agentService.db, {
    agent: aA,
    assignmentId: sA.id,
    cause: "event",
    selectedEvents: selectQueuedEvents(agentService.db, sA.id),
  });
  if (turnA === null) {
    throw new Error("Test: claim failed");
  }
  expect(markTurnBegun(agentService.db, turnA)).toBe(true);
  let cancelledA = false;
  trackActiveTurn(agentService.db, turnA, {
    cancel: () => {
      cancelledA = true;
    },
  });
  // No session recorded on turnA yet, yet closeAssignment cancels its in-process handle and settles as finished.
  await closeAssignment(agentService, sA.id, "done by test");
  expect(cancelledA).toBe(true);
  expect(turnOf(agentService.db, turnA)?.outcome).toBe("finished");
  expect(
    agentService.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_close'"
      )
      .get(sA.id)?.consumed_at
  ).not.toBeNull();

  // stopAndSettleOpenTurn (used by agent-changes.ts stop) cancels and closes a stalled turn as failed directly.
  const agentB = register(agentService, {
    brief: "Stalled agent",
    runtime: "fake",
  });
  const aB = agentOf(agentService.db, agentB);
  const sB = on(agentService, agentB);
  if (!aB) {
    throw new Error("Test: missing agentB");
  }
  const turnB = claimAgentTurn(agentService.db, {
    agent: aB,
    assignmentId: sB.id,
    cause: "deadline",
  });
  if (turnB === null) {
    throw new Error("Test: claimB failed");
  }
  let cancelledB = false;
  trackActiveTurn(agentService.db, turnB, {
    cancel: () => {
      cancelledB = true;
    },
  });
  await stopAndSettleOpenTurn(agentService, agentB, {
    ok: false,
    why: "he stopped its agent",
  });
  expect(cancelledB).toBe(true);
  expect(turnOf(agentService.db, turnB)?.outcome).toBe("failed");

  // Live watchTurnRun with a recorded session: closeAssignment settles as "finished" and consumes handed events
  // before stopOpenRun triggers run.ended({ ok: false }), and fenceOpenTurn preserves its `why`.
  const agentC = register(agentService, {
    brief: "Live watched agent",
    runtime: "fake",
  });
  const sC = on(agentService, agentC);
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_live_close', 'message.received', '{}', ?)",
    [sC.id, nowIso]
  );
  await wakeDue(agentService);
  await flush();
  const liveTurnC = openTurn(agentService.db, agentC);
  expect(liveTurnC?.session).not.toBeNull();
  expect(liveTurnC?.begun_at).not.toBeNull();
  await closeAssignment(agentService, sC.id, "done while live");
  await flush();
  expect(turnOf(agentService.db, liveTurnC?.id ?? 0)?.outcome).toBe("finished");
  expect(
    agentService.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_live_close'"
      )
      .get(sC.id)?.consumed_at
  ).not.toBeNull();

  const agentD = register(agentService, {
    brief: "Live unbegun agent",
    runtime: "fake",
  });
  const sD = on(agentService, agentD);
  const { fake } = setup();
  fake.holdBegun();
  agentService.runtimes = { fake: fake.runtime };
  await wakeDue(agentService);
  await flush();
  const liveTurnD = openTurn(agentService.db, agentD);
  expect(liveTurnD?.session).not.toBeNull();
  expect(liveTurnD?.begun_at).toBeNull();
  await fenceOpenTurn(
    agentService,
    agentD,
    (id) => id === sD.id,
    "moved to codex"
  );
  await flush();
  expect(turnOf(agentService.db, liveTurnD?.id ?? 0)?.outcome).toBe("failed");
  expect(
    agentService.db
      .query<{ why_not_started: string | null }, [string]>(
        "select why_not_started from assignment where id = ?"
      )
      .get(sD.id)?.why_not_started
  ).toBe("moved to codex");
});

test("a plan runtime's turns count toward the spending stop at their model's list price (R2)", async () => {
  const { agentService } = setup();
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const s = on(agentService, agent);
  const at = clock().toISOString();
  // A Claude turn on his plan: no bill (`cost_usd` null), a million output tokens of Opus.
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, model, tokens_in, tokens_cached, tokens_out) values (?, ?, 'deadline', ?, ?, ?, 'finished', 'claude:opus', 0, 0, 1000000)",
    [agent, s.id, at, at, at]
  );
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
    [agent, s.id, clock().toISOString()]
  );
  expect(await spendingStopInTurn(agentService, agent, 0)).toContain(
    "past its spending stop"
  );
});

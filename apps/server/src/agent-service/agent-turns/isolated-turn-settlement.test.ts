import { afterEach, expect, setSystemTime, test } from "bun:test";

import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  filtersOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { MATTER_WOKE_EVENT } from "../../agent-service-reads/wake-policy";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import * as settingsModule from "../../core/settings";
import { register } from "../assignments/assignment-writes";
import { MAX_HANDED } from "../contracts/wake-rule";
import {
  activeTurnCredentialOf,
  issueTurnCredential,
  revokeTurnCredential,
} from "../runtimes/session-tool-credentials";
import { closeTurn, settleSkippedNudgeWait } from "../store/turn-writes";
import {
  advance,
  ahead,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { trackActiveTurn } from "./active-turns";
import { endLostTurns } from "./recover-agent-turns";
import { settleAgentTurn } from "./settle-agent-turn";

// D06b rev 3 & rev 5 settlement: never nudge isolated or cross-mode sessions (including parked restarts),
// preserve open assignments, consume only still-matching expired SQL waits and applied matter.woke (`why: "until"`)
// deadline events, and keep future timers and unrelated/new/changed events intact. Synthetic fixtures only.

afterEach(() => {
  setSystemTime();
  settingsModule.setSettings({ agentService: null, agentAccess: null });
});

const setIsolatedAccessMode = () =>
  settingsModule.setSettings({ agentAccess: "isolated" });

const usageOf = (tokensOut: number) => ({
  contextFirst: null,
  contextLast: null,
  tokensCached: 0,
  tokensIn: 10,
  tokensOut,
});

const nudgeCount = (said: { message: string }[]) =>
  said.filter((m) => m.message.startsWith("Before you stop")).length;

const openSyntheticTurn = (
  db: ReturnType<typeof setup>["agentService"]["db"],
  opts: {
    agent: string;
    assignment: string;
    begun?: boolean;
    cause?: string;
    matter?: string | null;
    outcome?: string | null;
    session: string | null;
    watched?: boolean;
  }
) => {
  const startedAt = clock().toISOString();
  const id = Number(
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at, outcome, matter_id) values (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        opts.agent,
        opts.assignment,
        opts.session,
        opts.cause ?? "deadline",
        startedAt,
        opts.begun === false ? null : startedAt,
        opts.outcome ?? null,
        opts.matter ?? null,
      ]
    ).lastInsertRowid
  );
  if (opts.session !== null) {
    seeding(db).run("update agent set session = ? where id = ?", [
      opts.session,
      opts.agent,
    ]);
  }
  if (opts.watched !== false) {
    trackActiveTurn(db, id, { isReminding: false, isWatched: true });
  }
  return id;
};

const seedEventAndInput = (
  db: ReturnType<typeof setup>["agentService"]["db"],
  opts: {
    appliedAt?: string | null;
    assignment: string;
    eventId: string;
    handedAt?: string;
    name: string;
    payload: string;
    receivedAt?: string;
    turnId?: number;
    turnInputReceivedAt?: string;
  }
) => {
  const receivedAt = opts.receivedAt ?? clock().toISOString();
  seeding(db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, ?, ?)",
    [opts.assignment, opts.eventId, opts.name, opts.payload, receivedAt]
  );
  if (opts.turnId !== undefined) {
    const refReceived = opts.turnInputReceivedAt ?? receivedAt;
    const handedAt = opts.handedAt ?? receivedAt;
    const appliedAt = opts.appliedAt === undefined ? handedAt : opts.appliedAt;
    seeding(db).run(
      "insert into turn_input (turn_id, source, ref, handed_at, applied_at) values (?, 'event', ?, ?, ?)",
      [opts.turnId, `${opts.eventId}@${refReceived}`, handedAt, appliedAt]
    );
  }
};

const eventStateOf = (
  db: ReturnType<typeof setup>["agentService"]["db"],
  assignment: string,
  eventId: string
) =>
  db
    .query<
      { consumed_at: string | null; dropped_at: string | null },
      [string, string]
    >(
      "select consumed_at, dropped_at from event where assignment_id = ? and event_id = ?"
    )
    .get(assignment, eventId);

test("D06b rev 3: isolated session skips nudge, closes turn as default_wait with usage, and keeps Matter open", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic bakery worker",
    matter: "mat_bakery_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const futureUntil = ahead(2 * HOUR);
  seeding(agentService.db).run(
    "update assignment set wait_until = ?, wait_is_default = 0 where id = ?",
    [futureUntil, asg]
  );
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_bakery_1",
    session: "life-isolated-worker-abc",
  });

  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(42),
  });
  expect(closed).toBe(true);
  expect(nudgeCount(fake.said)).toBe(0);
  const settled = turnOf(agentService.db, turn);
  expect(settled?.outcome).toBe("default_wait");
  expect(settled?.reminded_at).toBeNull();
  expect(settled?.ended_at).not.toBeNull();
  const row = agentService.db
    .query<{ tokens_out: number | null }, [number]>(
      "select tokens_out from turn where id = ?"
    )
    .get(turn);
  expect(row?.tokens_out).toBe(42);
  // Assignment remains open with its future wait intact.
  const after = assignmentOf(agentService.db, asg);
  expect(after?.closed_at).toBeNull();
  expect(after?.wait_until).toBe(futureUntil);
});

test("D06b rev 3: live TurnCredentialGrant.isolated skips nudge even without life-isolated- session prefix", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic grant worker",
    matter: "mat_grant_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_grant_1",
    session: null,
  });
  issueTurnCredential(agentService.db, {
    agentId: agent,
    assignmentId: asg,
    isolated: true,
    power: "full",
    subjectId: "mat_grant_1",
    turnId: turn,
  });

  try {
    const closed = await settleAgentTurn(agentService, turn, {
      ok: true,
      usage: usageOf(17),
    });
    expect(closed).toBe(true);
    expect(nudgeCount(fake.said)).toBe(0);
    expect(turnOf(agentService.db, turn)?.outcome).toBe("default_wait");
    expect(assignmentOf(agentService.db, asg)?.closed_at).toBeNull();
  } finally {
    revokeTurnCredential(agentService.db, turn);
  }
});

test("D06b rev 3: cross-mode full session skips nudge when readSettings().agentAccess is isolated", async () => {
  const { agentService, fake } = setup();
  setIsolatedAccessMode();
  const agent = register(agentService, {
    brief: "Synthetic cross-mode worker",
    matter: "mat_cross_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const futureUntil = ahead(3 * HOUR);
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id = ?",
    [futureUntil, asg]
  );
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_cross_1",
    session: "ses_full_worker_1",
  });

  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(21),
  });
  expect(closed).toBe(true);
  expect(nudgeCount(fake.said)).toBe(0);
  expect(turnOf(agentService.db, turn)?.outcome).toBe("default_wait");
  expect(turnOf(agentService.db, turn)?.reminded_at).toBeNull();
  expect(assignmentOf(agentService.db, asg)?.closed_at).toBeNull();
  expect(assignmentOf(agentService.db, asg)?.wait_until).toBe(futureUntil);
});

test("D06b rev 3: parked restart never nudges isolated or cross-mode sessions and issues no credential", async () => {
  const { agentService, fake } = setup();
  // Case A: isolated parked turn in Full Access mode (switched back after restart).
  const isoAgent = register(agentService, {
    brief: "Synthetic parked isolated worker",
    matter: "mat_parked_iso",
    runtime: "fake",
  });
  const isoAsg = currentAssignmentOf(agentService.db, isoAgent)?.id ?? "";
  const isoSession = "life-isolated-worker-parked-1";
  fake.sessions.set(isoSession, { running: false });
  const isoTurn = openSyntheticTurn(agentService.db, {
    agent: isoAgent,
    assignment: isoAsg,
    matter: "mat_parked_iso",
    outcome: "default_wait",
    session: isoSession,
    watched: false,
  });

  await endLostTurns(agentService);
  expect(nudgeCount(fake.said)).toBe(0);
  expect(activeTurnCredentialOf(agentService.db, isoTurn)).toBeUndefined();
  expect(turnOf(agentService.db, isoTurn)?.ended_at).not.toBeNull();
  expect(turnOf(agentService.db, isoTurn)?.outcome).toBe("default_wait");
  expect(assignmentOf(agentService.db, isoAsg)?.closed_at).toBeNull();

  // Case B: full parked turn while readSettings().agentAccess === "isolated".
  setIsolatedAccessMode();
  const fullAgent = register(agentService, {
    brief: "Synthetic parked full worker",
    matter: "mat_parked_full",
    runtime: "fake",
  });
  const fullAsg = currentAssignmentOf(agentService.db, fullAgent)?.id ?? "";
  const fullSession = "ses_full_parked_2";
  fake.sessions.set(fullSession, { running: false });
  const fullTurn = openSyntheticTurn(agentService.db, {
    agent: fullAgent,
    assignment: fullAsg,
    matter: "mat_parked_full",
    outcome: "default_wait",
    session: fullSession,
    watched: false,
  });

  await endLostTurns(agentService);
  expect(nudgeCount(fake.said)).toBe(0);
  expect(activeTurnCredentialOf(agentService.db, fullTurn)).toBeUndefined();
  expect(turnOf(agentService.db, fullTurn)?.ended_at).not.toBeNull();
  expect(turnOf(agentService.db, fullTurn)?.outcome).toBe("default_wait");
  expect(assignmentOf(agentService.db, fullAsg)?.closed_at).toBeNull();
});

test("D06b rev 5: expired SQL wait on non-Matter renews via writeWait+defaultWaitOf (preserving filters) and does not re-wake on next tick", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic direct task worker",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const filters = [{ chat: "chat_bakery" }];
  const expiredUntil = new Date(clock().getTime() - 2 * MIN).toISOString();
  seeding(agentService.db).run(
    "update assignment set wait_events = ?, wait_until = ?, wait_reason = 'follow up', wait_is_default = 0 where id = ?",
    [JSON.stringify(filters), expiredUntil, asg]
  );
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    session: "life-isolated-worker-sql-nonmatter",
  });

  const beforeNow = clock().getTime();
  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(5),
  });
  expect(closed).toBe(true);
  expect(nudgeCount(fake.said)).toBe(0);

  const after = assignmentOf(agentService.db, asg);
  expect(after?.closed_at).toBeNull();
  expect(after?.wait_is_default).toBe(1);
  expect(after?.wait_until).not.toBeNull();
  expect(Date.parse(after?.wait_until ?? "")).toBe(beforeNow + DAY);
  expect(after ? filtersOf(after) : []).toEqual(filters);

  // Next wake tick does not immediately repeat.
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)).toBeNull();
});

test("D06b rev 5: expired SQL wait on Matter clears only wait_until (preserving filters and reason) and does not re-wake on next tick", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic matter worker",
    matter: "mat_sql_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const filters = [{ chat: "chat_vendor" }];
  const expiredUntil = new Date(clock().getTime() - 5 * MIN).toISOString();
  seeding(agentService.db).run(
    "update assignment set wait_events = ?, wait_until = ?, wait_reason = 'check vendor reply', wait_is_default = 0 where id = ?",
    [JSON.stringify(filters), expiredUntil, asg]
  );
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_sql_1",
    session: "life-isolated-worker-sql-matter",
  });

  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(8),
  });
  expect(closed).toBe(true);
  expect(nudgeCount(fake.said)).toBe(0);

  const after = assignmentOf(agentService.db, asg);
  expect(after?.closed_at).toBeNull();
  expect(after?.wait_until).toBeNull();
  expect(after?.wait_reason).toBe("check vendor reply");
  expect(after?.wait_is_default).toBe(0);
  expect(after ? filtersOf(after) : []).toEqual(filters);

  // Next wake tick does not immediately repeat.
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)).toBeNull();
});

test("D06b rev 5: future or changed SQL wait is preserved untouched on skipped-nudge settlement", () => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Synthetic changed wait worker",
    matter: "mat_changed_wait",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const expiredUntil = new Date(clock().getTime() - MIN).toISOString();
  const changedUntil = ahead(4 * HOUR);
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id = ?",
    [changedUntil, asg]
  );

  // Stale expectedWaitUntil does not clear the changed wait.
  expect(
    settleSkippedNudgeWait(
      agentService.db,
      asg,
      expiredUntil,
      clock().getTime()
    )
  ).toBe(false);
  expect(assignmentOf(agentService.db, asg)?.wait_until).toBe(changedUntil);

  // Future matching wait is not cleared either.
  expect(
    settleSkippedNudgeWait(
      agentService.db,
      asg,
      changedUntil,
      clock().getTime()
    )
  ).toBe(false);
  expect(assignmentOf(agentService.db, asg)?.wait_until).toBe(changedUntil);
});

test("D06b rev 5: canonical matter.woke deadline events (why: until) are consumed selectively, leaving unrelated/unapplied/refused/changed/new events intact", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic matter deadline worker",
    matter: "mat_mw_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  seeding(agentService.db).run(
    "update assignment set wait_until = null where id = ?",
    [asg]
  );

  const t0 = clock().toISOString();
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_mw_1",
    session: "life-isolated-worker-mw-1",
  });

  // 1. Applied canonical deadline event -> MUST be consumed (even if it reached MAX_HANDED).
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_due",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ until: t0, why: "until" }),
    receivedAt: t0,
    turnId: turn,
  });
  // Add prior turns to push mw_due to MAX_HANDED so we verify consumed_at wins over dropped_at.
  for (let i = 1; i < MAX_HANDED; i += 1) {
    const oldTurn = openSyntheticTurn(agentService.db, {
      agent,
      assignment: asg,
      matter: "mat_mw_1",
      outcome: "failed",
      session: `life-isolated-worker-old-${i}`,
      watched: false,
    });
    seeding(agentService.db).run("update turn set ended_at = ? where id = ?", [
      t0,
      oldTurn,
    ]);
    seeding(agentService.db).run(
      "insert into turn_input (turn_id, source, ref, handed_at, applied_at) values (?, 'event', ?, ?, ?)",
      [oldTurn, `mw_due@${t0}`, t0, t0]
    );
  }

  // 2. Unrelated matter.woke (`why: "news"`) -> NOT consumed.
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_news",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "news" }),
    receivedAt: t0,
    turnId: turn,
  });

  // 3. Unrelated non-matter event -> NOT consumed.
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "msg_other",
    name: "message.received",
    payload: JSON.stringify({ chat: "chat_1" }),
    receivedAt: t0,
    turnId: turn,
  });

  // 4. Unapplied matter.woke deadline event (`applied_at = null`) -> NOT consumed.
  seedEventAndInput(agentService.db, {
    appliedAt: null,
    assignment: asg,
    eventId: "mw_unapplied",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "until" }),
    receivedAt: t0,
    turnId: turn,
  });

  // 5. Refused-step cutoff: applied at/after stepRefusal.at -> NOT consumed.
  advance(5 * 1000);
  const tRefused = clock().toISOString();
  seedEventAndInput(agentService.db, {
    appliedAt: tRefused,
    assignment: asg,
    eventId: "mw_refused",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "until" }),
    receivedAt: tRefused,
    turnId: turn,
  });
  trackActiveTurn(agentService.db, turn, {
    isReminding: false,
    isWatched: true,
    step: () => "step-2",
    stepRefusal: { at: clock().getTime(), step: "step-2" },
  });

  // 6. Changed revision: event row has newer received_at than turn_input.ref -> NOT consumed.
  const tChanged = new Date(clock().getTime() + 1000).toISOString();
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_changed",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "until" }),
    receivedAt: tChanged,
    turnId: turn,
    turnInputReceivedAt: t0,
  });

  // 7. New arrival not in turn_input -> NOT consumed.
  seedEventAndInput(agentService.db, {
    assignment: asg,
    eventId: "mw_new",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "until" }),
    receivedAt: tChanged,
  });

  // 8. Malformed JSON payload -> never throws, NOT consumed.
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_malformed",
    name: MATTER_WOKE_EVENT,
    payload: "{not-json",
    receivedAt: t0,
    turnId: turn,
  });

  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(12),
  });
  expect(closed).toBe(true);
  expect(nudgeCount(fake.said)).toBe(0);

  // Only mw_due was consumed (and NOT dropped despite MAX_HANDED).
  expect(
    eventStateOf(agentService.db, asg, "mw_due")?.consumed_at
  ).not.toBeNull();
  expect(eventStateOf(agentService.db, asg, "mw_due")?.dropped_at).toBeNull();

  for (const id of [
    "mw_news",
    "msg_other",
    "mw_unapplied",
    "mw_refused",
    "mw_changed",
    "mw_new",
    "mw_malformed",
  ]) {
    const st = eventStateOf(agentService.db, asg, id);
    expect(st?.consumed_at).toBeNull();
    expect(st?.dropped_at).toBeNull();
  }
});

test("D06b rev 5: canonical matter.woke deadline consumption prevents immediate repeat on next wake tick while preserving later arrivals", async () => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Synthetic matter tick worker",
    matter: "mat_tick_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  seeding(agentService.db).run(
    "update assignment set wait_until = null where id = ?",
    [asg]
  );

  const t0 = clock().toISOString();
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    matter: "mat_tick_1",
    session: "life-isolated-worker-tick-1",
  });
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_deadline_only",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ until: t0, why: "until" }),
    receivedAt: t0,
    turnId: turn,
  });

  await settleAgentTurn(agentService, turn, { ok: true, usage: usageOf(4) });
  expect(queuedEvents(agentService.db, asg)).toHaveLength(0);

  // Next wake tick does NOT immediately repeat.
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)).toBeNull();

  // Later arrival after settlement is preserved and wakes once due.
  advance(11 * MIN);
  seedEventAndInput(agentService.db, {
    assignment: asg,
    eventId: "mw_later_news",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "news" }),
    receivedAt: clock().toISOString(),
  });
  advance(2 * MIN);
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)).not.toBeNull();
});

test("D06b rev 5: unbegun turn never consumes matter.woke deadline events", () => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Synthetic unbegun worker",
    matter: "mat_unbegun_1",
    runtime: "fake",
  });
  const asg = currentAssignmentOf(agentService.db, agent)?.id ?? "";
  const t0 = clock().toISOString();
  const turn = openSyntheticTurn(agentService.db, {
    agent,
    assignment: asg,
    begun: false,
    matter: "mat_unbegun_1",
    session: "life-isolated-worker-unbegun",
  });
  seedEventAndInput(agentService.db, {
    appliedAt: t0,
    assignment: asg,
    eventId: "mw_unbegun",
    name: MATTER_WOKE_EVENT,
    payload: JSON.stringify({ why: "until" }),
    receivedAt: t0,
    turnId: turn,
  });

  expect(
    closeTurn(agentService.db, {
      assignmentId: asg,
      at: t0,
      consumeMatterDeadlines: true,
      maxHanded: MAX_HANDED,
      outcome: "default_wait",
      refusedBeforeIso: null,
      session: "life-isolated-worker-unbegun",
      turnId: turn,
      usage: undefined,
    })
  ).toBe(true);
  expect(
    eventStateOf(agentService.db, asg, "mw_unbegun")?.consumed_at
  ).toBeNull();
});

test("control: Full Access turn in Full Access mode still nudges normally", async () => {
  const { agentService, fake } = setup();
  const agent = register(agentService, {
    brief: "Synthetic full control worker",
    runtime: "fake",
  });
  await wakeDue(agentService);
  const turn = openTurn(agentService.db, agent)?.id ?? 0;
  const sessionRef = agentOf(agentService.db, agent)?.session ?? "";
  const session = fake.sessions.get(sessionRef);
  if (session) {
    session.running = false;
  }

  const closed = await settleAgentTurn(agentService, turn, {
    ok: true,
    usage: usageOf(9),
  });
  expect(closed).toBe(false);
  expect(nudgeCount(fake.said)).toBe(1);
  expect(turnOf(agentService.db, turn)?.reminded_at).not.toBeNull();
  expect(agentOf(agentService.db, agent)?.status).toBe("active");
});

test("a turn cut by his interrupt is no failed try: an event is dropped only after MAX_HANDED turns failed on it", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const agent = register(agentService, { brief: "Bake", runtime: "fake" });
  const assignment = currentAssignmentOf(db, agent)?.id ?? "";
  const at = clock().toISOString();
  seedEventAndInput(db, {
    assignment,
    eventId: "evt_flour",
    name: "message.received",
    payload: "{}",
    receivedAt: at,
  });
  const turnEnding = (outcome: "cut" | "failed") => {
    const turnId = openSyntheticTurn(db, {
      agent,
      assignment,
      session: null,
      watched: false,
    });
    seeding(db).run(
      "insert into turn_input (turn_id, source, ref, handed_at, applied_at) values (?, 'event', ?, ?, ?)",
      [turnId, `evt_flour@${at}`, at, at]
    );
    closeTurn(db, {
      assignmentId: assignment,
      at,
      maxHanded: MAX_HANDED,
      outcome,
      refusedBeforeIso: null,
      session: null,
      turnId,
      usage: undefined,
    });
  };
  turnEnding("cut");
  turnEnding("cut");
  for (let i = 1; i < MAX_HANDED; i += 1) {
    turnEnding("failed");
  }
  expect(eventStateOf(db, assignment, "evt_flour")?.dropped_at).toBeNull();
  turnEnding("failed");
  expect(eventStateOf(db, assignment, "evt_flour")?.dropped_at).toBe(at);
});

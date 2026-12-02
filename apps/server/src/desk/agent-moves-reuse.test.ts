import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY, MIN } from "../core/clock";
import { agentOf, assignmentOf, openTurn } from "../host/desk-read";
import { latestSwitchSessionOf } from "../host/move-read";
import type { AgentChange } from "../records/registered-agent";
import { openAssignment, register, setWait, writeNotes } from "./agent-actions";
import { advanceMoves, applyHandOver } from "./agent-moves";
import { settleAgentTurn } from "./agent-turns/settle-agent-turn";
import { wakeDue } from "./desk-clock";
import type { Desk } from "./desk-store";
import { fakeRuntime } from "./runtimes/fake-runtime";
import { ANA, advance, ahead, on, setup, toDo, withBook } from "./test-desk";

// Lossless runtime switches: reusing an idle prior session on the target runtime, falling back to fresh when gone or
// running, carrying fresh NOTES.md on resumed isOwn wakes, and preserving prior 'runtime' session rows on rollback.

afterEach(() => {
  setSystemTime();
});

const STEP = "obs_00000000a078";

/** His `hand_over` as the desk applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
function move(desk: Desk, c: Omit<AgentChange, "action">, ask: string) {
  return desk.db.transaction(() => {
    const r = applyHandOver(desk, ask, { action: "hand_over", ...c }, {});
    desk.db.run(
      "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
      [
        ask,
        "id" in r ? r.id : null,
        "error" in r ? r.error : null,
        clock().toISOString(),
      ]
    );
    return r;
  })();
}

/** Ends `id`'s open turn on `rt` deterministically (as `test-desk.ts`'s `end` does for `fake`). */
async function endOn(
  desk: Desk,
  rt: ReturnType<typeof fakeRuntime>,
  id: string
) {
  const s = rt.sessions.get(agentOf(desk.db, id)?.session ?? "");
  if (s) {
    s.running = false;
  }
  await settleAgentTurn(desk, openTurn(desk.db, id)?.id ?? 0, { ok: true });
}

/** Runs a runtime switch for `id` to `to` through its notes turn and commit, optionally writing `notes` during the notes turn. */
async function commitRuntimeSwitch(
  desk: Desk,
  id: string,
  to: string,
  ask: string,
  endRun: () => Promise<void>,
  notes?: string
) {
  expect(move(desk, { agent: id, runtime: to }, ask)).toEqual({ id });
  await advanceMoves(desk);
  await wakeDue(desk);
  if (notes) {
    writeNotes(desk, on(desk, id), notes);
  }
  await endRun();
  await advanceMoves(desk);
}

/** A desk with `fake` and `other` runtimes, and an agent holding a matter, waiting after its first turn. */
async function holding() {
  const t = setup();
  t.desk.embedder = null;
  const other = fakeRuntime();
  t.desk.runtimes.other = other.runtime;
  const old = register(t.desk, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    runtime: "fake",
    steps: [STEP],
  });
  await wakeDue(t.desk);
  await setWait(t.desk, on(t.desk, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, old, other };
}

test("switching A -> B -> A resumes A's prior idle session with fresh NOTES.md on an isOwn agent", async () => {
  const { desk, dir, fake } = setup();
  desk.embedder = null;
  const other = fakeRuntime();
  desk.runtimes.other = other.runtime;
  const id = register(desk, {
    brief: "Test brief: own subject",
    folder: dir,
    runtime: "fake",
  });
  await wakeDue(desk);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "waiting",
    until: ahead(DAY),
  });
  await endOn(desk, fake, id);
  const first = agentOf(desk.db, id);
  expect(first?.session).toBeTruthy();

  // Switch fake -> other (no prior session on other: starts fresh).
  await commitRuntimeSwitch(desk, id, "other", "ask_to_other", () =>
    endOn(desk, fake, id)
  );
  expect(agentOf(desk.db, id)).toMatchObject({
    runtime: "other",
    session: null,
  });
  await wakeDue(desk);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, id);
  const otherSession = agentOf(desk.db, id)?.session;
  expect(otherSession).toBeTruthy();

  // Switch other -> fake: prior fake session is idle, so it is reopened and resumed with fresh NOTES.md.
  await commitRuntimeSwitch(
    desk,
    id,
    "fake",
    "ask_back_to_fake",
    () => endOn(desk, other, id),
    "Test notes: latest handoff from other"
  );
  expect(agentOf(desk.db, id)).toMatchObject({
    link: first?.link,
    runtime: "fake",
    session: first?.session,
  });
  expect(
    desk.db
      .query<
        {
          ended_at: string | null;
          ref: string;
          runtime: string;
          why_ended: string | null;
        },
        [string]
      >(
        "select runtime, ref, ended_at, why_ended from session where agent_id = ? order by rowid"
      )
      .all(id)
  ).toEqual([
    {
      ended_at: null,
      ref: first?.session ?? "",
      runtime: "fake",
      why_ended: null,
    },
    {
      ended_at: expect.any(String),
      ref: otherSession ?? "",
      runtime: "other",
      why_ended: "runtime",
    },
  ]);

  await wakeDue(desk);
  const resumed = fake.said.at(-1);
  expect(resumed?.ref).toBe(first?.session ?? "");
  expect(resumed?.message).toContain("Test notes: latest handoff from other");
  expect(resumed?.message).toContain("notes above");
});

test.each(["gone", "running"] as const)(
  "switching back falls back cleanly to a fresh session when the prior session is %s",
  async (state) => {
    const { desk, end, fake, old, other } = await holding();
    const firstSession = agentOf(desk.db, old)?.session ?? "";
    await commitRuntimeSwitch(desk, old, "other", `ask_1_${state}`, () =>
      end(old)
    );
    await wakeDue(desk);
    await setWait(desk, on(desk, old), {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(desk, other, old);

    if (state === "gone") {
      fake.sessions.delete(firstSession);
    } else {
      fake.sessions.set(firstSession, { running: true });
    }

    await commitRuntimeSwitch(desk, old, "fake", `ask_2_${state}`, () =>
      endOn(desk, other, old)
    );
    expect(agentOf(desk.db, old)).toMatchObject({
      runtime: "fake",
      session: null,
    });
    await wakeDue(desk);
    const freshSession = agentOf(desk.db, old)?.session;
    expect(freshSession).toBeTruthy();
    expect(freshSession).not.toBe(firstSession);
  }
);

test("rolling back a switch that reused a prior session leaves the target's prior 'runtime' session row intact", async () => {
  const { desk, end, fake, old, other } = await holding();
  const first = agentOf(desk.db, old);
  const firstSession = first?.session ?? "";
  await commitRuntimeSwitch(desk, old, "other", "ask_to_other", () => end(old));
  await wakeDue(desk);
  const otherSession = agentOf(desk.db, old)?.session ?? "";
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);

  // Switch back to fake (reusing firstSession), then fail the first wake so it rolls back.
  await commitRuntimeSwitch(desk, old, "fake", "ask_back_fail", () =>
    endOn(desk, other, old)
  );
  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "fake",
    session: firstSession,
  });

  fake.isFailing = true;
  await wakeDue(desk);
  await advanceMoves(desk);

  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "other",
    session: otherSession,
  });
  expect(latestSwitchSessionOf(desk.db, old, "fake")).toEqual({
    link: first?.link ?? "",
    ref: firstSession,
  });
  expect(
    desk.db
      .query<
        {
          ended_at: string | null;
          ref: string;
          runtime: string;
          why_ended: string | null;
        },
        [string]
      >(
        "select runtime, ref, ended_at, why_ended from session where agent_id = ? order by rowid"
      )
      .all(old)
  ).toEqual([
    {
      ended_at: expect.any(String),
      ref: firstSession,
      runtime: "fake",
      why_ended: "runtime",
    },
    {
      ended_at: null,
      ref: otherSession,
      runtime: "other",
      why_ended: null,
    },
  ]);

  // A subsequent switch back once fake recovers still reuses firstSession.
  fake.isFailing = false;
  await commitRuntimeSwitch(desk, old, "fake", "ask_back_ok", () =>
    endOn(desk, other, old)
  );
  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "fake",
    session: firstSession,
  });
});

test("switching a matter holder back to its prior idle session resets handed_step and includes fresh NOTES.md without repeating firstTurnOf", async () => {
  const matter = { id: "matter_00000000a078", steps: [STEP] };
  await withBook([toDo(STEP, "I'll fix the boiler")], matter, async () => {
    const { desk, end, fake, old, other } = await holding();
    const firstSession = agentOf(desk.db, old)?.session ?? "";
    const asg = on(desk, old);

    await commitRuntimeSwitch(desk, old, "other", "ask_matter_to_other", () =>
      end(old)
    );
    await wakeDue(desk);
    await setWait(desk, asg, {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(desk, other, old);
    expect(
      desk.db
        .query<{ step: string }, [string]>(
          "select step from handed_step where assignment_id = ?"
        )
        .all(asg.id)
    ).toEqual([{ step: STEP }]);

    await commitRuntimeSwitch(
      desk,
      old,
      "fake",
      "ask_matter_back",
      () => endOn(desk, other, old),
      "Test notes: plumber confirmed Friday"
    );
    expect(agentOf(desk.db, old)?.session).toBe(firstSession);
    expect(
      desk.db
        .query<{ step: string }, [string]>(
          "select step from handed_step where assignment_id = ?"
        )
        .all(asg.id)
    ).toEqual([]);

    await wakeDue(desk);
    const resumed = fake.said.at(-1);
    expect(resumed?.ref).toBe(firstSession);
    expect(resumed?.message).toContain("Test notes: plumber confirmed Friday");
    expect(resumed?.message).toContain(STEP);
    expect(resumed?.message).toContain("notes above");
    expect(resumed?.message).not.toContain("Your first turn");
  });
});

test("a secondary isOwn assignment waking after move clears still receives NOTES.md when its previous turn ran on another session", async () => {
  const { desk, end, fake, old, other } = await holding();
  const firstSession = agentOf(desk.db, old)?.session ?? "";
  // Give `other` a distinct session ref sequence from `fake` (real runtimes never share session ids).
  const baseStart = other.runtime.start;
  other.runtime.start = async (agent, brief) => {
    const started = await baseStart(agent, brief);
    const ref = `other-${started.ref}`;
    const state = other.sessions.get(started.ref);
    if (state) {
      other.sessions.delete(started.ref);
      other.sessions.set(ref, state);
    }
    return { ...started, link: `other://${ref}`, ref };
  };
  const ownId = openAssignment(desk, old, { openedBy: "owner" });
  const own = assignmentOf(desk.db, ownId);
  if (!own) {
    throw new Error("missing own assignment");
  }
  await setWait(desk, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(2 * DAY),
  });

  // Switch to other (notes turns run on both assignments on fake).
  await commitRuntimeSwitch(
    desk,
    old,
    "other",
    "ask_sec_to_other",
    async () => {
      await end(old);
      await wakeDue(desk);
      await end(old);
    }
  );
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "matter wait",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);
  writeNotes(desk, own, "Test notes: own assignment update from other");

  // Switch back to fake (reusing firstSession): notes turns run on other's distinct session, so own's prevTurn is on other.
  await commitRuntimeSwitch(desk, old, "fake", "ask_sec_back", async () => {
    await endOn(desk, other, old);
    await wakeDue(desk);
    await endOn(desk, other, old);
  });
  expect(agentOf(desk.db, old)?.session).toBe(firstSession);
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "matter done",
    until: ahead(5 * DAY),
  });
  await endOn(desk, fake, old);

  // Now own wakes with move === null, but prevTurn.session !== firstSession.
  // Even if that first wake fails before beginning (`begun_at === null`), its retry must still receive NOTES.md.
  advance(2 * DAY + MIN);
  fake.isFailing = true;
  await wakeDue(desk);
  fake.isFailing = false;
  advance(15 * MIN);
  await wakeDue(desk);
  const ownResumed = fake.said.at(-1);
  expect(ownResumed?.ref).toBe(firstSession);
  expect(ownResumed?.message).toContain(
    "Test notes: own assignment update from other"
  );
  await setWait(desk, own, {
    events: [ANA],
    reason: "own next",
    until: ahead(DAY),
  });
  await endOn(desk, fake, old);

  // Next normal wake on the same session (move === null and prevTurn.session === firstSession) omits NOTES.md.
  advance(DAY + MIN);
  await wakeDue(desk);
  expect(fake.said.at(-1)?.message).not.toContain(
    "Test notes: own assignment update from other"
  );
});

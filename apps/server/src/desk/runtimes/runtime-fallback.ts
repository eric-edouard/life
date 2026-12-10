import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { BUILT_IN_RUNTIME } from "../../core/names";
import { type AgentRow, agentOf, openTurn } from "../../desk-store/desk-read";
import {
  type ParkedSession,
  runtimeBlocksOf,
  unfinishedMoves,
} from "../../desk-store/move-read";
import { type Desk, forgetShownSteps } from "../store/desk-writes";

import type { Runtime } from "./contract";

// The runtime fallback (the owner's word of 22 Nov 2026: a new user may have no Claude or Codex, and everything must
// still work through pi). A start is refused only when pi can't run either; an agent with no session yet whose runtime
// can't run takes pi at its wake, its home runtime, model and effort kept (`runtime_fallback`), and goes back home to
// them on its own once that runs again (`returnFromFallbacks`). An agent with a session never falls back here (one agent, one session: a session
// can't change runtime): it waits on its runtime, its health says so, and his move (`hand_over`) offers another.

const now = () => clock().toISOString();

/** The runtime `desk` drives for `name`, if registered: the one lookup every desk caller uses. */
export const runtimeFor = (desk: Desk, name: string): Runtime | undefined =>
  desk.runtimes[name];

/** Why `runtime` can't run now: its own block, or none the desk drives by that name. */
export const blockOf = async (desk: Desk, runtime: string) => {
  const r = runtimeFor(desk, runtime);
  return r ? await r.block() : `no runtime ${runtime} the desk drives`;
};

/** Why a start on `runtime` can't run: none while it, or else pi, runs. */
export async function startBlockOf(desk: Desk, runtime: string) {
  const why = await blockOf(desk, runtime);
  if (!why || runtime === BUILT_IN_RUNTIME) {
    return why;
  }
  const pi = await blockOf(desk, BUILT_IN_RUNTIME);
  return pi && `${why}; ${BUILT_IN_RUNTIME}: ${pi}`;
}

/**
 * Agent `id` on `runtime`, its session/link `session` (a parked one reused, with the model and effort it ran on) or
 * cleared with its model and effort (fresh, on the runtime's default).
 */
export const setRuntime = (
  db: Desk["db"],
  id: string,
  runtime: string,
  session?: ParkedSession | null
) =>
  db.run(
    "update agent set runtime = ?, model = ?, effort = ?, session = ?, link = ? where id = ?",
    [
      runtime,
      session?.model ?? null,
      session?.effort ?? null,
      session?.ref ?? null,
      session?.link ?? null,
      id,
    ]
  );

/**
 * Agent `id` switched to `runtime`, in the caller's transaction: its open session parked (`why_ended` `parkedAs`: his
 * move's `'runtime'`, the trip home's `'fallback'`, `returnFromFallbacks`), the parked `reusable` one reopened, else a fresh one at its next wake (what was handed to the old session handed again);
 * a fallback it was on is over.
 */
export function switchRuntime(
  db: Desk["db"],
  id: string,
  runtime: string,
  reusable: ParkedSession | null,
  parkedAs: "fallback" | "runtime" = "runtime"
) {
  setRuntime(db, id, runtime, reusable);
  db.run(
    "update session set ended_at = ?, why_ended = ? where agent_id = ? and ended_at is null",
    [now(), parkedAs, id]
  );
  if (reusable) {
    db.run(
      "update session set ended_at = null, why_ended = null where agent_id = ? and ref = ? and runtime = ? and why_ended in ('runtime', 'fallback')",
      [id, reusable.ref, runtime]
    );
  }
  for (const s of db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ?"
    )
    .all(id)) {
    forgetShownSteps(db, s.id);
  }
  db.run("delete from runtime_fallback where agent_id = ?", [id]);
}

/**
 * Whether agent `a`'s session is seen stopped (its runtime says idle or gone; none at all is), so a switch of its
 * runtime, either way, never leaves two sessions on one agent's door. Anything else, a failed look included, waits.
 */
export async function isSessionDone(desk: Desk, a: AgentRow) {
  if (!a.session) {
    return true;
  }
  const state = await runtimeFor(desk, a.runtime)
    ?.state(a.session)
    .catch(() => null);
  return state === "idle" || state === "gone";
}

/**
 * Agent `a` as it runs now: on pi when it has no session yet and its runtime can't run while pi can (said once in the
 * log, `desk.runtime_fallback`; its home runtime kept in `runtime_fallback` until it goes back); else as it is.
 * `block` is the caller's, asked once per runtime.
 */
export async function runnableAgentOf(
  desk: Desk,
  a: AgentRow,
  block = (runtime: string) => blockOf(desk, runtime)
): Promise<AgentRow> {
  // A move under way (his switch committed, its first turn not begun) is his choice of runtime: the fallback waits for it.
  const isMoving = unfinishedMoves(desk.db).some(
    (m) => m.agent_id === a.id || m.to_agent === a.id
  );
  if (a.session || a.runtime === BUILT_IN_RUNTIME || isMoving) {
    return a;
  }
  const why = await block(a.runtime);
  if (!why || (await block(BUILT_IN_RUNTIME))) {
    return a;
  }
  desk.db.transaction(() => {
    setRuntime(desk.db, a.id, BUILT_IN_RUNTIME);
    desk.db.run(
      "insert or replace into runtime_fallback (agent_id, from_runtime, from_model, from_effort, at) values (?, ?, ?, ?, ?)",
      [a.id, a.runtime, a.model, a.effort, now()]
    );
  })();
  log("desk.runtime_fallback", {
    agent: a.id,
    from: a.runtime,
    to: BUILT_IN_RUNTIME,
    why,
  });
  return {
    ...a,
    effort: null,
    link: null,
    model: null,
    runtime: BUILT_IN_RUNTIME,
  };
}

/**
 * Each tick: every agent on pi by the fallback goes back to its home runtime once the desk's last look says that runs
 * (`runtime_block` null, never unchecked), between turns and with no move under way, its pi session parked: its next
 * wake starts fresh there on its notes, on the model and effort it left. One his move took elsewhere is no longer a fallback.
 */
export async function returnFromFallbacks(desk: Desk) {
  const { db } = desk;
  const blocks = runtimeBlocksOf(db);
  const moving = new Set(
    unfinishedMoves(db).flatMap((m) => [m.agent_id, m.to_agent ?? ""])
  );
  const rows = db
    .query<
      {
        agent_id: string;
        from_effort: string | null;
        from_model: string | null;
        from_runtime: string;
      },
      []
    >(
      "select agent_id, from_runtime, from_model, from_effort from runtime_fallback"
    )
    .all();
  for (const f of rows) {
    const a = agentOf(db, f.agent_id);
    if (!a || a.status === "ended" || a.runtime !== BUILT_IN_RUNTIME) {
      db.run("delete from runtime_fallback where agent_id = ?", [f.agent_id]);
      continue;
    }
    if (
      blocks[f.from_runtime] !== null ||
      moving.has(a.id) ||
      openTurn(db, a.id) ||
      // biome-ignore lint/performance/noAwaitInLoops: one agent at a time, its session looked at before it moves
      !(await isSessionDone(desk, a))
    ) {
      continue;
    }
    // His ask may have claimed a turn while the session was looked at: it goes back after that turn.
    const isBack = db.transaction(() => {
      if (openTurn(db, a.id)) {
        return false;
      }
      switchRuntime(db, a.id, f.from_runtime, null, "fallback");
      db.run("update agent set model = ?, effort = ? where id = ?", [
        f.from_model,
        f.from_effort,
        a.id,
      ]);
      return true;
    })();
    if (!isBack) {
      continue;
    }
    log("desk.runtime_fallback", {
      agent: a.id,
      from: BUILT_IN_RUNTIME,
      to: f.from_runtime,
    });
    // pi's kept process for its parked session would idle on for its keep-warm time: closed now.
    if (a.session) {
      await runtimeFor(desk, BUILT_IN_RUNTIME)
        ?.stop(a.session)
        .catch((e) =>
          log("desk.runtime_fallback", {
            agent: a.id,
            ...errorOf(e),
            ok: false,
            what: "close",
          })
        );
    }
  }
}

import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  openTurn,
  runtimeOf,
} from "../../agent-service-reads/agent-service-read";
import type { ParkedSession } from "../../agent-service-reads/move-read";
import {
  runtimeBlocksOf,
  unfinishedMoves,
} from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { BUILT_IN_RUNTIME, capabilitiesOf } from "../../core/runtimes";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import {
  clearRuntimeFallback,
  recordRuntimeFallback,
  switchAgentSession,
} from "../store/agent-session-writes";

import type { Runtime } from "./contract";

// The runtime fallback (the owner's word of 22 Nov 2026: a new user may have no Claude, and everything must
// still work through pi). A Codex block is shown directly; an agent with no session yet whose runtime
// can't run takes pi at its wake, its home runtime, model and effort kept (`runtime_fallback`), and goes back home to
// them on its own once that runs again (`returnFromFallbacks`). An agent with a session never falls back here (one agent, one session: a session
// can't change runtime): it waits on its runtime, its health says so, and his move (`hand_over`) offers another.

// A Codex choice stays on that account even before its first session.
const canFallBack = (runtime: string): boolean =>
  capabilitiesOf(runtime)?.fallsBackToBuiltIn === true;

const now = () => clock().toISOString();

/** The runtime `agentService` drives for `name`, if registered: the one lookup every agent service caller uses. */
export const runtimeFor = (
  agentService: AgentService,
  name: string
): Runtime | undefined => agentService.runtimes[name];

/** Why `runtime` can't run now: its own block, or none the agent service drives by that name. */
export const blockOf = async (agentService: AgentService, runtime: string) => {
  const r = runtimeFor(agentService, runtime);
  return r ? await r.block() : `no runtime ${runtime} the agent service drives`;
};

/**
 * Why `start` can't run: none while the runtime it takes (`runtimeOf`: the one it names, else its role's, else the
 * agent service's default), or else pi, runs. Every start asks here once, never naming a runtime itself.
 */
export async function startBlockOf(
  agentService: AgentService,
  start: Parameters<typeof runtimeOf>[0]
) {
  const runtime = runtimeOf(start);
  const why = await blockOf(agentService, runtime);
  if (why === undefined || !canFallBack(runtime)) {
    return why;
  }
  const pi = await blockOf(agentService, BUILT_IN_RUNTIME);
  return pi && `${why}; ${BUILT_IN_RUNTIME}: ${pi}`;
}

/**
 * Agent `id` switched to `runtime`, in the caller's transaction: its open session parked (`why_ended` `parkedAs`: his
 * move's `'runtime'`, the trip home's `'fallback'`, `returnFromFallbacks`), the parked `reusable` one reopened, else a fresh one at its next wake (what was handed to the old session handed again);
 * a fallback it was on is over.
 */
export function switchAgentRuntime(
  db: AgentService["db"],
  id: string,
  runtime: string,
  reusable: ParkedSession | null,
  parkedAs: "fallback" | "runtime" = "runtime"
) {
  switchAgentSession(db, {
    agentId: id,
    at: now(),
    parkedAs,
    reusable,
    runtime,
  });
}

/**
 * Whether agent `a`'s session is seen stopped (its runtime says idle or gone; none at all is), so a switch of its
 * runtime, either way, never leaves two sessions on one agent's agent tool server. Anything else, a failed look included, waits.
 */
export async function isSessionDone(agentService: AgentService, a: AgentRow) {
  if (!a.session) {
    return true;
  }
  const state = await runtimeFor(agentService, a.runtime)
    ?.state(a.session)
    .catch(() => null);
  return state === "idle" || state === "gone";
}

/**
 * Agent `a` as it runs now: on pi when it has no session yet and its runtime can't run while pi can (said once in the
 * log, `desk.runtime_fallback`; its home runtime kept in `runtime_fallback` until it goes back); else as it is.
 * `block` is the caller's, asked once per runtime.
 */
export async function applyRuntimeFallbackIfNeeded(
  agentService: AgentService,
  a: AgentRow,
  block = (runtime: string) => blockOf(agentService, runtime)
): Promise<AgentRow> {
  // A move under way (his switch committed, its first turn not begun) is his choice of runtime: the fallback waits for it.
  const isMoving = unfinishedMoves(agentService.db).some(
    (m) => m.agent_id === a.id || m.to_agent === a.id
  );
  if (a.session || !canFallBack(a.runtime) || isMoving) {
    return a;
  }
  const why = await block(a.runtime);
  if (!why || (await block(BUILT_IN_RUNTIME))) {
    return a;
  }
  runAgentServiceTransaction(agentService.db, () => {
    recordRuntimeFallback(agentService.db, a, BUILT_IN_RUNTIME, now());
  });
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
 * Each tick: every agent on pi by the fallback goes back to its home runtime once the agent service's last look says that runs
 * (`runtime_block` null, never unchecked), between turns and with no move under way, its pi session parked: its next
 * wake starts fresh there on its notes, on the model and effort it left. One his move took elsewhere is no longer a fallback.
 */
export async function returnFromFallbacks(agentService: AgentService) {
  const { db } = agentService;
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
      clearRuntimeFallback(db, f.agent_id);
      continue;
    }
    if (
      blocks[f.from_runtime] !== null ||
      moving.has(a.id) ||
      openTurn(db, a.id) ||
      // biome-ignore lint/performance/noAwaitInLoops: one agent at a time, its session looked at before it moves
      !(await isSessionDone(agentService, a))
    ) {
      continue;
    }
    // His ask may have claimed a turn while the session was looked at: it goes back after that turn.
    const isBack = db.transaction(() => {
      if (openTurn(db, a.id)) {
        return false;
      }
      switchAgentSession(db, {
        agentId: a.id,
        at: now(),
        effort: f.from_effort,
        model: f.from_model,
        parkedAs: "fallback",
        reusable: null,
        runtime: f.from_runtime,
      });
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
      await runtimeFor(agentService, BUILT_IN_RUNTIME)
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

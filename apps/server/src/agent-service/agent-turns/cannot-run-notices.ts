import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import {
  agentNameOf,
  shortMatterTitleOf,
} from "../../agent-service-reads/agent-label";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  activeAgents,
  agentOf,
  assignmentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import type { CannotRun } from "../../agent-service-reads/cannot-run";
import {
  cannotRunName,
  readAllCannotRun,
  readCannotRun,
} from "../../agent-service-reads/cannot-run";
import type { MoveRow } from "../../agent-service-reads/move-read";
import {
  failureWordsOf,
  moveOn,
  runtimeWordOf,
} from "../../agent-service-reads/move-read";
import { clock, HOUR, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { zoneAt } from "../../memory/time/zone-store";
import { titleOfMatter } from "../../records/matter-event";
import type { PrePromptRefusal } from "../../wire/main-session-wire";
import {
  presentPrePromptRefusal,
  presentWorkerLimitFailure,
} from "../../wire/main-session-wire";
import { tellUnchecked } from "../assignments/reminder-assignment";
import type { RunEnd } from "../contracts/contract";
import { saveCursor, writing } from "../store/agent-service-writes";
import { tellStillFailing } from "../store/handed-results";
import { insertNoticeEntry } from "../store/thread-notice-writes";
import { oweThreadPush } from "../store/thread-push-queue";

// An agent whose move failed or that can't run (docs/glossary.md, "Can't-run notice"): Life tells him once, on his
// thread, in plain words, with why. Code and no model: the AI may be what is down. Raw errors go to Life's log alone.

/** Starts refused this long without one let through are told: a short outage passes unsaid. */
export const TELL_AFTER = 10 * MIN;
/** Two refusals further apart than this are two outages. */
const BROKEN_AFTER = HOUR;
/** Refused again within this, its starts are being refused now (covers the 15-min backoff ceiling). */
const STILL_REFUSED_WITHIN = 20 * MIN;

/** Spacing before retrying a refused agent start: 15 s for 2 min, 1 min until told, then 5 min -> 15 min after told. Pure. */
export function retryWaitOf(
  state: Pick<CannotRun, "since" | "toldAt">,
  nowMs = clock().getTime()
): number {
  if (state.toldAt !== undefined) {
    const afterTold = Math.max(0, nowMs - Date.parse(state.toldAt));
    return afterTold < 20 * MIN ? 5 * MIN : 15 * MIN;
  }
  if (state.since === undefined) {
    return 0;
  }
  const elapsed = Math.max(0, nowMs - Date.parse(state.since));
  return elapsed < 2 * MIN ? 15 * SECOND : MIN;
}

type Trouble = Pick<CannotRun, "kind" | "reason">;

const NEVER_STARTED =
  "Something went wrong on your computer before it could start.";

/** What his computer refused a start of `a` for, as far as Life can see. */
const onComputerOf = (a: Pick<AgentRow, "folder">): Trouble => ({
  kind: "computer",
  reason: existsSync(a.folder)
    ? NEVER_STARTED
    : "Its folder is missing from your computer.",
});

/** A classified refusal of an agent's start as he reads it on a notice: Ask Life's own words (`presentPrePromptRefusal`) where they don't speak of his ask. */
function refusedOf(refusal: PrePromptRefusal): Trouble {
  const { program = "Your AI account" } = refusal;
  switch (refusal.reason) {
    case "signed_out":
      return {
        kind: "ai",
        reason: `${program} is signed out. Sign in again from AI accounts in Life’s menu on your computer.`,
      };
    case "check_unavailable":
      return { kind: "ai", reason: "Life couldn’t check your AI account." };
    case "account_unavailable":
    case "missing_host_hooks":
      return { kind: "ai", reason: presentPrePromptRefusal(refusal).text };
    case "memory_only":
      return {
        kind: "agent",
        reason:
          "DeepSeek covers memory only. Choose another AI for it in Settings › AI usage.",
      };
    case "account_mismatch":
      return {
        kind: "agent",
        reason:
          "It’s set to a different account than its session. Choose one in Settings › AI usage.",
      };
    case "no_agent_choice":
    case "model_paused":
    case "model_unavailable":
    case "isolated_unavailable":
    case "previous_work_unconfirmed":
      return { kind: "agent", reason: presentPrePromptRefusal(refusal).text };
    default: {
      const unreachable: never = refusal.reason;
      throw new Error(`Unhandled refusal: ${String(unreachable)}`);
    }
  }
}

const PROVIDER_REASONS = {
  permission_error:
    "Your AI provider denied access. Check AI accounts in Life’s menu on your computer.",
  transport_error: "The connection to your AI provider was interrupted.",
  usage_limit: "Your AI reached its limit.",
  validation_error:
    "Your AI provider rejected the request. Check its model in Settings › AI usage.",
} as const;

/** Why a turn of `a` failed, as he reads it. */
function failedOf(a: AgentRow, end: RunEnd, hasBegun: boolean): Trouble {
  if (end.failure === "provider") {
    const { providerFailure, providerResetAt, providerUsage } = end;
    return {
      kind: providerFailure === "validation_error" ? "agent" : "ai",
      reason:
        providerFailure === "usage_limit" &&
        (providerUsage !== undefined || providerResetAt !== undefined)
          ? presentWorkerLimitFailure(
              {
                limit: providerUsage?.limit,
                provider: providerUsage?.provider ?? "AI provider",
                resetAt: providerResetAt,
              },
              { timeZoneOf: zoneAt }
            )
          : providerFailure === undefined
            ? "Your AI provider didn’t answer."
            : PROVIDER_REASONS[providerFailure],
    };
  }
  return hasBegun
    ? { kind: "computer", reason: "It keeps running into errors." }
    : onComputerOf(a);
}

const titleOfMatterId = (id: string | null | undefined) => {
  const matter =
    typeof id === "string" ? readMatterById(readMergedInto()(id)) : undefined;
  return matter ? titleOfMatter(matter) : undefined;
};

/** Agent `a` as a notice names it: `agentNameOf`, on one short line. */
const nameOf = (a: AgentRow, matter?: string) =>
  shortMatterTitleOf(agentNameOf(a, matter));

const save = (db: Database, agent: string, state: CannotRun): void => {
  saveCursor(db, cannotRunName(agent), JSON.stringify(state));
};

/** Tells him, once until a turn of `a` runs to its end: unless told where he asked (`isToldThere`), or as one of all the agents its AI holds up. */
function tellCannotRun(
  db: Database,
  a: AgentRow,
  state: CannotRun,
  isToldThere: boolean
) {
  if (state.toldAt !== undefined) {
    return;
  }
  const at = clock();
  const isAi = state.kind === "ai";
  const isSaid =
    isToldThere ||
    a.role !== null ||
    (isAi &&
      activeAgents(db).some((x) => {
        const other =
          x.runtime === a.runtime ? readCannotRun(db, x.id) : undefined;
        return other?.isForItsAi === true && other.reason === state.reason;
      }));
  save(db, a.id, {
    ...state,
    ...(isAi && !isSaid && { isForItsAi: true as const }),
    toldAt: at.toISOString(),
  });
  if (isSaid) {
    return;
  }
  const who = isAi
    ? `Your agents on ${runtimeWordOf(a.runtime)}`
    : `“${nameOf(a, titleOfMatterId(currentAssignmentOf(db, a.id)?.matter_id))}”`;
  const entry = insertNoticeEntry(db, {
    answer: `${who} can’t run right now. ${state.reason}`,
    at: at.toISOString(),
    refs: [],
  });
  oweThreadPush(db, "thread.failed", entry, at, undefined, {
    unsolicited: true,
  });
}

/**
 * A start of `a` on its assignment `s` was refused before its prompt, so no turn holds it (`PrePromptCancelled`, or its
 * AI blocked): kept (`CannotRun`), its first raw error (`why`) logged, and told after `TELL_AFTER`. Work he handed on
 * is told in its own conversation instead, at once when the refusal says why; a reminder's on its own line; an agent
 * whose move is under way by that move, should it fail (`tellMoveFailed`).
 */
export function recordRefusedStart(
  db: Database,
  a: AgentRow,
  s: AssignmentRow,
  { refusal, why }: { refusal?: PrePromptRefusal; why: string }
) {
  const at = clock();
  const was = readCannotRun(db, a.id);
  const quietFor = at.getTime() - Date.parse(was?.last ?? "");
  const isUnbroken = was?.since !== undefined && quietFor < BROKEN_AFTER;
  const trouble = refusal ? refusedOf(refusal) : onComputerOf(a);
  const since = (isUnbroken ? was.since : undefined) ?? at.toISOString();
  const state: CannotRun = {
    ...was,
    ...trouble,
    last: at.toISOString(),
    since,
  };
  const isLate = at.getTime() - Date.parse(since) >= TELL_AFTER;
  const isMoving = moveOn(db, s) !== undefined;
  if (!isUnbroken) {
    log("agent-service.runtime", {
      agent: a.id,
      error: why,
      ok: false,
      what: "refused",
    });
  }
  writing(db, () => {
    // Persisted on each non-held retry so `last` advances the backoff window accurately.
    if (
      !isUnbroken ||
      quietFor >= retryWaitOf(was, at.getTime()) ||
      was.reason !== trouble.reason
    ) {
      save(db, a.id, state);
    }
    const text = refusal
      ? presentPrePromptRefusal(refusal).text
      : `The agent on this can’t run right now. ${trouble.reason}`;
    const isToldThere =
      (refusal !== undefined || (isLate && !isMoving)) &&
      tellStillFailing(db, s.id, { stopped: text, text });
    if (!isLate || isMoving) {
      return;
    }
    tellUnchecked(db, s, "ai");
    tellCannotRun(db, a, state, isToldThere);
  });
}

/**
 * Turn of `a` on `s` failed, in the transaction that ends it: why is kept, and told once its retries are `spent`,
 * unless he was told where he asked (`isToldThere`). A first turn that never began has none: whoever started it hears
 * it as the answer, and an ask of his in its own conversation. `reason`: why Life itself refused it.
 */
export function recordFailedTurn(
  db: Database,
  a: AgentRow,
  s: AssignmentRow,
  {
    end,
    hasBegun,
    reason,
    spent,
  }: {
    end: RunEnd;
    hasBegun: boolean;
    reason?: string;
    spent: { isToldThere: boolean } | undefined;
  }
) {
  if (a.status !== "active" || a.role !== null || end.why === "cancelled") {
    return;
  }
  const { since: _since, ...was } = readCannotRun(db, a.id) ?? {};
  const state: CannotRun = {
    ...was,
    ...(reason === undefined
      ? failedOf(a, end, hasBegun)
      : { kind: "agent" as const, reason }),
    last: clock().toISOString(),
  };
  save(db, a.id, state);
  if (spent && moveOn(db, s) === undefined) {
    tellCannotRun(db, a, state, spent.isToldThere);
  }
}

/** A turn of `agent` ran to its end: it can run, and so can its AI, whose next outage is news again. */
export function recordRan(db: Database, agent: string) {
  if (readCannotRun(db, agent)) {
    saveCursor(db, cannotRunName(agent), null);
  }
  const runtime = agentOf(db, agent)?.runtime;
  for (const x of activeAgents(db)) {
    const other = x.runtime === runtime ? readCannotRun(db, x.id) : undefined;
    if (other?.isForItsAi) {
      const { isForItsAi: _isForItsAi, ...state } = other;
      save(db, x.id, state);
    }
  }
}

/** `agent` changed AI: what stopped it on the other one is over, unless it is on his computer (`isTold`: its failed move said so). */
export function forgetAiTrouble(db: Database, agent: string, isTold = false) {
  const state = readCannotRun(db, agent);
  if (state && state.kind !== "computer") {
    saveCursor(db, cannotRunName(agent), null);
  } else if (state && isTold) {
    save(db, agent, { ...state, toldAt: clock().toISOString() });
  }
}

/** Whether starts of `agent` are refused still: none due would leave an old refusal standing. */
export const refusedSinceOf = (db: Database, agent: string) => {
  const state = readCannotRun(db, agent);
  return state?.since !== undefined &&
    clock().getTime() - Date.parse(state.last) < STILL_REFUSED_WITHIN
    ? Date.parse(state.since)
    : undefined;
};

/** The agents whose starts wait on backoff after a refused start (before and after he is told). */
export const retryHeldAgents = (db: Database): Set<string> => {
  const nowMs = clock().getTime();
  return new Set(
    [...readAllCannotRun(db)].flatMap(([agent, state]) => {
      if (state.since === undefined) {
        return [];
      }
      const wait = retryWaitOf(state, nowMs);
      return wait > 0 && nowMs - Date.parse(state.last) < wait ? [agent] : [];
    })
  );
};

/** Tells him the move he asked for (`m`) did not go, where what it moves stays, and why. In the transaction that fails it. */
export function tellMoveNotDone(
  db: Database,
  m: Pick<MoveRow, "agent_id" | "assignment_id" | "to_agent" | "to_runtime">,
  why: string
) {
  const a = agentOf(db, m.agent_id);
  if (!a) {
    return;
  }
  const matter = titleOfMatterId(
    (m.assignment_id === null
      ? currentAssignmentOf(db, a.id)
      : assignmentOf(db, m.assignment_id)
    )?.matter_id
  );
  const what =
    m.assignment_id === null ? nameOf(a, matter) : (matter ?? "Your work");
  // A matter's new agent is made for the move: named by its AI, as he asked for it.
  const to = m.to_runtime === null ? agentOf(db, m.to_agent ?? "") : null;
  const verb = m.assignment_id === null ? "switch" : "move";
  const at = clock();
  const entry = insertNoticeEntry(db, {
    answer: `“${what}” couldn’t ${verb} to ${
      to ? `“${nameOf(to)}”` : runtimeWordOf(m.to_runtime ?? "")
    }, so it stays ${to ? "with the agent it had" : `on ${runtimeWordOf(a.runtime)}`}. ${why}`,
    at: at.toISOString(),
    refs: [],
  });
  oweThreadPush(db, "thread.failed", entry, at);
}

/** Tells him move `m` failed (`m.failed`), in the transaction that marks it: silent where he ended it himself, or the matter closed. */
export function tellMoveFailed(db: Database, m: MoveRow) {
  if (
    m.failed === "replaced" ||
    m.failed === "stopped" ||
    m.failed === "matter_closed"
  ) {
    return;
  }
  const trouble =
    m.failed === "not_started"
      ? readCannotRun(db, m.to_agent ?? m.agent_id)
      : undefined;
  tellMoveNotDone(
    db,
    m,
    trouble && Date.parse(trouble.last) >= Date.parse(m.moved_at ?? "")
      ? trouble.reason
      : failureWordsOf(db, m)
  );
}

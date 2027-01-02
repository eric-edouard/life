import type {
  AgentRow,
  AssignmentRow,
  SelectedEvent,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentHomeOf,
  agentOf,
  assignmentOf,
  isWaiting,
  lastTurns,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import {
  ENDED_WITHOUT_RESULT,
  FAILED_WITHOUT_RESULT,
} from "../../agent-service-reads/agent-service-schema";
import { isReadsSession } from "../../agent-service-reads/agent-service-turn-reads";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { handedAsksOf } from "../../agent-service-reads/handed-work-reads";
import { reminderById } from "../../agent-service-reads/reminder-reads";
import { isLookedBefore } from "../../agent-service-reads/reminder-schedule";
import { hasUnreadMainQuestion } from "../../agent-service-reads/requested-work";
import { isIsolatedThread } from "../../agent-service-reads/t3-thread-class";
import { HIS_WORDS } from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import { commitPaths } from "../../core/git";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { readSettings, settings } from "../../core/settings";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { zoneAt } from "../../memory/time/zone-store";
import type { TurnOutcome } from "../../records/registered-agent";
import {
  COULD_NOT_FINISH,
  CUT_BY_RESTART,
  NO_ANSWER,
  presentWorkerLimitFailure,
  RUN_FAILURE,
} from "../../wire/main-session-wire";
import { stopOpenRun } from "../assignments/assignment-writes";
import { isHoldingNews } from "../assignments/held-news";
import {
  endLookBefore,
  lookingAt,
  tellUnchecked,
} from "../assignments/reminder-assignment";
import { sessionAgentFor } from "../assignments/session-agent";
import type { Run, RunEnd, Usage } from "../contracts/contract";
import { SessionLive } from "../contracts/contract";
import { defaultWaitOf, failuresOf, MAX_HANDED } from "../contracts/wake-rule";
import { runtimeFor } from "../runtimes/runtime-for";
import {
  activeTurnCredentialOf,
  issueTurnCredential,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { closeOpenAssignment, writeWait } from "../store/agent-service-writes";
import { deliverHandedWork, tellStillFailing } from "../store/handed-results";
import { oweThreadPush } from "../store/thread-push-queue";
import { endUnansweredEntriesOfTurn } from "../store/thread-writes";
import {
  beginTurn,
  clearTurnReminded,
  closeTurn,
  recordTurnInputEvents,
  recordTurnUsage,
  settleSkippedNudgeWait,
  setTurnReminded,
} from "../store/turn-writes";
import {
  activeTurnOf,
  drivenTurnOf,
  refusedStepAt,
  trackActiveTurn,
  unwatchTurn,
} from "./active-turns";
import { recordFailedTurn, recordRan } from "./cannot-run-notices";
import { readFailedStandingAsk } from "./failed-standing-ask";
import { nudgeTextOf, turnRuleOf } from "./turn-modes";

// One settlement path for every agent service turn (clock wakes, Ask Life, reminders, move fencing, recovery): tracks active
// in-process turns with their exact frozen/handed event rows and cancel hooks, marks a turn begun once, and settles
// outcome, usage, exact event delivery, and optional thread-entry state in one atomic transaction.

/**
 * Commits agent `a`'s home (`agentHomeOf`) in his agents repo (`agentService.agentsRepo`) after
 * a turn: in code, never left to the agent. A failure is logged, never fatal.
 */
function commitAgentFiles(a: AgentRow, s: AssignmentRow) {
  const repo = settings().agentService?.agentsRepo;
  if (typeof repo !== "string" || repo === "") {
    return;
  }
  const home = agentHomeOf(repo, a);
  const inRepo =
    typeof home === "string" && home !== "" ? pathInside(repo, home) : null;
  if (inRepo === null) {
    return;
  }
  try {
    commitPaths(
      repo,
      [inRepo || "."],
      `agent service: ${a.id}'s turn on ${s.id}`
    );
  } catch (error) {
    log("agent-service.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "commit",
    });
  }
}

const now = () => clock().toISOString();

/**
 * Marks turn `turn` under way, once: the event rows handed to it at its claim (`turn_input`) now settle with it, live,
 * across `SessionLive` parks, and after a restart; a turn that never began settles none (`closeTurn`).
 */
export const markTurnBegun = (db: AgentService["db"], turn: number) =>
  db.transaction(() => {
    const t = db
      .query<Pick<TurnRow, "assignment_id" | "cause" | "matter_id">, [number]>(
        "select assignment_id, cause, matter_id from turn where id = ? and begun_at is null and ended_at is null"
      )
      .get(turn);
    if (!t) {
      return false;
    }
    beginTurn(db, turn, now());
    log("agent-service.turn", {
      assignment: t.assignment_id,
      matter: t.matter_id ?? undefined,
      phase: "begun",
      turn,
    });
    return true;
  })();

/**
 * Hands the event rows `events` still queued to running turn `turn` as steered (`turn_input`; call inside a
 * transaction): his words among them unapplied until a refusal makes the worker read them (`applyRefusal`).
 */
export const handSteeredEventsTo = (
  db: AgentService["db"],
  turn: number,
  events: readonly SelectedEvent[]
): void => {
  const at = now();
  const isHis = (e: SelectedEvent): boolean => HIS_WORDS.includes(e.name);
  recordTurnInputEvents(
    db,
    turn,
    events.filter((e) => !isHis(e)),
    at,
    at
  );
  recordTurnInputEvents(db, turn, events.filter(isHis), at, null);
};

/**
 * Marks turn `turn` begun once its `run` has begun: false when it never did, or when the mark itself failed (logged), so
 * the turn still settles when its run ends and a failed write never goes unhandled.
 */
export const hasRunBegun = (
  agentService: AgentService,
  turn: number,
  run: Pick<Run, "begun">
): Promise<boolean> =>
  run.begun
    .then(
      () => markTurnBegun(agentService.db, turn),
      () => false
    )
    .catch((error: unknown) => {
      log("agent-service.runtime", {
        ...errorOf(error),
        ok: false,
        turn,
        what: "begin",
      });
      return false;
    });

/** Watches `run` of turn `turn`, marking begun and settling when it ends. */
export function watchTurnRun(
  agentService: AgentService,
  turn: number,
  run: Run
) {
  // A new run starts with no refusal: its steps are its own (a runtime may count each run's from one).
  trackActiveTurn(agentService.db, turn, {
    isReminding: false,
    isWatched: true,
    step: run.step,
    stepRefusal: undefined,
  });
  const begun = hasRunBegun(agentService, turn, run);
  run.ended
    .then(async (end) => {
      await begun;
      return await settleAgentTurn(agentService, turn, end);
    })
    .catch((error: unknown) =>
      log("agent-service.runtime", {
        ...errorOf(error),
        ok: false,
        turn,
        what: "end",
      })
    );
}

/**
 * Adds a run's tokens and first-call context to turn `t` (called inside the winning transaction that sets `ended_at` or
 * `reminded_at`, so each actual run's usage is recorded at most once).
 */
function applyUsage(
  db: AgentService["db"],
  t: Pick<TurnRow, "id" | "session">,
  usage: Usage | undefined
) {
  if (!usage) {
    return;
  }
  recordTurnUsage(db, t.id, t.session, usage);
}

export interface SettleOptions {
  /** Why Life refused the turn before its prompt, in words he reads. */
  ownerLine?: string;
  /** Why Life refused the turn, when its caller tells him itself: kept as why its agent couldn't run (`recordFailedTurn`). */
  refusedFor?: string;
  /** Runs inside the winning terminal transaction after `turn.ended_at` and events are updated (e.g. atomic `thread_entry` write). */
  settleInTx?: (
    db: AgentService["db"],
    t: TurnRow,
    outcome: TurnOutcome
  ) => void;
}

/** Logs turn `t` ended with `outcome`: only once its transaction committed (`closeTurnInTx`), so a rollback leaves no line. */
export const logTurnEnded = (
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined
) =>
  log("agent-service.turn", {
    assignment: t.assignment_id,
    matter: t.matter_id ?? undefined,
    ok: outcome !== "failed",
    outcome,
    phase: "ended",
    tokensOut: usage?.tokensOut,
    turn: t.id,
  });

/**
 * Ends turn `t` once inside the caller's transaction (its caller logs it after the commit, `logTurnEnded`): records usage, settles only the events handed to this turn
 * (`turn_input`) that it took in, its assignment's settled events then gone from the ledger, keeps as shown the matter steps it was shown when it ended unfailed (else forgets
 * them), runs `settleInTx`, and ends what asks of his the turn left unanswered. His steered words a refusal applied in the model step it ended on stay queued: it never
 * read them. Returns true only for the single winning terminal transition.
 */
export function closeTurnInTx(
  db: AgentService["db"],
  t: TurnRow,
  outcome: TurnOutcome,
  {
    consumeMatterDeadlines,
    options,
    usage,
  }: {
    consumeMatterDeadlines?: boolean;
    options?: SettleOptions;
    usage?: Usage;
  } = {}
): boolean {
  const refusedAt = refusedStepAt(drivenTurnOf(db, t.id), clock().getTime());
  unwatchTurn(db, t.id);
  const at = now();
  if (
    !closeTurn(db, {
      assignmentId: t.assignment_id,
      at,
      consumeMatterDeadlines,
      // What one of his reminders waits for is never dropped unjudged.
      maxHanded:
        (assignmentOf(db, t.assignment_id)?.reminder_id ?? null) === null
          ? MAX_HANDED
          : Number.MAX_SAFE_INTEGER,
      outcome,
      refusedBeforeIso:
        refusedAt === null ? null : new Date(refusedAt).toISOString(),
      session: t.session,
      turnId: t.id,
      usage,
    })
  ) {
    return false;
  }
  options?.settleInTx?.(db, t, outcome);
  if (outcome !== "failed" && outcome !== "cut") {
    recordRan(db, t.agent_id);
  }
  // Cut by a restart, a look before a ring has had its one go all the same.
  const cut = outcome === "cut" ? assignmentOf(db, t.assignment_id) : null;
  if (cut) {
    endLookBefore(db, cut, t.started_at);
  }
  // His asks on a turn that ended without answering them (a restart, a fence) end with it, and he is told.
  for (const entry of endUnansweredEntriesOfTurn(
    db,
    t.id,
    outcome === "cut"
      ? CUT_BY_RESTART
      : outcome === "failed"
        ? COULD_NOT_FINISH
        : NO_ANSWER,
    at
  )) {
    oweThreadPush(db, "thread.failed", entry, clock());
  }
  return true;
}

/**
 * An assignment whose first turn failed before it began is closed, not retried, with why (`why_not_started`). His words it held
 * are taken again on another assignment (`giveBack`), once: `endsHere` runs before the close, to end them here instead.
 */
function endNotStarted(
  { db }: AgentService,
  t: TurnRow,
  why: string,
  endsHere: () => void
) {
  if (
    assignmentOf(db, t.assignment_id)?.reminder_id !== null ||
    lastTurns(db, t.assignment_id, 2).length !== 1 ||
    t.begun_at !== null ||
    t.move !== null
  ) {
    return false;
  }
  endsHere();
  closeOpenAssignment(db, t.assignment_id, {
    outcome: null,
    whyNotStarted: why,
  });
  return true;
}

/** Whether `assignment` holds words of his that an earlier one gave back unread (`giveBack`): this is their second try. */
const isGivenBefore = (db: AgentService["db"], assignment: string): boolean =>
  handedAsksOf(db, assignment).some(
    ({ record }) =>
      record.deliveredAt === undefined &&
      readLedgerAskById(record.ask)?.after.to !== assignment
  );

/** Whether a failure can pass by itself (a usage limit, a provider or T3 unreachable), so the retries are worth their wait. */
const isPassing = (end: RunEnd) =>
  end.failure !== undefined &&
  end.providerFailure !== "permission_error" &&
  end.providerFailure !== "validation_error";

/** What he (or the assignment it reports to) is told when work he asked for ends without a result. */
const KEPT_FAILING =
  "The agent on this kept running into errors and stopped without a result.";
const STILL_FAILING =
  "The agent on this keeps running into errors. No result yet.";
const NO_RESULT = "The agent on this stopped without giving a result.";
const NOT_STARTED = "The agent on this could not start.";

/** Tells him, once, where the work he handed on is owed (a card of it that is to tell him counts), else of the standing ask it was for (`tellAsk`). Whether he was. */
const reportNoResult = (
  db: AgentService["db"],
  assignment: string,
  text: string,
  tellAsk?: (why: string) => void,
  includeUnstarted = false
): boolean => {
  const told = deliverHandedWork(db, assignment, {
    includeUnstarted,
    isFailure: true,
    // Only a matter's work, or one that never began, ends here: it withdraws none.
    openCards: "stay",
    refs: [],
    text,
  });
  if (told === undefined) {
    tellAsk?.(text);
  }
  return told !== undefined || tellAsk !== undefined;
};

/** Safe user-facing failure line for a worker's provider error (never exposes raw provider prose). */
function workerFailureLineOf(end: RunEnd): string | undefined {
  if (end.failure !== "provider") {
    return undefined;
  }
  if (
    end.providerFailure === "usage_limit" &&
    (end.providerUsage !== undefined || end.providerResetAt !== undefined)
  ) {
    return presentWorkerLimitFailure(
      {
        limit: end.providerUsage?.limit,
        provider: end.providerUsage?.provider ?? "AI provider",
        resetAt: end.providerResetAt,
      },
      { timeZoneOf: zoneAt }
    );
  }
  return RUN_FAILURE[end.providerFailure ?? "provider"];
}

/**
 * After a failed turn of `s`: direct non-Matter tasks whose failing turns began tell him (`tellStillFailing`) and fall
 * back to `defaultWaitOf`; Matters never silently invent a renewal timer. A run of failures where no turn began (its
 * runtime never started it) is not the agent's: the assignment stays open on its own wait and watch, untouched (a
 * default wait would overwrite its wait or silence it in requests-only mode), tried again once its next wake comes due
 * (`nextWakeOf`'s floor after spent retries). Work his standing ask (`tellAsk`) started ends there instead, and he is
 * told: nobody else would. Once its retries are spent, whether he was told where he asked (`isToldThere`).
 */
function afterFailure(
  { db }: AgentService,
  a: AgentRow,
  s: AssignmentRow,
  tellAsk?: (why: string) => void,
  providerLine?: string
): { isToldThere: boolean } | undefined {
  const turns = lastTurns(db, s.id);
  const failures = failuresOf(turns);
  if (s.reminder_id !== null) {
    // It keeps its wait and what it was handed, and is tried again (`nextWakeOf`).
    if (failures >= MAX_HANDED) {
      tellUnchecked(db, s, "ai");
    }
    return undefined;
  }
  if (isWaiting(a, s) && failures >= MAX_HANDED) {
    if (
      tellAsk === undefined &&
      turns.slice(0, failures).every((t) => t.begun_at === null)
    ) {
      return {
        isToldThere: tellStillFailing(db, s.id, {
          stopped: providerLine ?? NOT_STARTED,
          text: providerLine ?? NOT_STARTED,
        }),
      };
    }
    if (s.matter_id !== null) {
      const isToldThere = reportNoResult(
        db,
        s.id,
        providerLine ?? KEPT_FAILING,
        tellAsk
      );
      closeOpenAssignment(db, s.id, {
        outcome: FAILED_WITHOUT_RESULT,
      });
      log("agent-service.turn", {
        agent: a.id,
        assignment: s.id,
        matter: s.matter_id,
        what: "matter.released_after_failure",
      });
      return { isToldThere };
    }
    const isToldThere = tellStillFailing(db, s.id, {
      stopped: providerLine ?? KEPT_FAILING,
      text: providerLine ?? STILL_FAILING,
    });
    writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
    return { isToldThere };
  }
  return undefined;
}

/**
 * Decides and records a reminder continuation before sending it, applying run 1's usage atomically with `reminded_at`.
 * Returns `"reminded"` when the turn continues (watching the reminder run or parked on `SessionLive`), `"closed"` when
 * another finalizer won first, or `{ fallback: true, usageRecorded }` when no reminder ran and `default_wait` should close.
 */
async function tryRemind(
  agentService: AgentService,
  t: TurnRow,
  a: AgentRow,
  usage: Usage | undefined
) {
  const { db } = agentService;
  const isolatedMode = readSettings().agentAccess === "isolated";
  const decision = db.transaction(() => {
    const cur = turnOf(db, t.id);
    const curAgent = agentOf(db, a.id);
    if (
      cur === null ||
      cur.ended_at !== null ||
      activeTurnOf(db, t.id)?.isReminding === true
    ) {
      return { kind: "closed" as const };
    }
    const targetSession = cur.session ?? curAgent?.session ?? null;
    if (
      isolatedMode ||
      isIsolatedThread(targetSession) ||
      activeTurnCredentialOf(db, t.id)?.isolated === true
    ) {
      return { kind: "skip_nudge" as const };
    }
    const runtime =
      curAgent === null
        ? undefined
        : runtimeFor(agentService, curAgent.runtime);
    if (
      cur.reminded_at !== null ||
      curAgent?.status !== "active" ||
      targetSession === null ||
      runtime === undefined
    ) {
      return { kind: "no_remind" as const };
    }
    // A parked reminder outlives its process. Only recover the original, still-open assignment.
    const isRestarted = activeTurnOf(db, t.id) === undefined;
    if (isRestarted) {
      const assignment = assignmentOf(db, cur.assignment_id);
      if (
        cur.outcome !== "default_wait" ||
        cur.session === null ||
        assignment?.closed_at !== null ||
        assignment.agent_id !== curAgent.id ||
        assignment.matter_id !== cur.matter_id
      ) {
        return { kind: "no_remind" as const };
      }
    }
    if (!setTurnReminded(db, t.id, now())) {
      return { kind: "closed" as const };
    }
    applyUsage(db, cur, usage);
    trackActiveTurn(db, t.id, { isReminding: true });
    return {
      agent: curAgent,
      isRestarted,
      kind: "send" as const,
      runtime,
      session: targetSession,
    };
  })();
  if (decision.kind === "closed" || decision.kind === "skip_nudge") {
    return decision.kind;
  }
  if (decision.kind === "no_remind") {
    return { fallback: true, usageRecorded: false };
  }
  try {
    if (decision.isRestarted) {
      // The reminder goes into the session its turn ran in, so it keeps that session's power: a read-only one's stays
      // `reads` whatever its work is now, and a full one whose work is now `reads` gets none.
      const isReads = isReadsSession(db, t.agent_id, decision.session);
      const power = isReads
        ? "reads"
        : await readAssignmentPower(db, assignmentOf(db, t.assignment_id));
      if (power === "reads" && !isReads) {
        trackActiveTurn(db, t.id, { isReminding: false });
        return { fallback: true, usageRecorded: true };
      }
      issueTurnCredential(db, {
        agentId: t.agent_id,
        assignmentId: t.assignment_id,
        power,
        subjectId: t.matter_id,
        turnId: t.id,
      });
    }
    const sessionAgent = sessionAgentFor(db, decision.agent, {
      assignmentId: t.assignment_id,
      at: t.started_at,
      cause: t.cause,
      session: decision.session,
      turnId: t.id,
    });
    const isReads =
      isReadsSession(db, t.agent_id, decision.session) ||
      activeTurnCredentialOf(db, t.id)?.power === "reads";
    const nudgeText = nudgeTextOf(decision.agent.role, {
      hasMatter: t.matter_id !== null,
      hasUnreadQuestion: hasUnreadMainQuestion(db, { id: t.assignment_id }),
      isReads,
    });
    const run = await decision.runtime.send(
      sessionAgent,
      decision.session,
      nudgeText
    );
    // Another finalizer (e.g. move fencing) may have closed the turn while `runtime.send` was awaiting.
    const after = turnOf(db, t.id);
    if (!after || (after.ended_at ?? "") !== "") {
      unwatchTurn(db, t.id);
      await stopOpenRun(agentService, decision.agent.id, {
        ...t,
        session: decision.session,
      });
      return "closed";
    }
    watchTurnRun(agentService, t.id, run);
    return "reminded";
  } catch (error) {
    if (error instanceof SessionLive) {
      db.transaction(() => {
        if (clearTurnReminded(db, t.id)) {
          // `turn_input` keeps what it was handed across parks and restarts; mark unwatched so `endLostTurns` resumes it.
          trackActiveTurn(db, t.id, { isReminding: false, isWatched: false });
        } else {
          unwatchTurn(db, t.id);
        }
      })();
      return "reminded";
    }
    trackActiveTurn(db, t.id, { isReminding: false });
    log("agent-service.runtime", {
      agent: decision.agent.id,
      ...errorOf(error),
      ok: false,
      what: "remind",
    });
    return { fallback: true, usageRecorded: true };
  }
}

/**
 * Settles agent service turn `turn` when its run ends (`failed` when `!end.ok`); a no-op once closed so racing or late
 * finalizers never touch the turn or double-count usage. A turn ends by `set_assignment_wake_conditions` or `finish_assignment`; with neither, the agent service
 * reminds it once (a continuation of the same turn), then sets the default wait; a mode whose rule names its end
 * (`turnRuleOf`: his ask's `replied`) settles as that on `end.ok`. Post-terminal side effects (`commitAgentFiles`) run after the durable transaction commits.
 */
export async function settleAgentTurn(
  agentService: AgentService,
  turn: number,
  end: RunEnd,
  options?: SettleOptions
) {
  const { db } = agentService;
  // Read first: it awaits, and what follows must see the turn and its assignment as they are when it settles.
  const tellAsk = end.ok
    ? undefined
    : await readFailedStandingAsk(
        db,
        turn,
        options?.ownerLine === undefined &&
          (end.failure !== undefined || turnOf(db, turn)?.begun_at === null)
      ).catch((error: unknown) => {
        // The turn settles whatever could not be read.
        log("agent-service.turn", { ...errorOf(error), ok: false, turn });
        return undefined;
      });
  const t = turnOf(db, turn);
  const a =
    t !== null && (t.ended_at ?? "") === "" ? agentOf(db, t.agent_id) : null;
  const s = a !== null && t !== null ? assignmentOf(db, t.assignment_id) : null;
  if (t === null || a === null || s === null) {
    unwatchTurn(db, turn);
    return false;
  }
  const { usage } = end;
  const { endsAs } = turnRuleOf(t.cause);
  let closed = false;
  let isNotStarted = false;
  let ended: [TurnOutcome, Usage | undefined] = ["failed", usage];
  // A reminder's turn that settled it, or whose reminder he changed or ended meanwhile, is over however its run ended: never tried again, or it would tell twice.
  const r =
    s.reminder_id === null
      ? undefined
      : reminderById(agentService.db, s.reminder_id);
  const isReminderOver =
    s.reminder_id !== null &&
    (t.outcome === "waited" ||
      t.outcome === "finished" ||
      s.closed_at !== null ||
      // Nothing of it to judge now (changed to a good moment mid-look): no nudge, no retry.
      r === undefined ||
      lookingAt(r, clock()) === undefined ||
      // One look a ring, however it ends: it rings all the same.
      isLookedBefore(r.schedule));
  const settledOutcome: TurnOutcome | undefined = isReminderOver
    ? t.outcome === "waited"
      ? "waited"
      : "finished"
    : end.ok
      ? (endsAs ??
        (t.outcome === "waited" ||
        t.outcome === "finished" ||
        t.outcome === "replied"
          ? t.outcome
          : undefined))
      : undefined;
  if (settledOutcome !== undefined) {
    const outcome = settledOutcome;
    ended = [outcome, usage];
    closed = db.transaction(() => {
      // Only a look before a ring has anything to end.
      endLookBefore(db, s, t.started_at);
      return closeTurnInTx(db, t, outcome, { options, usage });
    })();
  } else if (!end.ok) {
    const providerLine = options?.ownerLine ?? workerFailureLineOf(end);
    closed = db.transaction(() => {
      const ok = closeTurnInTx(db, t, "failed", { options, usage });
      if (a.role === "plugin_chat") return ok;
      isNotStarted =
        ok &&
        !(tellAsk && isPassing(end)) &&
        endNotStarted(
          agentService,
          t,
          providerLine ?? end.why ?? "its first turn ended before it began",
          () => {
            // The receipt said word would come: a second try that can't start either is the end of it, never a third.
            if (isWaiting(a, s) && isGivenBefore(db, s.id)) {
              reportNoResult(
                db,
                s.id,
                providerLine ?? NOT_STARTED,
                undefined,
                true
              );
            }
          }
        );
      // Not when it had closed already or he stopped its agent: that end is not a failure to tell.
      const tell = isWaiting(a, s) ? tellAsk : undefined;
      if (isNotStarted && (providerLine !== undefined || tell)) {
        reportNoResult(db, s.id, providerLine ?? NOT_STARTED, tell);
      }
      const spent =
        ok && !isNotStarted
          ? afterFailure(agentService, a, s, tell, providerLine)
          : undefined;
      if (ok) {
        const { refusedFor } = options ?? {};
        recordFailedTurn(db, a, s, {
          end,
          hasBegun: t.begun_at !== null,
          spent,
          ...(refusedFor !== undefined && { reason: refusedFor }),
        });
      }
      return ok;
    })();
  } else {
    const reminded = await tryRemind(agentService, t, a, usage);
    if (reminded === "reminded" || reminded === "closed") {
      return false;
    }
    const isSkipped = reminded === "skip_nudge";
    ended = [
      isSkipped || s.reminder_id === null ? "default_wait" : "failed",
      isSkipped || !reminded.usageRecorded ? usage : undefined,
    ];
    closed = db.transaction(() => {
      const ok = closeTurnInTx(db, t, ended[0], {
        consumeMatterDeadlines: isSkipped,
        options,
        usage: ended[1],
      });
      if (!ok) return false;
      if (isSkipped) {
        settleSkippedNudgeWait(db, s.id, s.wait_until, clock().getTime());
      } else if (s.reminder_id !== null) {
        afterFailure(agentService, a, s);
      } else if (isWaiting(a, s) && !isHoldingNews(db, s)) {
        if (s.matter_id === null) {
          writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
        } else {
          reportNoResult(db, s.id, NO_RESULT);
          closeOpenAssignment(db, s.id, {
            outcome: ENDED_WITHOUT_RESULT,
          });
          log("agent-service.turn", {
            agent: a.id,
            assignment: s.id,
            matter: s.matter_id,
            what: "matter.released_without_wait",
          });
        }
      }
      return true;
    })();
  }
  if (closed) {
    logTurnEnded(t, ...ended);
    commitAgentFiles(a, s);
  }
  return closed;
}

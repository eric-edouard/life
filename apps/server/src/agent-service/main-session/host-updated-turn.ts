import type { Database } from "bun:sqlite";

import {
  HOST_UPDATED_CAUSE,
  openAssignmentsOf,
  openTurn,
  readHostUpdateWork,
  runtimeOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, SECOND } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { isScopedPrePromptRefusal } from "../../core/pre-prompt-refusal";
import {
  callOwnerSituation,
  callRunningMatters,
} from "../../host/matters/running-matters-call";
import type { PrePromptRefusal } from "../../wire/main-session-wire";
import { presentPrePromptRefusal } from "../../wire/main-session-wire";
import { closeTurnToolAccess } from "../agent-turns/active-turns";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { standingAgentOf } from "../assignments/role-agents";
import { sessionAgentFor } from "../assignments/session-agent";
import type { RunEnd } from "../contracts/contract";
import { runtimeFor } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { closeOpenAssignment, writing } from "../store/agent-service-writes";
import {
  addAssignment,
  insertAgent,
  setAgentRuntime,
} from "../store/agent-session-writes";
import { oweThreadPush } from "../store/thread-push-queue";
import { insertHostUpdatedEntry } from "../store/thread-writes";
import type { PendingHostUpdatedEvent } from "./host-updated-state";
import {
  buildHostUpdatedPrompt,
  HOST_UPDATED_PENDING_CURSOR,
  isHostUpdatedHandled,
  markHostUpdatedHandled,
  parseVerifiedSuppression,
  plainHostUpdatedFallback,
  readHostUpdateRules,
  readPendingHostUpdatedEvent,
  recordVerifiedHostUpdate,
  savePendingHostUpdatedEvent,
} from "./host-updated-state";
import { answerNow } from "./main-session";
import { digestOf } from "./main-session-digest";
import { checkedTextOf } from "./main-session-lines";
import { situationDigestOf } from "./main-session-situation";
import { startThreadPushRetries } from "./thread-pushes";

export {
  buildHostUpdatedPrompt,
  hostUpdatedKeyOf,
  isHostUpdatedHandled,
  plainHostUpdatedFallback,
  readHostUpdateRules,
  readPendingHostUpdatedEvent,
  recordVerifiedHostUpdate,
} from "./host-updated-state";

// Unhobbled post-update completion turn (`host_updated`): once the host proves healthy on the new version, records one
// durable one-shot event keyed by `host_updated:<from>><to>` and runs a single dedicated hidden reserved read-only
// agent turn (`role: "host_update"`, `power: "reads"`, `life-reads-` thread) with full untruncated release notes
// strictly as data and `"main"` standing instructions, producing one main-thread entry and one notification.

const MAX_ATTEMPTS = 2;
const RETRY_BACKOFF_MS = 30 * SECOND;
const DEFAULT_TURN_TIMEOUT_MS = 90 * SECOND;
const CONTEXT_WAIT_MS = 500;

const PERMANENT_REFUSALS = new Set([
  "signed_out",
  "memory_only",
  "model_unavailable",
  "account_unavailable",
  "account_mismatch",
  "isolated_unavailable",
]);

/** Ensures the dedicated hidden reserved `host_update` agent exists and follows the default runtime when idle. */
function ensureHostUpdateAgent(db: Database) {
  const runtime = runtimeOf({ role: "host_update" });
  const standing = standingAgentOf(db, "host_update");
  if (standing) {
    if (
      runtime !== undefined &&
      standing.runtime !== runtime &&
      openTurn(db, standing.id) === null
    ) {
      writing(db, () => setAgentRuntime(db, standing.id, runtime));
      return standingAgentOf(db, "host_update");
    }
    return standing;
  }
  if (runtime === undefined) {
    return undefined;
  }
  writing(db, () =>
    insertAgent(db, {
      brief: readHostUpdateRules(),
      role: "host_update",
      runtime,
    })
  );
  return standingAgentOf(db, "host_update");
}

/** Reads optional owner situation + running matters context with a bounded wait; never throws or holds the turn. */
async function readBoundedUpdateContext(
  agentService: Pick<AgentService, "ownerSituation" | "runningMatters">
): Promise<string> {
  const late = Bun.sleep(CONTEXT_WAIT_MS).then(() => undefined);
  const logContextMiss = (what: string) => (error: unknown) => {
    log("agent-service.turn", {
      ...errorOf(error),
      ok: false,
      what,
    });
    return undefined;
  };
  const readSit = (agentService.ownerSituation ?? callOwnerSituation)().catch(
    logContextMiss("situation_digest")
  );
  const readRunning = (
    agentService.runningMatters ?? callRunningMatters
  )().catch(logContextMiss("matters_digest"));
  const [situation, rows] = await Promise.all([
    Promise.race([readSit, late]),
    Promise.race([readRunning, late]),
  ]);
  const parts: string[] = [];
  if (situation) {
    const page = situationDigestOf(situation);
    if (page.text.trim().length > 0) {
      parts.push(page.text.trim());
    }
  }
  if (rows) {
    const matters = digestOf(rows.matters);
    if (matters.text.trim().length > 0) {
      parts.push(matters.text.trim());
    }
  }
  return parts.join("\n\n");
}

function postFallbackInTx(
  db: Database,
  pending: PendingHostUpdatedEvent,
  refusal?: PrePromptRefusal
): number | null {
  const now = clock();
  const base = plainHostUpdatedFallback(pending.payload.to);
  const answer =
    refusal !== undefined && isScopedPrePromptRefusal(refusal.reason)
      ? `${base}\n\n${presentPrePromptRefusal(refusal).text}`
      : base;
  const entryId = insertHostUpdatedEntry(db, {
    answer,
    at: now.toISOString(),
    key: pending.key,
  });
  if (entryId !== null) {
    // Owner explicitly started the update: omit `unsolicited` so notification is delivered promptly.
    oweThreadPush(db, "thread.answered", entryId, now);
  }
  markHostUpdatedHandled(db, pending.key);
  return entryId;
}

const inFlight = new WeakSet<Database>();

export interface RunHostUpdatedTurnOptions {
  /** Override whether agents are enabled (defaults to `isOn("agentService")`). */
  isAgentsOn?: () => boolean;
  /** Override max attempts before deterministic plain fallback (defaults to 2). */
  maxAttempts?: number;
  /** Override retry backoff in ms (defaults to 30s). */
  retryBackoffMs?: number;
  /** Override bounded turn timeout in ms (defaults to 90s). */
  timeoutMs?: number;
}

export type HostUpdatedTurnOutcome =
  | { kind: "agents_off" }
  | { kind: "already_handled" }
  | { kind: "busy" }
  | { entryId: number | null; kind: "fallback" }
  | { kind: "idle" }
  | { entryId: number | null; kind: "replied" }
  | { kind: "retry_scheduled" }
  | { instructionId: string; kind: "suppressed" };

function closeStaleHostUpdateAssignments(db: Database, agentId: string): void {
  if (openTurn(db, agentId) !== null) {
    return;
  }
  const rows = openAssignmentsOf(db, agentId);
  if (rows.length === 0) {
    return;
  }
  writing(db, () => {
    for (const row of rows) {
      closeOpenAssignment(db, row.id, { outcome: "stale_cleanup" });
    }
  });
}

/**
 * Runs a due pending `host_updated` event on the dedicated hidden reserved `"host_update"` agent (`power: "reads"`,
 * `life-reads-` thread). Never holds or fails the caller; guarantees bounded waits and deterministic fallbacks.
 */
export async function runPendingHostUpdatedTurn(
  agentService: AgentService,
  options: RunHostUpdatedTurnOptions = {}
): Promise<HostUpdatedTurnOutcome> {
  const { db } = agentService;
  if (inFlight.has(db)) {
    return { kind: "busy" };
  }
  const pending = readPendingHostUpdatedEvent(db);
  if (!pending) {
    return { kind: "idle" };
  }
  const nowMs = clock().getTime();
  if (Date.parse(pending.nextAt) > nowMs) {
    return { kind: "idle" };
  }
  if (isHostUpdatedHandled(db, pending.key)) {
    writing(db, () => savePendingHostUpdatedEvent(db, undefined));
    return { kind: "already_handled" };
  }
  const agentsOn = options.isAgentsOn ?? (() => isOn("agentService"));
  if (!agentsOn()) {
    writing(db, () => markHostUpdatedHandled(db, pending.key));
    return { kind: "agents_off" };
  }

  inFlight.add(db);
  let assignmentId: string | undefined;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const retryBackoffMs = options.retryBackoffMs ?? RETRY_BACKOFF_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  let outcome: HostUpdatedTurnOutcome = { kind: "retry_scheduled" };
  const logCancelMiss = (error: unknown) => {
    log("agent-service.turn", {
      ...errorOf(error),
      key: pending.key,
      ok: false,
      what: "cancel",
    });
  };
  const pushed: { entryId: number | null } = { entryId: null };
  try {
    const agent = ensureHostUpdateAgent(db);
    const runtime = agent ? runtimeFor(agentService, agent.runtime) : undefined;
    if (!agent || !runtime) {
      pushed.entryId = writing(db, () => postFallbackInTx(db, pending));
      if (pushed.entryId !== null) {
        startThreadPushRetries(db, pushed.entryId);
      }
      return { entryId: pushed.entryId, kind: "fallback" };
    }

    // Read context before opening an assignment, and close any orphaned assignment left by an earlier crash.
    const contextText = await readBoundedUpdateContext(agentService);
    const prompt = buildHostUpdatedPrompt(pending.payload, contextText);
    closeStaleHostUpdateAssignments(db, agent.id);

    // Open assignment with `openedBy: "agent_service"` (NEVER `"owner"`), keeping power pinned to `"reads"`.
    const newAssignmentId = newId("asg");
    assignmentId = newAssignmentId;
    writing(db, () =>
      addAssignment(db, {
        agentId: agent.id,
        id: newAssignmentId,
        matter: null,
        openedAt: clock().toISOString(),
        openedBy: "agent_service",
        waitReason: HOST_UPDATED_CAUSE,
      })
    );

    const chunks: string[] = [];
    const seenWorkingIds = new Set<string>();

    const result = await runAgentTurn(agentService, {
      agent,
      assignmentId: newAssignmentId,
      cause: HOST_UPDATED_CAUSE,
      context: {
        awaitEnd: async (run, { ref, signal, turn }) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), timeoutMs);
          });
          const aborted = new Promise<"aborted">((resolve) => {
            if (signal.aborted) {
              resolve("aborted");
            } else {
              signal.addEventListener("abort", () => resolve("aborted"), {
                once: true,
              });
            }
          });
          try {
            const raced = await Promise.race([
              run.ended.then((end) => ({ end, kind: "ended" as const })),
              timedOut,
              aborted,
            ]);
            if (raced === "timeout" || raced === "aborted") {
              closeTurnToolAccess(db, turn);
              if (ref !== undefined && ref.length > 0) {
                await runtime.cancel(ref).catch(logCancelMiss);
              }
              return {
                end: { ok: false, why: raced },
                isEndedSettled: false,
              };
            }
            return { end: raced.end, isEndedSettled: true };
          } finally {
            if (timer !== undefined) {
              clearTimeout(timer);
            }
          }
        },
        mode: "ask",
        onDispatched: () => undefined,
        prepareSettleInTx: async (end: RunEnd, isOwnFailure?: boolean) => {
          const rawText = chunks.join("").trim();
          const hasReply =
            end.ok && isOwnFailure !== true && rawText.length > 0;
          if (hasReply) {
            const suppression = parseVerifiedSuppression(rawText, clock());
            if (suppression !== undefined) {
              return (txDb) => {
                closeOpenAssignment(txDb, newAssignmentId, {
                  outcome: suppression.isVerified
                    ? "suppressed"
                    : "fallback_invalid_suppression",
                });
                if (suppression.isVerified) {
                  markHostUpdatedHandled(txDb, pending.key);
                  outcome = {
                    instructionId: suppression.instructionId,
                    kind: "suppressed",
                  };
                } else {
                  pushed.entryId = postFallbackInTx(txDb, pending);
                  outcome = { entryId: pushed.entryId, kind: "fallback" };
                }
              };
            }
            const checked = await checkedTextOf(db, rawText).catch(
              (error: unknown) => {
                log("agent-service.turn", {
                  ...errorOf(error),
                  key: pending.key,
                  ok: false,
                  what: "checked_text",
                });
                return {
                  refs: [] as string[],
                  text: rawText,
                };
              }
            );
            const answer =
              checked.text.length > 0
                ? checked.text
                : plainHostUpdatedFallback(pending.payload.to);
            return (txDb) => {
              const now = clock();
              const entryId = insertHostUpdatedEntry(txDb, {
                answer,
                at: now.toISOString(),
                key: pending.key,
                refs: checked.refs,
              });
              if (entryId !== null) {
                // Omit `unsolicited`: owner explicitly initiated the update.
                oweThreadPush(txDb, "thread.answered", entryId, now);
              }
              pushed.entryId = entryId;
              markHostUpdatedHandled(txDb, pending.key);
              closeOpenAssignment(txDb, newAssignmentId, {
                outcome: "replied",
              });
              outcome = { entryId, kind: "replied" };
            };
          }

          return (txDb) => {
            closeOpenAssignment(txDb, newAssignmentId, {
              outcome: end.why ?? "failed",
            });
            const nextAttempts = pending.attempts + 1;
            if (nextAttempts >= maxAttempts) {
              pushed.entryId = postFallbackInTx(txDb, pending);
              outcome = { entryId: pushed.entryId, kind: "fallback" };
            } else {
              savePendingHostUpdatedEvent(txDb, {
                ...pending,
                attempts: nextAttempts,
                nextAt: new Date(
                  clock().getTime() + retryBackoffMs
                ).toISOString(),
              });
              outcome = { kind: "retry_scheduled" };
            }
          };
        },
      },
      dispatch: async ({ signal, turn }) => {
        const sessionAgent = sessionAgentFor(db, agent, {
          assignmentId: newAssignmentId,
          at: clock().toISOString(),
          cause: HOST_UPDATED_CAUSE,
          session: null,
          turnId: turn,
        });
        const run = await answerNow(
          db,
          runtime,
          sessionAgent,
          null,
          prompt,
          (u) => {
            if (u.kind === "words") {
              chunks.push(u.text);
              return;
            }
            if (
              u.kind === "working" &&
              (u.state === "in_progress" || u.state === "pending") &&
              !seenWorkingIds.has(u.id)
            ) {
              // A new tool call bounds the final answer so pre-tool narration never leaks into the reply or breaks suppression.
              seenWorkingIds.add(u.id);
              chunks.length = 0;
            }
          },
          signal,
          true
        );
        return {
          cancel: () => runtime.cancel(run.ref).catch(logCancelMiss),
          isFresh: true,
          run,
          session: { link: run.link, ref: run.ref },
        };
      },
    });

    if (result.kind === "refused") {
      const permanent =
        result.refusal !== undefined &&
        PERMANENT_REFUSALS.has(result.refusal.reason);
      writing(db, () => {
        closeOpenAssignment(db, newAssignmentId, { outcome: result.why });
        const nextAttempts = pending.attempts + 1;
        if (permanent || nextAttempts >= maxAttempts) {
          pushed.entryId = postFallbackInTx(db, pending, result.refusal);
          outcome = { entryId: pushed.entryId, kind: "fallback" };
        } else {
          savePendingHostUpdatedEvent(db, {
            ...pending,
            attempts: nextAttempts,
            nextAt: new Date(clock().getTime() + retryBackoffMs).toISOString(),
          });
          outcome = { kind: "retry_scheduled" };
        }
      });
    } else if (result.kind === "busy") {
      writing(db, () =>
        closeOpenAssignment(db, newAssignmentId, { outcome: "busy" })
      );
      outcome = { kind: "busy" };
    }

    if (pushed.entryId !== null) {
      startThreadPushRetries(db, pushed.entryId);
    }
    return outcome;
  } catch (error) {
    log("agent-service.turn", {
      ...errorOf(error),
      key: pending.key,
      ok: false,
    });
    let catchOutcome: HostUpdatedTurnOutcome = outcome;
    const catchPushed: { entryId: number | null } = { entryId: null };
    try {
      writing(db, () => {
        if (assignmentId !== undefined) {
          closeOpenAssignment(db, assignmentId, { outcome: "error" });
        }
        if (isHostUpdatedHandled(db, pending.key)) {
          return;
        }
        const nextAttempts = pending.attempts + 1;
        if (nextAttempts >= maxAttempts) {
          catchPushed.entryId = postFallbackInTx(db, pending);
          catchOutcome = { entryId: catchPushed.entryId, kind: "fallback" };
        } else {
          savePendingHostUpdatedEvent(db, {
            ...pending,
            attempts: nextAttempts,
            nextAt: new Date(clock().getTime() + retryBackoffMs).toISOString(),
          });
          catchOutcome = { kind: "retry_scheduled" };
        }
      });
      if (catchPushed.entryId !== null) {
        startThreadPushRetries(db, catchPushed.entryId);
      }
    } catch (fallbackError) {
      log("agent-service.turn", {
        ...errorOf(fallbackError),
        key: pending.key,
        ok: false,
        what: "error_recovery",
      });
    }
    return catchOutcome;
  } finally {
    inFlight.delete(db);
  }
}

/**
 * Tick hook: records any verified host update and kicks off the read-only completion turn in the background.
 * Never blocks or fails the tick.
 */
export function checkAndTriggerHostUpdated(agentService: AgentService): void {
  try {
    const { db } = agentService;
    // A crash can leave an orphan even without a pending event. Probe both
    // indexes together and load the full payload only when there is work.
    const work = readHostUpdateWork(db, HOST_UPDATED_PENDING_CURSOR);
    if (
      work !== null &&
      work.agentId !== null &&
      work.agentId !== "" &&
      !inFlight.has(db)
    ) {
      closeStaleHostUpdateAssignments(db, work.agentId);
    }
    const recorded = recordVerifiedHostUpdate(db);
    if (recorded !== undefined || (work !== null && work.pending > 0)) {
      void runPendingHostUpdatedTurn(agentService).catch((error: unknown) => {
        log("agent-service.turn", {
          ...errorOf(error),
          ok: false,
          what: "trigger",
        });
      });
    }
  } catch (error) {
    log("agent-service.turn", {
      ...errorOf(error),
      ok: false,
      what: "check",
    });
  }
}

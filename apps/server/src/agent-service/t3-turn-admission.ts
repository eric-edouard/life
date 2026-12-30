import { z } from "zod";

import type {
  AgentRow,
  AssignmentRow,
} from "../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  openAssignmentsOf,
  openTurn,
  turnOf,
} from "../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../agent-service-reads/assignment-power";
import { clock } from "../core/clock";
import { sameSecret } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { ModelSelection } from "../core/model-selection";
import { readSettings } from "../core/settings";
import { text } from "../host/connector/connector-http";
import {
  readScopeOfMatter,
  scopeRefusalOf,
  UNREADABLE_SCOPE,
} from "../memory/matters/matter-scope";
import { unwatchTurn } from "./agent-turns/active-turns";
import {
  claimAgentTurn,
  rollbackUnstartedTurn,
} from "./agent-turns/run-agent-turn";
import { hasRunBegun, settleAgentTurn } from "./agent-turns/settle-agent-turn";
import { sessionAgentFor } from "./assignments/session-agent";
import { PrePromptCancelled, SessionLive } from "./contracts/contract";
import { setTurnCredentialPower } from "./runtimes/session-tool-credentials";
import { T3_RUNTIMES } from "./runtimes/t3/t3-runtime";
import { T3Run, t3RowsOf } from "./runtimes/t3/t3-wire";
import {
  MAIN_THREAD,
  NO_TOOLS_THREAD,
  READS_THREAD,
} from "./runtimes/tool-guard";
import type { AgentService } from "./store/agent-service-writes";
import { holdTurnSession } from "./store/agent-session-writes";

// Native T3 owner-turn admission (`POST /t3/claim-and-arm`, `POST /t3/release-claim`) on `AGENT_TOOL_PORT`.
// Authenticated strictly by the per-launch shared bearer secret registered with embedded T3 via
// `host.registerTurnAdmission` (patch 0022). Never trusts browser origins or non-loopback Host headers.

/** Bounded window for T3 to materialize a run row after `claim-and-arm` returns 200. */
export const NATIVE_ADOPTION_TIMEOUT_MS = 15_000;
const COMMAND_DEDUP_TTL_MS = 5 * 60_000;
const MAX_DEDUP_ENTRIES = 1024;
const ISOLATED_PREFIX = "life-isolated-";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const DispatchModeSchema = z
  .object({
    targetRunId: z.string().min(1).optional(),
    type: z.string().min(1),
  })
  .loose();

const ModelSelectionSchema = z.object({
  instanceId: z.string().min(1),
  model: z.string().min(1),
  options: z
    .array(
      z.object({
        id: z.string().min(1),
        value: z.union([z.string(), z.boolean(), z.number()]),
      })
    )
    .default([]),
});

const ClaimAndArmBody = z.object({
  commandId: z.string().min(1),
  deliveryIntent: z.enum(["auto", "steer", "restart"]).optional(),
  dispatchMode: DispatchModeSchema,
  messageId: z.string().min(1),
  modelSelection: ModelSelectionSchema.optional(),
  targetRunId: z.string().min(1).optional(),
  threadId: z.string().min(1),
});

const ReleaseClaimBody = z.object({
  commandId: z.string().min(1),
  reason: z.string().default("dispatch rejected"),
  threadId: z.string().min(1),
});

const isRefusedNativeThread = (threadId: string) =>
  threadId.startsWith(READS_THREAD) ||
  threadId.startsWith(NO_TOOLS_THREAD) ||
  threadId.startsWith(MAIN_THREAD) ||
  threadId.startsWith(ISOLATED_PREFIX);

const isLoopbackHost = (hostHeader: string | null): boolean => {
  if (hostHeader === null || hostHeader === "") return false;
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    return end > 0 && LOOPBACK_HOSTS.has(hostHeader.slice(0, end + 1));
  }
  const colon = hostHeader.lastIndexOf(":");
  const hostname = colon !== -1 ? hostHeader.slice(0, colon) : hostHeader;
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
};

const jsonError = (error: string, status: number) =>
  Response.json({ error, ok: false }, { status });

const isFollowUpMode = (
  type: string,
  deliveryIntent: "auto" | "steer" | "restart" | undefined
) =>
  type === "steer_active" ||
  type === "queue_after_active" ||
  type === "queue_follow_up" ||
  type === "follow_up" ||
  type === "queue" ||
  (type === "start_immediately" && deliveryIntent !== undefined);

const requestFingerprintOf = (parsed: z.infer<typeof ClaimAndArmBody>) =>
  JSON.stringify({
    deliveryIntent: parsed.deliveryIntent ?? null,
    dispatchMode: parsed.dispatchMode,
    messageId: parsed.messageId,
    modelSelection: parsed.modelSelection ?? null,
    targetRunId: parsed.targetRunId ?? parsed.dispatchMode.targetRunId ?? null,
    threadId: parsed.threadId,
  });

interface DedupEntry {
  at: number;
  fingerprint: string;
  promise: Promise<Response>;
}

type TrackedClaim =
  | {
      active: NonNullable<ReturnType<typeof T3_RUNTIMES.activeTurn>>;
      kind: "steered";
      messageId: string;
      threadId: string;
    }
  | {
      handle: Awaited<ReturnType<typeof T3_RUNTIMES.attachNativeTurn>>;
      kind: "idle";
      messageId: string;
      released: boolean;
      threadId: string;
      timer: Timer | undefined;
      turn: number;
    };

export interface TurnAdmissionDeps {
  adoptionTimeoutMs?: number;
  runtimes?: Pick<
    typeof T3_RUNTIMES,
    "activeTurn" | "admissionSecret" | "attachNativeTurn" | "projectionOf"
  >;
}

interface TargetResolution {
  agent: AgentRow;
  assignment: AssignmentRow;
}

function resolveWorkerByThread(
  db: AgentService["db"],
  threadId: string
): TargetResolution | undefined {
  const byTurn = db
    .query<{ agent_id: string; assignment_id: string }, [string]>(
      `select t.agent_id, t.assignment_id
       from turn t
       join agent a on a.id = t.agent_id
       where t.session = ? and a.status = 'active'
       order by t.id desc limit 1`
    )
    .get(threadId);
  const direct = db
    .query<AgentRow, [string]>(
      "select * from agent where session = ? and status = 'active' limit 1"
    )
    .get(threadId);
  const agent =
    (byTurn
      ? db
          .query<AgentRow, [string]>(
            "select * from agent where id = ? and status = 'active' limit 1"
          )
          .get(byTurn.agent_id)
      : null) ?? direct;
  if (!agent || agent.role !== null) {
    return undefined;
  }
  const fromTurn =
    byTurn && byTurn.agent_id === agent.id
      ? assignmentOf(db, byTurn.assignment_id)
      : null;
  const assignment =
    fromTurn && fromTurn.closed_at === null
      ? fromTurn
      : openAssignmentsOf(db, agent.id).at(0);
  if (!assignment || assignment.closed_at !== null) {
    return undefined;
  }
  return { agent, assignment };
}

function admissionRefusal(
  req: Request,
  secret: string | undefined
): Response | undefined {
  if (req.headers.get("origin") !== null) {
    return text("Forbidden", 403);
  }
  const host = req.headers.get("host") ?? new URL(req.url).host;
  if (!isLoopbackHost(host)) {
    return text("Forbidden", 403);
  }
  const auth = req.headers.get("authorization");
  if (
    secret === undefined ||
    secret === "" ||
    auth === null ||
    !auth.startsWith("Bearer ")
  ) {
    return text("Unauthorized", 401);
  }
  const token = auth.slice("Bearer ".length).trim();
  if (!token || !sameSecret(token, secret)) {
    return text("Unauthorized", 401);
  }
  return undefined;
}

/** Creates the stateful handlers for `POST /t3/claim-and-arm` and `POST /t3/release-claim`. */
export function createTurnAdmissionHandlers(deps: TurnAdmissionDeps = {}) {
  const runtimes = deps.runtimes ?? T3_RUNTIMES;
  const adoptionTimeoutMs =
    deps.adoptionTimeoutMs ?? NATIVE_ADOPTION_TIMEOUT_MS;
  const dedup = new Map<string, DedupEntry>();
  const claims = new Map<string, TrackedClaim>();

  const pruneDedup = (now: number) => {
    for (const [id, entry] of dedup) {
      if (now - entry.at > COMMAND_DEDUP_TTL_MS) {
        dedup.delete(id);
      }
    }
    while (dedup.size > MAX_DEDUP_ENTRIES) {
      const oldest = dedup.keys().next().value;
      if (oldest === undefined) break;
      dedup.delete(oldest);
    }
  };

  const pruneClaims = () => {
    for (const [id, entry] of claims) {
      if (
        entry.kind === "steered" &&
        runtimes.activeTurn(entry.threadId) !== entry.active
      ) {
        claims.delete(id);
      }
    }
  };

  const clearSteeredForThread = (threadId: string) => {
    for (const [id, entry] of claims) {
      if (entry.kind === "steered" && entry.threadId === threadId) {
        claims.delete(id);
      }
    }
  };

  const releaseIdleClaim = async (
    commandId: string,
    claim: Extract<TrackedClaim, { kind: "idle" }>,
    agentService: AgentService,
    reason: string
  ): Promise<boolean> => {
    if (claim.released || claim.handle.hasAdopted()) {
      return false;
    }
    if (turnOf(agentService.db, claim.turn)?.begun_at !== null) {
      return false;
    }
    claim.released = true;
    if (claim.timer !== undefined) {
      clearTimeout(claim.timer);
      claim.timer = undefined;
    }
    claims.delete(commandId);
    dedup.delete(commandId);
    await claim.handle.release(reason);
    const rolledBack = rollbackUnstartedTurn(agentService.db, claim.turn);
    if (!rolledBack) {
      unwatchTurn(agentService.db, claim.turn);
    }
    log("agent-service.turn", {
      phase: "native_claim_released",
      reason,
      rolledBack,
      thread: claim.threadId,
      turn: claim.turn,
    });
    return rolledBack;
  };

  const executeClaimAndArm = async (
    agentService: AgentService,
    parsed: z.infer<typeof ClaimAndArmBody>
  ): Promise<Response> => {
    const { db } = agentService;
    const { commandId, dispatchMode, messageId, threadId } = parsed;
    const targetRunId = parsed.targetRunId ?? dispatchMode.targetRunId;

    if (isRefusedNativeThread(threadId)) {
      return jsonError("This thread does not accept native owner turns.", 403);
    }
    const target = resolveWorkerByThread(db, threadId);
    if (!target) {
      return jsonError("Unknown or inactive worker thread.", 404);
    }
    const { agent, assignment } = target;
    const scope = readScopeOfMatter(assignment.matter_id);
    if (scope.includes(UNREADABLE_SCOPE)) {
      return jsonError("Matter scope is unavailable.", 503);
    }

    const effectiveSelection = parsed.modelSelection;
    if (scope.length > 0 && effectiveSelection === undefined) {
      return jsonError(
        "Effective model selection is required for a scoped Matter.",
        403
      );
    }
    const effectiveInstanceId = effectiveSelection?.instanceId ?? agent.runtime;
    const outOfScope = scopeRefusalOf(scope, effectiveInstanceId);
    if (outOfScope !== undefined) {
      return jsonError(outOfScope, 403);
    }

    // Busy turn: steer or track queued follow-up on the same agent/assignment.
    const existing = runtimes.activeTurn(threadId);
    if (existing !== undefined) {
      const activeRow = openTurn(db, agent.id);
      if (
        existing.agentId !== agent.id ||
        activeRow?.assignment_id !== assignment.id
      ) {
        return jsonError(
          "Another assignment or thread holds this agent's active turn.",
          409
        );
      }
      if (!isFollowUpMode(dispatchMode.type, parsed.deliveryIntent)) {
        return jsonError("A turn is already active on this thread.", 409);
      }
      const runningId = existing.runId();
      if (
        dispatchMode.type === "steer_active" &&
        targetRunId !== undefined &&
        runningId !== undefined &&
        runningId !== targetRunId
      ) {
        return jsonError("Target run is no longer active.", 409);
      }
      existing.noteSteered(messageId, adoptionTimeoutMs);
      claims.set(commandId, {
        active: existing,
        kind: "steered",
        messageId,
        threadId,
      });
      return Response.json({
        messageId,
        mode:
          dispatchMode.type === "steer_active" ||
          parsed.deliveryIntent === "steer"
            ? "steered"
            : "queued",
        ok: true,
        threadId,
      });
    }

    if (openTurn(db, agent.id) !== null) {
      return jsonError(
        "Another assignment holds this agent's active turn.",
        409
      );
    }

    if (readSettings().agentAccess === "isolated") {
      return jsonError(
        "Native owner turns are unavailable under isolated access.",
        403
      );
    }

    const claimAgent = parsed.modelSelection
      ? {
          ...agent,
          model: parsed.modelSelection.model,
          options: JSON.stringify(parsed.modelSelection.options),
          runtime: parsed.modelSelection.instanceId,
        }
      : agent;
    const turn = claimAgentTurn(db, {
      agent: claimAgent,
      assignmentId: assignment.id,
      cause: "answer",
      scope,
    });
    if (turn === null) {
      return jsonError("Agent is busy or assignment is closed.", 409);
    }

    let handle: Awaited<ReturnType<typeof T3_RUNTIMES.attachNativeTurn>>;
    try {
      const power =
        assignment.opened_by === "owner"
          ? "full"
          : await readAssignmentPower(db, assignment, []);
      if (power !== "full") {
        rollbackUnstartedTurn(db, turn);
        return jsonError("Read-only assignments refuse native turns.", 403);
      }
      setTurnCredentialPower(db, turn, power);
      if (!holdTurnSession(db, agent.id, threadId)) {
        rollbackUnstartedTurn(db, turn);
        return jsonError("No open turn to bind native session.", 409);
      }

      const sessionAgent = sessionAgentFor(db, agent, {
        assignmentId: assignment.id,
        cause: "answer",
        session: threadId,
        turnId: turn,
      });
      const nativeSelection: ModelSelection | undefined = parsed.modelSelection
        ? {
            instanceId: parsed.modelSelection.instanceId,
            model: parsed.modelSelection.model,
            options: parsed.modelSelection.options.map((opt) => ({
              id: opt.id,
              value: String(opt.value),
            })),
          }
        : undefined;
      const claimRef: { current?: Extract<TrackedClaim, { kind: "idle" }> } =
        {};
      handle = await runtimes.attachNativeTurn({
        agent: sessionAgent,
        messageId,
        ...(nativeSelection ? { modelSelection: nativeSelection } : {}),
        onAdopted: () => {
          const entry = claimRef.current;
          if (entry?.timer !== undefined) {
            clearTimeout(entry.timer);
            entry.timer = undefined;
          }
        },
        threadId,
      });
      const claim: Extract<TrackedClaim, { kind: "idle" }> = {
        handle,
        kind: "idle",
        messageId,
        released: false,
        threadId,
        timer: undefined,
        turn,
      };
      claimRef.current = claim;
      claims.set(commandId, claim);

      if (!handle.hasAdopted()) {
        const timer = setTimeout(() => {
          void (async () => {
            if (claim.released || claim.handle.hasAdopted()) return;
            try {
              const projection = await runtimes.projectionOf(threadId);
              const found = t3RowsOf(T3Run, projection.runs).some(
                (r) => r.userMessageId === messageId
              );
              if (found) {
                claim.handle.feedSnapshot(projection);
                if (claim.handle.hasAdopted()) return;
              }
            } catch (error) {
              log("agent-service.turn", {
                phase: "native_adoption_snapshot_failed",
                thread: threadId,
                turn,
                ...errorOf(error),
              });
            }
            await releaseIdleClaim(
              commandId,
              claim,
              agentService,
              "native launch adoption timeout"
            );
          })();
        }, adoptionTimeoutMs);
        timer.unref();
        claim.timer = timer;
      }

      void hasRunBegun(agentService, turn, handle);
      void handle.ended.then((end) => {
        if (claim.timer !== undefined) {
          clearTimeout(claim.timer);
          claim.timer = undefined;
        }
        claims.delete(commandId);
        clearSteeredForThread(threadId);
        if (claim.released) {
          return;
        }
        void settleAgentTurn(agentService, turn, end).catch((error: unknown) =>
          log("agent-service.turn", {
            phase: "native_settle_failed",
            turn,
            ...errorOf(error),
          })
        );
      });

      return Response.json({
        messageId,
        mode: "claimed",
        ok: true,
        threadId,
        turnId: turn,
      });
    } catch (error) {
      rollbackUnstartedTurn(db, turn);
      if (error instanceof SessionLive) {
        return jsonError(error.message, 409);
      }
      if (error instanceof PrePromptCancelled) {
        return jsonError(error.message, 403);
      }
      log("agent-service.turn", {
        phase: "native_claim_failed",
        thread: threadId,
        ...errorOf(error),
      });
      return jsonError(errorOf(error).error, 500);
    }
  };

  const claimAndArm = async (
    agentService: AgentService,
    req: Request
  ): Promise<Response> => {
    const refused = admissionRefusal(req, runtimes.admissionSecret());
    if (refused) return refused;
    if (req.method !== "POST") return text("POST only", 405);
    const parsed = ClaimAndArmBody.safeParse(
      await req.json().catch(() => null)
    );
    if (!parsed.success) {
      return jsonError("Invalid claim-and-arm payload.", 400);
    }
    const now = clock().getTime();
    pruneDedup(now);
    pruneClaims();
    const fingerprint = requestFingerprintOf(parsed.data);
    const existing = dedup.get(parsed.data.commandId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return jsonError(
          "Command ID was already used with a different payload.",
          409
        );
      }
      return (await existing.promise).clone();
    }
    const promise = executeClaimAndArm(agentService, parsed.data);
    dedup.set(parsed.data.commandId, { at: now, fingerprint, promise });
    return (await promise).clone();
  };

  const releaseClaim = async (
    agentService: AgentService,
    req: Request
  ): Promise<Response> => {
    const refused = admissionRefusal(req, runtimes.admissionSecret());
    if (refused) return refused;
    if (req.method !== "POST") return text("POST only", 405);
    const parsed = ReleaseClaimBody.safeParse(
      await req.json().catch(() => null)
    );
    if (!parsed.success) {
      return jsonError("Invalid release-claim payload.", 400);
    }
    pruneClaims();
    const claim = claims.get(parsed.data.commandId);
    if (!claim) {
      return Response.json({ ok: true, released: false });
    }
    if (claim.threadId !== parsed.data.threadId) {
      return jsonError("Claim threadId mismatch.", 409);
    }
    if (claim.kind === "steered") {
      claims.delete(parsed.data.commandId);
      dedup.delete(parsed.data.commandId);
      claim.active.dropSteered(claim.messageId);
      return Response.json({ ok: true, released: true });
    }
    const released = await releaseIdleClaim(
      parsed.data.commandId,
      claim,
      agentService,
      parsed.data.reason
    );
    return Response.json({ ok: true, released });
  };

  return { claimAndArm, claimCount: () => claims.size, releaseClaim };
}

export const {
  claimAndArm: t3ClaimAndArmFetch,
  releaseClaim: t3ReleaseClaimFetch,
} = createTurnAdmissionHandlers();

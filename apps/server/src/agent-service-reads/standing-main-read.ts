import type { Database } from "bun:sqlite";

import type { selectionOf } from "./agent-selection-read";
import { isActiveMainHandOver, runSelectionOf } from "./agent-selection-read";
import { readAgentServiceStore } from "./agent-service-read";
import { agentInRole } from "./assignment-reads";
import { latestMoveOf, movePhaseOf } from "./move-read";

/** Read-only snapshot of the standing `main` agent's effective selection, handover status, latest move and seen runtime. */
export interface StandingMainState {
  effectiveSelection: {
    instanceId: string;
    model?: string | null;
  };
  isHandOver: boolean;
  latestMove?: {
    movedAt: string | null;
    phase: "done" | "failed" | "starting";
    reason?: string;
    toRuntime: string | null;
  };
  runtime: string;
  seenRuntime?: string;
  status: "active" | "stopped";
}

function readStandingMainFromDb(
  db: Database,
  desired: ReturnType<typeof selectionOf>
): StandingMainState | undefined {
  const standing = agentInRole(db, "main");
  if (
    !standing ||
    (standing.status !== "active" && standing.status !== "stopped")
  ) {
    return undefined;
  }
  const effectiveSelection = runSelectionOf(standing, undefined, {
    db,
    id: standing.id,
  });
  const latest = latestMoveOf(db, { agent: standing.id });
  const phase = latest ? movePhaseOf(db, latest) : undefined;
  const seenRuntime = db
    .query<{ runtime: string }, []>(
      "select runtime from role_runtime_seen where role = 'main'"
    )
    .get()?.runtime;
  return {
    effectiveSelection,
    isHandOver: isActiveMainHandOver(db, standing, desired),
    ...(latest && phase
      ? {
          latestMove: {
            movedAt: latest.moved_at,
            phase: phase.phase,
            ...(phase.phase === "failed" ? { reason: phase.reason } : {}),
            toRuntime: latest.to_runtime,
          },
        }
      : {}),
    runtime: standing.runtime,
    ...(seenRuntime !== undefined ? { seenRuntime } : {}),
    status: standing.status,
  };
}

/** Reads the standing `main` agent's state from `db` (or the live agent-service store read-only when omitted). */
export function readStandingMainState(
  desired: ReturnType<typeof selectionOf>,
  db?: Database
): StandingMainState | undefined {
  if (db !== undefined) {
    return readStandingMainFromDb(db, desired);
  }
  const read = readAgentServiceStore(
    (store) => readStandingMainFromDb(store, desired),
    undefined
  );
  return read.state === "ok" ? read.value : undefined;
}

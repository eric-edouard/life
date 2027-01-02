import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { openAssignments } from "../../agent-service-reads/agent-service-read";
import { canonicalAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import { isRequestedAssignment } from "../../agent-service-reads/requested-work";
import { requestedWorkSince } from "../../core/settings";
import { deletionsNow } from "../../memory/corrections/corrections";
import { MATTER_OVER_OUTCOME } from "../../memory/matters/held-matters";
import {
  isClosedMatterNow,
  isClosingMatter,
  isOpenMatter,
} from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import type { MatterNow } from "../../records/matter-event";
import type { OpenedBy } from "../../records/registered-agent";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import { withdrawClosedMatterRequests } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";

// Retired as a waker (#2443, C2): embedding wide-net (`matter.related`) wakes are removed (candidate lookup by meaning
// lives in `memory/matters/matter-candidates.ts`; open watches live in `host/matters/matter-waits.ts`). Only the matter
// assignment closer remains here: the tick (`agent-service-cycle.ts`) releases leases for over or missing matters and merged duplicates.

/** An assignment the agent service closes on its matter, and the outcome it closes with (`matterEndOutcomeOf`). */
interface MatterEnd {
  assignment: string;
  outcome: string;
}

/** The outcome of an agent ended because its matter is done: by his word, code proof, or its own steps' endings. */
export const MATTER_DONE_OUTCOME = "its matter is done";

/** The outcome of an agent ended because its matter is no longer in the log (deleted or missing). */
export const MATTER_MISSING_OUTCOME = "its matter is missing";

/** An assignment displaced by another carrying assignment after a matter merge. */
export const MATTER_MERGED_DUPLICATE_OUTCOME =
  "its matter merged into one another assignment carries";

/**
 * Why the agent service closes an assignment on its matter, as the outcome it closes with, or null: a missing matter closes
 * with `MATTER_MISSING_OUTCOME`; an open matter stays; a closing matter closes only one the agent service opened
 * (`MATTER_OVER_OUTCOME`, after which it holds nothing); a closed matter closes any (`MATTER_DONE_OUTCOME`). Pure.
 */
export const matterEndOutcomeOf = (
  openedBy: OpenedBy,
  m: Pick<MatterNow, "lifecycle" | "mergedInto"> | undefined
) => {
  if (!m) {
    return MATTER_MISSING_OUTCOME;
  }
  if (isOpenMatter(m)) {
    return null;
  }
  if (isClosingMatter(m)) {
    return openedBy === "agent_service" ? MATTER_OVER_OUTCOME : null;
  }
  return MATTER_DONE_OUTCOME;
};

/**
 * The open matter assignments to close on their matter, each with its outcome (`matterEndOutcomeOf`). Nothing closes
 * when the log is unavailable or the index holds no matters. Resolves merged ids through `readMergedInto` and reads
 * each matter from the index (`readMatterById`). Open targets keep their carrying assignment;
 * other agent service assignments close as duplicates only when a merge separates their original matter ids. The selector is shared with lease routing.
 */
export function matterEndsOf(
  agentService: AgentService,
  open = openAssignments(agentService.db)
): MatterEnd[] {
  const onMatters = open.filter(
    (a): a is typeof a & { matter_id: string } => a.matter_id !== null
  );
  if (onMatters.length === 0) {
    return [];
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const since = requestedWorkSince();
  const sinceMs = since === undefined ? undefined : Date.parse(since);
  const ends: MatterEnd[] = [];
  const winners = new Map<string, AssignmentRow | undefined>();
  for (const a of onMatters) {
    const canonical = matterNow(a.matter_id);
    const m = readMatterById(canonical, d);
    if (m === null) {
      return [];
    }
    const outcome = matterEndOutcomeOf(a.opened_by, m);
    if (outcome) {
      // Under requests-only, keep pre-period suspended assignments intact; only close in-period requested work on closures at or after `since`.
      if (
        since !== undefined &&
        sinceMs !== undefined &&
        !(
          isRequestedAssignment(agentService.db, a, since) &&
          isClosedMatterNow(m) &&
          m.closed?.at !== undefined &&
          Date.parse(m.closed.at) >= sinceMs
        )
      ) {
        continue;
      }
      ends.push({ assignment: a.id, outcome });
    } else if (sinceMs === undefined && m && isOpenMatter(m)) {
      if (!winners.has(canonical)) {
        winners.set(
          canonical,
          canonicalAssignmentOf(agentService.db, canonical, matterNow)
        );
      }
      const winner = winners.get(canonical);
      if (
        winner &&
        a.id !== winner.id &&
        a.opened_by !== "owner" &&
        (a.matter_id !== canonical || winner.matter_id !== canonical)
      ) {
        ends.push({
          assignment: a.id,
          outcome: MATTER_MERGED_DUPLICATE_OUTCOME,
        });
      }
    }
  }
  return ends;
}

/** Closes assignments on over or missing matters and merged duplicates (`matterEndsOf`), releasing their leases, and withdraws non-hand-edited open agent cards on closed matters. */
export async function endAgentsOnOverMatters(agentService: AgentService) {
  const open = openAssignments(agentService.db);
  let closedAny = false;
  if (open.length > 0) {
    for (const e of matterEndsOf(agentService, open)) {
      await closeAssignment(agentService, e.assignment, e.outcome);
      closedAny = true;
    }
  }
  const remaining = closedAny ? openAssignments(agentService.db) : open;
  const remainingMatters = remaining.flatMap((s) =>
    s.matter_id === null ? [] : [s.matter_id]
  );
  const deferredMatters =
    remainingMatters.length > 0
      ? (() => {
          const matterNow = readMergedInto();
          return new Set(remainingMatters.map((id) => matterNow(id)));
        })()
      : undefined;
  await withdrawClosedMatterRequests(agentService.db, {
    deferredMatters,
    since: requestedWorkSince(),
  });
}

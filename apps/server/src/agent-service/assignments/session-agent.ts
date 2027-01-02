import { withCappedReasoningOf } from "../../agent-service-reads/agent-choices";
import {
  agentNameOf,
  heldMattersOf,
  withSinceOf,
} from "../../agent-service-reads/agent-label";
import {
  rolePolicyOf,
  supportsIsolatedRole,
} from "../../agent-service-reads/agent-role-policy";
import {
  runSelectionOf,
  selectionOf,
} from "../../agent-service-reads/agent-selection-read";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  otherMatterCountOf,
} from "../../agent-service-reads/agent-service-read";
import { isRegistrationAssignment } from "../../agent-service-reads/requested-work";
import { previousWorkerSessionOf } from "../../agent-service-reads/turn-event-reads";
import { type AgentPower, ROLE_NAMES } from "../../core/agent-role";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOwnLife } from "../../core/platform";
import {
  requestedWorkSince,
  settings,
  readSettings,
} from "../../core/settings";
import { readInForce } from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import {
  readScopeOfMatter,
  scopeRecipientsOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import { briefText } from "../../models/prompt-parts";
import { titleOfMatter } from "../../records/matter-event";
import type { Agent as SessionAgent } from "../contracts/contract";
import { PrePromptCancelled } from "../contracts/contract";
import { armIsolatedProvider } from "../runtimes/isolated-access";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import {
  activeTurnCredentialOf,
  agentToolConnectionOf,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { isAgentRuntimePinned } from "../store/move-writes";
import { recordClaimedModel } from "../store/turn-writes";
import { rulesOf } from "./agent-packet";
import { REMINDER_PROMPT } from "./reminder-packet";
import { readWorkerBrief } from "./role-agents";

// Single session-agent builder for every agent service runtime call (`wakeDue`, `tryRemind`, `main-session`):
// resolves standing rules (`rulesOf`, including `main`) in one place.

/**
 * A session's title (the runtime tags it as Life's): a standing role's name; for a worker its name and `matters`, what its
 * turn works on (`readAssignmentMatters`), whichever it has, else what the owner's list calls it (`agentNameOf`), then the day it was created (`withSinceOf`).
 */
export function sessionTitleOf(
  a: Pick<AgentRow, "brief" | "created_at" | "name" | "role">,
  matters?: string
): string {
  if (a.role !== null) {
    return a.name ?? ROLE_NAMES[a.role];
  }
  const parts = [a.name, matters].filter(Boolean);
  return withSinceOf(parts.join(" · ") || agentNameOf(a, undefined), a);
}

/** Matter `id`'s current title in Life's matter record, its merges followed; none when absent. */
const readMatterTitle = (id: string): string | undefined => {
  const m = readMatterById(readMergedInto()(id));
  return m ? titleOfMatter(m) : undefined;
};

/**
 * The matter assignment `assignmentId` works on and how many others its agent holds (`heldMattersOf`), from Life's own matter record (never a brief or an
 * event's words); none without an assignment or a matter. Best effort: a failed read is logged and answers none.
 */
export function readAssignmentMatters(
  db: AgentService["db"],
  assignmentId: string | undefined,
  readTitle: (matterId: string) => string | undefined = readMatterTitle
): string | undefined {
  if (assignmentId === undefined) {
    return undefined;
  }
  try {
    const row = db
      .query<Pick<AssignmentRow, "agent_id" | "matter_id">, [string]>(
        "select agent_id, matter_id from assignment where id = ?"
      )
      .get(assignmentId);
    return row?.matter_id !== undefined &&
      row.matter_id !== null &&
      row.matter_id !== ""
      ? heldMattersOf(
          readTitle(row.matter_id),
          otherMatterCountOf(db, row.agent_id, row.matter_id)
        )
      : undefined;
  } catch (error) {
    log("agent-service.turn", {
      assignment: assignmentId,
      what: "matter_title_unread",
      ...errorOf(error),
    });
    return undefined;
  }
}

/** Turn `start.turnId`'s credential, refused unless it is this agent's on this assignment; none outside a turn. */
const turnGrantOf = (
  db: AgentService["db"],
  a: AgentRow,
  start: { assignmentId?: string; turnId?: number }
): TurnCredentialGrant | undefined => {
  if (start.turnId === undefined) {
    return undefined;
  }
  const grant = activeTurnCredentialOf(db, start.turnId);
  if (
    !grant ||
    grant.agentId !== a.id ||
    grant.assignmentId !== start.assignmentId
  ) {
    throw new PrePromptCancelled("turn credential unavailable");
  }
  return grant;
};

/** What starts a session: its assignment and cause, the session it resumes, and its turn. */
interface SessionStart {
  assignmentId?: string;
  at?: string;
  cause?: string;
  isLiveVoice?: boolean;
  session: string | null;
  turnId?: number;
}

/**
 * What a session of `a` may do: the main session's is his in full, any other's its turn's (defaulting to `full` when no
 * turn is claimed).
 */
function powerOfSession(
  { role }: Pick<AgentRow, "role">,
  grant: TurnCredentialGrant | undefined
): AgentPower {
  return rolePolicyOf(role)?.fixedPower ?? grant?.power ?? "full";
}

/**
 * Builds the runtime `SessionAgent` for `a`: its agent tool server, working folder, title, selection, its matter's scope's recipients (`scopeRecipientsOf`), standing rules (`rulesOf`, including `main`), `readInForce`, read fresh, and the power its
 * turn's credential carries (`AgentPower`).
 */
export function sessionAgentFor(
  db: AgentService["db"],
  a: AgentRow,
  start: SessionStart = { session: a.session }
): SessionAgent {
  const scope = readScopeOfMatter(
    start.assignmentId !== undefined && start.assignmentId !== ""
      ? assignmentOf(db, start.assignmentId)?.matter_id
      : undefined
  );
  const baseSelection = runSelectionOf(a, scope, { db, id: a.id });
  const selection =
    a.role === "main" && start.isLiveVoice === true
      ? withCappedReasoningOf(baseSelection, "low")
      : baseSelection;
  const since = requestedWorkSince();
  const isOtherWork =
    since !== undefined &&
    !a.role &&
    (Date.parse(a.created_at) < Date.parse(since) ||
      !isRegistrationAssignment(db, a.id, start.assignmentId));
  const profile = isOtherWork ? { ...a, brief: readWorkerBrief() } : a;
  const policy = rolePolicyOf(a.role);
  const standing = policy?.standingInstructions ?? "agent";
  const grant = turnGrantOf(db, a, start);
  const isolated = grant?.isolated === true;
  const isAccessCurrent = () =>
    isolated === (readSettings().agentAccess === "isolated");
  if (
    grant &&
    (!isAccessCurrent() ||
      (isolated &&
        (!supportsIsolatedRole(a.role) ||
          selection.model?.startsWith("openrouter/") !== true)))
  )
    throw new PrePromptCancelled(
      "This work requires a supported Pi selection.",
      { reason: "isolated_unavailable" }
    );
  const recipients = scopeRecipientsOf(scope);
  // A registered worker can name the same instance as the default. Its stored runtime
  // alone cannot establish consent to move that conversation to a different provider.
  const inherited =
    grant !== undefined &&
    a.role === "main" &&
    a.model === null &&
    a.options === null &&
    !settings().agentService?.roleSelections?.main &&
    !scopeSelectionOf(scope) &&
    selectionOf({})?.instanceId === a.runtime &&
    !isAgentRuntimePinned(db, a.id);
  return {
    selection,
    ...(grant && {
      turnId: grant.turnId,
      assignmentId: grant.assignmentId,
      isAccessCurrent,
    }),
    ...(grant &&
      a.role === null && {
        previousWorkerSession: () =>
          previousWorkerSessionOf(db, grant.assignmentId),
      }),
    ...(isolated && {
      isolated: {
        arm: (thread: string, model: string, signal?: AbortSignal) =>
          armIsolatedProvider(
            db,
            grant,
            thread,
            model,
            () => activeTurnCredentialOf(db, grant.turnId) === grant,
            signal
          ),
      },
    }),
    ...(inherited && !isolated
      ? {
          recordBackup: ({ instanceId, model }) => {
            if (
              activeTurnCredentialOf(db, grant.turnId) !== grant ||
              !recordClaimedModel(db, grant.turnId, `${instanceId}:${model}`)
            ) {
              throw new PrePromptCancelled("turn credential unavailable");
            }
          },
        }
      : {}),
    ...(recipients ? { recipients } : {}),
    ...(a.role === "main"
      ? {
          isMainSession: true,
          ...(grant
            ? {
                hasTurnGrant: (): boolean =>
                  activeTurnCredentialOf(db, grant.turnId) === grant,
              }
            : {}),
        }
      : {}),
    agentToolConnection: agentToolConnectionOf(
      a.id,
      grant?.key,
      grant?.traceId
    ),
    folder: a.folder,
    id: a.id,
    inForce:
      standing === "none"
        ? undefined
        : readInForce(
            standing,
            undefined,
            supportsIsolatedRole(a.role) &&
              powerOfSession(a, grant) === "full" &&
              !isolated &&
              isOwnLife()
          ),
    // The turn's power, read as it was claimed (`readAssignmentPower`); a keep call has no turn grant and arms no tools.
    power: powerOfSession(a, grant),
    rules:
      policy?.rulesMode === "reminder_prompt"
        ? briefText(REMINDER_PROMPT)
        : policy?.rulesMode === "brief"
          ? a.brief
          : rulesOf(profile, isOwnLife(), isolated),
    title: sessionTitleOf(
      a,
      a.role ? undefined : readAssignmentMatters(db, start.assignmentId)
    ),
  };
}

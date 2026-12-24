import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  runSelectionOf,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import { isRegistrationAssignment } from "../../agent-service-reads/requested-work";
import type { AgentPower, AgentRole } from "../../core/agent-role";
import { sliceWellFormedOf } from "../../core/clip-words";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOwnLife } from "../../core/platform";
import { requestedWorkSince, settings } from "../../core/settings";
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
import type { Agent as SessionAgent } from "../runtimes/contract";
import { PrePromptCancelled } from "../runtimes/contract";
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

/** Whose standing-instructions reading a session gets: the main session's, else an agent's. Pure. */
const standingStepOf = (role: AgentRole | null): "agent" | "main" =>
  role === "main" ? "main" : "agent";

// Single session-agent builder for every agent service runtime call (`wakeDue`, `tryRemind`, `main-session`):
// resolves standing rules (`rulesOf`, including `main`) in one place.

/** The names of the standing roles whose brief is Life's, not his: what their sessions are called until he names them. */
const ROLE_NAMES: Record<AgentRole, string> = {
  main: "Ask Life",
  reminders: "Reminders",
};

/** The longest matter title a worker's session title carries, in characters: past it, cut with "…". */
const MATTER_TITLE_MAX = 60;

/**
 * A session's title (the runtime tags it as Life's): a standing role's name, else the worker's name (or "Worker"),
 * followed for a worker by `matterTitle`, the title of the matter its turn works on, trimmed to `MATTER_TITLE_MAX`. Pure.
 */
export function sessionTitleOf(
  a: Pick<AgentRow, "name" | "role">,
  matterTitle?: string
): string {
  const base = a.name ?? (a.role ? ROLE_NAMES[a.role] : undefined) ?? "Worker";
  const matter = matterTitle?.replaceAll(/\s+/g, " ").trim();
  if (a.role !== null || matter === undefined || matter === "") {
    return base;
  }
  const cut =
    matter.length > MATTER_TITLE_MAX
      ? `${sliceWellFormedOf(matter, MATTER_TITLE_MAX - 1).trimEnd()}…`
      : matter;
  return `${base} · ${cut}`;
}

/** Matter `id`'s current title in Life's matter record, its merges followed; none when absent. */
const readMatterTitle = (id: string): string | undefined => {
  const m = readMatterById(readMergedInto()(id));
  return m ? titleOfMatter(m) : undefined;
};

/**
 * The title of the matter assignment `assignmentId` works on, from Life's own matter record (never a brief or an
 * event's words); none without an assignment or a matter. Best effort: a failed read is logged and answers none.
 */
export function readAssignmentMatterTitle(
  db: AgentService["db"],
  assignmentId: string | undefined,
  readTitle: (matterId: string) => string | undefined = readMatterTitle
): string | undefined {
  if (assignmentId === undefined) {
    return undefined;
  }
  try {
    const row = db
      .query<{ matter_id: string | null }, [string]>(
        "select matter_id from assignment where id = ?"
      )
      .get(assignmentId);
    return row?.matter_id !== undefined &&
      row.matter_id !== null &&
      row.matter_id !== ""
      ? readTitle(row.matter_id)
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
  return role === "main" ? "full" : (grant?.power ?? "full");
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
  const selection = runSelectionOf(a, scope, { db, id: a.id });
  const since = requestedWorkSince();
  const isOtherWork =
    since !== undefined &&
    !a.role &&
    (Date.parse(a.created_at) < Date.parse(since) ||
      !isRegistrationAssignment(db, a.id, start.assignmentId));
  const profile = isOtherWork ? { ...a, brief: readWorkerBrief() } : a;
  const grant = turnGrantOf(db, a, start);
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
    ...(grant ? { turnId: grant.turnId } : {}),
    ...(inherited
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
    inForce: readInForce(standingStepOf(a.role), undefined, {
      voiceInBrief: a.role === null,
    }),
    // The turn's power, read as it was claimed (`readAssignmentPower`); a keep call has no turn grant and arms no tools.
    power: powerOfSession(a, grant),
    rules:
      a.role === "reminders"
        ? briefText(REMINDER_PROMPT)
        : rulesOf(profile, isOwnLife()),
    title: sessionTitleOf(
      a,
      a.role ? undefined : readAssignmentMatterTitle(db, start.assignmentId)
    ),
  };
}

import { clock } from "../../core/clock";
import type { AgentRole } from "../../core/names";
import { isOwnLife } from "../../core/platform";
import {
  type AgentRow,
  assignmentOf,
  currentAssignmentOf,
  DESK_RUN,
  modelOf,
} from "../../desk-store/desk-read";
import { MAIN_QUESTION } from "../../events/events";
import { inForceOf } from "../../memory/instructions";
import type { Agent as SessionAgent } from "../runtimes/contract";
import { doorOf } from "../runtimes/door-keys";
import type { Desk } from "../store/desk-writes";
import { codingFolderOf, matterCodingRepoOf } from "../t3/coding-worktree";
import { rulesOf } from "./agent-packet";

// Single session-agent builder for every desk runtime call (`wakeDue`, `tryRemind`, `continueOnMac`, `main-session`):
// resolves sticky routing speed, standing rules (`rulesOf`, including `main`), and matter coding worktrees in one place.

const now = () => clock().toISOString();

/** The names of the standing roles whose brief is Life's, not his: what their sessions are called until he names them. */
const ROLE_NAMES: Record<AgentRole, string> = {
  caretaker: "Caretaker",
  main: "Ask Life",
};

/** The main session's effort when neither he nor the desk's settings set one: every runtime takes `low`. */
const MAIN_EFFORT = "low";

/** Whether a session started by this turn is interactive (Ask Life, user-initiated agent/matter, card answer, main question, or work handed from Ask Life). */
function isInteractiveStart(
  db: Desk["db"],
  a: Pick<AgentRow, "role">,
  start: { assignmentId: string; at: string; cause: string }
) {
  if (
    a.role === "main" ||
    start.cause === MAIN_QUESTION ||
    start.cause === "answer"
  ) {
    return true;
  }
  const handed = db
    .query<{ n: number }, [string, string]>(
      "select 1 as n from handed_work where assignment_id = ? and handed_at <= ? limit 1"
    )
    .get(start.assignmentId, start.at);
  if (handed) {
    return true;
  }
  return (
    a.role === null &&
    assignmentOf(db, start.assignmentId)?.opened_by === "owner"
  );
}

/**
 * The OpenRouter/pi routing speed for a session (`fast` for interactive & follow-throughs, `cheap` for background),
 * sticky to what started that session so a session never switches hosts mid-task (#1931).
 */
export function sessionSpeedOf(
  db: Desk["db"],
  a: Pick<AgentRow, "id" | "role">,
  start: {
    assignmentId?: string;
    at?: string;
    cause?: string;
    session: string | null;
  }
): "cheap" | "fast" {
  if (a.role === "main") {
    return "fast";
  }
  if (start.session) {
    const first = db
      .query<
        { assignment_id: string; cause: string; started_at: string },
        [string, string]
      >(
        `select assignment_id, cause, started_at from turn where agent_id = ? and session = ? and ${DESK_RUN} order by id limit 1`
      )
      .get(a.id, start.session);
    if (first) {
      return isInteractiveStart(db, a, {
        assignmentId: first.assignment_id,
        at: first.started_at,
        cause: first.cause,
      })
        ? "fast"
        : "cheap";
    }
  }
  if (start.assignmentId && start.cause) {
    return isInteractiveStart(db, a, {
      assignmentId: start.assignmentId,
      at: start.at ?? now(),
      cause: start.cause,
    })
      ? "fast"
      : "cheap";
  }
  return "cheap";
}

/** Resolves agent `a`'s working folder for `matterId` (its own matter worktree when coding in a repo, else `codingFolderOf(a)`). */
export async function readCodingWorkFolder(
  a: AgentRow,
  matterId: string | null | undefined
) {
  if (a.role === "main" || !matterId) {
    return codingFolderOf(a);
  }
  const repoPath = await matterCodingRepoOf(matterId);
  return codingFolderOf(a, undefined, { matterId, repoPath });
}

function buildSessionAgent(
  db: Desk["db"],
  a: AgentRow,
  folder: string,
  start: Parameters<typeof sessionSpeedOf>[2]
): SessionAgent {
  const model = modelOf(a);
  const routeSpeed = sessionSpeedOf(db, a, start);
  return {
    ...model,
    routeSpeed,
    ...(a.role === "main"
      ? {
          effort: model.effort ?? MAIN_EFFORT,
          isMainSession: true,
          routeSpeed: "fast" as const,
        }
      : {}),
    door: doorOf(a.id),
    folder,
    id: a.id,
    inForce: inForceOf(),
    rules: rulesOf(a, isOwnLife()),
    title: `Agent: ${a.name ?? (a.role ? ROLE_NAMES[a.role] : undefined) ?? (a.brief.trim().split("\n")[0] ?? "").slice(0, 60)}`,
  };
}

/**
 * Builds the runtime `SessionAgent` for `a`: its door, working folder (including any per-matter coding worktree),
 * title, model/effort, sticky routing speed (`sessionSpeedOf`), standing rules (`rulesOf`), and `inForceOf`, read fresh.
 * Synchronous for the standing `main` session (which never uses a matter worktree), async for workers.
 */
export function sessionAgentFor(
  db: Desk["db"],
  a: AgentRow & { role: "main" },
  start?: Parameters<typeof sessionSpeedOf>[2]
): SessionAgent;
export function sessionAgentFor(
  db: Desk["db"],
  a: AgentRow,
  start?: Parameters<typeof sessionSpeedOf>[2]
): Promise<SessionAgent>;
export function sessionAgentFor(
  db: Desk["db"],
  a: AgentRow,
  start: Parameters<typeof sessionSpeedOf>[2] = { session: a.session }
): SessionAgent | Promise<SessionAgent> {
  if (a.role === "main") {
    return buildSessionAgent(db, a, codingFolderOf(a), start);
  }
  const matterId = (
    (start.assignmentId
      ? assignmentOf(db, start.assignmentId)
      : currentAssignmentOf(db, a.id)) ?? null
  )?.matter_id;
  return readCodingWorkFolder(a, matterId).then((folder) =>
    buildSessionAgent(db, a, folder, start)
  );
}

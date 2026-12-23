import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { shownEntryOf } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { loadTruth } from "../../memory/identity/read-truth";
import { readMatterByKey } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { GoalText } from "../../records/matter";
import {
  askLifeRefOf,
  hisWordsIn,
} from "../main-session/main-session-turn-state";
import type { AgentService } from "../store/agent-service-writes";
import { readForwardedOwnerAsk } from "../store/forwarded-ask-reads";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// `create_matter` on the agent tool server (#2443): replaces `promote` and one-off projects with strictly less power.
// Opens a matter directly from the owner's verbatim words (via `said` on a main-session turn, or a received
// `ask.told` event for a worker). Never writes `truth/` and never starts or registers an agent.

export interface CreateMatterInput {
  /** A worker's received `ask.told` event id (non-main sessions). */
  ask?: string;
  /** The outcome inferred from the conversation, distinct from the words authorizing it. */
  goal?: string;
  /** Short plain title shown in lists. */
  name?: string;
  /** People involved (`person:<id>` refs), if any. */
  people?: string[];
  /** Existing project slugs in `truth/` to tag this matter under (read-only; never writes `truth/`). */
  projects?: string[];
  /** Main session only: his own words of this ask, verbatim. */
  said?: string;
}

/** Verifies the owner's verbatim words and raw source ref for `create_matter`. */
function verifiedAskOf(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: CreateMatterInput
): {
  at: string;
  matter?: string;
  origin: "agent" | "ask";
  sourceRef: string;
  words: string;
} {
  if (
    agentToolCapabilitiesOf(agentOf(agentService.db, s.agent_id)).requiresSaid
  ) {
    const words = hisWordsIn(agentService, turn?.id, o.said ?? "");
    return {
      at: clock().toISOString(),
      origin: "ask",
      // One ask can open several (what its look back found): the name tells them apart.
      sourceRef: askLifeRefOf(agentService, turn?.id, "open_matter", {
        name: o.name?.trim().toLowerCase(),
        words,
      }),
      words,
    };
  }
  if (!o.ask) {
    throw notDone("name `ask`, the `ask.told` event id holding his words.");
  }
  const { at, entry, matter, words } = readForwardedOwnerAsk(
    agentService,
    s,
    o.ask
  );
  if (
    entry !== undefined &&
    !shownEntryOf(agentService.db, entry)?.words?.includes(words)
  ) {
    throw notDone(`his words of ask ${o.ask} are no longer kept.`);
  }
  return { at, matter, origin: "agent", sourceRef: o.ask, words };
}

/**
 * `create_matter`: opens a durable matter directly from the owner's verbatim words (`verifiedAskOf`) via
 * `appendMatterEvent` (single matter-log writer). Idempotent per `sourceRef`: repeating the same ask (and name, from
 * the main session) returns the existing open matter. Never writes `truth/` and never starts or registers an agent.
 */
export async function createMatter(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: CreateMatterInput
) {
  const { at, matter, origin, sourceRef, words } = verifiedAskOf(
    agentService,
    s,
    turn,
    o
  );
  const trimmed = words.trim();
  const title = o.name?.trim() || undefined;
  const goal = GoalText.parse(o.goal?.trim() || title || trimmed.slice(0, 200));
  const existing = readMatterByKey(sourceRef);
  if (existing) {
    return { id: existing.id, state: "already_open" as const };
  }
  // An ask handed on a matter (`forward_owner_ask_to_agent` `matter`) already has it: no second matter for it.
  if (matter !== undefined) {
    return { id: matter, state: "already_open" as const };
  }
  const truth = await loadTruth();
  const knownProjects = new Map(truth.projects.map((p) => [p.id, p]));
  const asked = [...new Set(o.projects)];
  const projects = asked.filter((id) => knownProjects.has(id));
  const unknownProjects = asked.filter((id) => !knownProjects.has(id));
  const people = [...new Set(o.people)];
  const matterId = newId("matter");
  const now = clock().toISOString();
  const written = appendMatterEvent({
    at: now,
    by: "owner",
    goal,
    kind: "opened",
    matterId,
    origin,
    people,
    primary: { at, ref: sourceRef },
    projects,
    said: trimmed.slice(0, 2000),
    title,
  });
  if ("refused" in written) {
    throw notDone(`matter log refused open (${written.refused}).`);
  }
  log("agent-service.change", {
    agent: s.agent_id,
    matter: matterId,
    origin,
    what: "create_matter",
  });
  return {
    id: matterId,
    state: "opened" as const,
    // Tags it could not file under: no project of his has that id (`read_area_page_by_area_or_project` lists them).
    ...(unknownProjects.length > 0 ? { unknownProjects } : {}),
  };
}

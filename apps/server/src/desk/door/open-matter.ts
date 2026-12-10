import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import type { AssignmentRow, TurnRow } from "../../desk-store/desk-read";
import { agentOf } from "../../desk-store/desk-read";
import { shownEntryOf } from "../../host/cards/life-thread";
import { loadTruth } from "../../memory/identity/read-truth";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { readMatterByKeyIndexed } from "../../memory/matters/matter-index-reads";
import { GoalText } from "../../records/matter";
import {
  askLifeRefOf,
  hisWordsIn,
} from "../main-session/main-session-turn-state";
import { readToldAsk } from "../main-session/spoken-and-told-ask-intake";
import type { Desk } from "../store/desk-writes";

// `open_matter` on the desk door (#2443): replaces `promote` and one-off projects with strictly less power.
// Opens a matter directly from the owner's verbatim words (via `said` on a main-session turn, or a received
// `ask.told` event for a worker). Never writes `truth/` and never starts or registers an agent.

export interface OpenMatterInput {
  /** A worker's received `ask.told` event id (non-main sessions). */
  ask?: string;
  /** Short plain title for the matter; defaults to the first line of his words. */
  name?: string;
  /** People involved (`person:<id>` refs), if any. */
  people?: string[];
  /** Existing project slugs in `truth/` to tag this matter under (read-only; never writes `truth/`). */
  projects?: string[];
  /** Main session only: his own words of this ask, verbatim. */
  said?: string;
}

/** Verifies the owner's verbatim words and raw source ref for `open_matter`. */
function verifiedAskOf(
  desk: Desk,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: OpenMatterInput
):
  | {
      at: string;
      origin: "agent" | "ask";
      sourceRef: string;
      words: string;
    }
  | { error: string } {
  const isMain = agentOf(desk.db, s.agent_id)?.role === "main";
  if (isMain) {
    if (!o.said) {
      return {
        error:
          "Not done: the main session must pass `said` (his verbatim words).",
      };
    }
    const words = hisWordsIn(desk, turn?.id, o.said);
    return {
      at: clock().toISOString(),
      origin: "ask",
      sourceRef: askLifeRefOf(desk, turn?.id, "open_matter", { words }),
      words,
    };
  }
  if (!o.ask) {
    return {
      error: "Not done: name `ask`, the `ask.told` event id holding his words.",
    };
  }
  const heard = readToldAsk(desk, s, o.ask);
  if ("error" in heard && heard.error !== undefined) {
    return { error: heard.error };
  }
  const { at, entry, words } = heard as {
    at: string;
    entry: number | undefined;
    words: string;
  };
  if (
    entry !== undefined &&
    !shownEntryOf(desk.db, entry)?.words?.includes(words)
  ) {
    return {
      error: `Not done: his words of ask ${o.ask} are no longer kept.`,
    };
  }
  return { at, origin: "agent", sourceRef: o.ask, words };
}

/**
 * `open_matter`: opens a durable matter directly from the owner's verbatim words (`verifiedAskOf`) via
 * `appendMatterEvent` (single matter-log writer). Idempotent per `sourceRef`: repeating the same ask returns the
 * existing open matter. Never writes `truth/` and never starts or registers an agent.
 */
export async function openMatter(
  desk: Desk,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: OpenMatterInput
) {
  const verified = verifiedAskOf(desk, s, turn, o);
  if ("error" in verified) {
    return verified;
  }
  const { at, origin, sourceRef, words } = verified;
  const trimmed = words.trim();
  const goal = GoalText.parse(trimmed.slice(0, 200));
  const existing = readMatterByKeyIndexed(sourceRef);
  if (existing) {
    return { id: existing.id, state: "already_open" as const };
  }
  const truth = await loadTruth();
  const knownProjects = new Map(truth.projects.map((p) => [p.id, p]));
  const projects = [...new Set(o.projects ?? [])].filter((id) =>
    knownProjects.has(id)
  );
  const people = [...new Set(o.people ?? [])];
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
  });
  if ("refused" in written) {
    return { error: `Not done: matter log refused open (${written.refused}).` };
  }
  log("desk.change", {
    agent: s.agent_id,
    matter: matterId,
    origin,
    what: "open_matter",
  });
  return { id: matterId, state: "opened" as const };
}

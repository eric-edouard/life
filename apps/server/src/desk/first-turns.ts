import { join } from "node:path";
import { LIFE_CODE_DIR } from "../core/paths";
import type { AgentRow, AssignmentRow } from "../host/desk-read";
import { shownEntryOf } from "../host/life-thread";
import { subjectOfMatter } from "../memory/attention-filter";
import { findAttentionMatter } from "../memory/attention-store";
import { instructionsFor, modeOf } from "../memory/instructions";
import { briefText } from "../models/prompt-parts";
import type { Project } from "../records/truth";
import { type Desk, handoffOf } from "./desk-store";

// What an assignment's first turn does, as its contract tells it (`agent-actions.ts`). No plan card (his yes of 25 Nov
// 2026, question 19): an agent starts work without asking and asks only what is his, each on the exact thing.

/** Life's engineering playbook, shipped with Life (`skills/`): named by its path, so every runtime reads it. */
export const PLAYBOOK = join(
  LIFE_CODE_DIR,
  "skills",
  "engineering-playbook",
  "SKILL.md"
);

/** A one-off project as its agent may read it: its goal, his thread entry it came from and the notes handed with it. */
interface HandedProject {
  entry?: number;
  goal: string;
  notes?: string;
}

/**
 * One-off project `p` as its agent may read it (`HandedProject`), the one reader of a goal shown to an agent. Its handoff
 * (`project_handoff`) holds his thread entry: the goal shows only while he still sees that entry (`shownEntryOf`) and the
 * goal is within its words, so his deleted words, or a goal edited to words he never said there, are never quoted.
 * A project he wrote elsewhere (no handoff) keeps its goal. Read live from his directory.
 */
export function handedProjectOf(
  db: Desk["db"],
  p: Pick<Project, "goal" | "id"> | undefined
): HandedProject | undefined {
  if (!p?.goal) {
    return;
  }
  const h = handoffOf(db, p.id);
  if (!h) {
    return { goal: p.goal };
  }
  return shownEntryOf(db, h.entry_id)?.words?.includes(p.goal)
    ? { entry: h.entry_id, goal: p.goal, ...(h.notes && { notes: h.notes }) }
    : undefined;
}

/** What an assignment's first turn does: the caretaker's by its role, a one-off project's on its agent's own assignment (no anchor; its project among `projects`, read by `handedProjectOf`), else who gave it; then the work. */
export const firstTurnOf = (
  db: Desk["db"],
  a: Pick<AgentRow, "project" | "role">,
  s: Pick<AssignmentRow, "id" | "matter_id" | "opened_by">,
  projects: readonly Pick<Project, "goal" | "id">[] = []
) => {
  if (a.role === "caretaker") {
    return briefText("caretaker-first-turn.v1");
  }
  const isOwn = !db
    .query("select 1 from anchor where assignment_id = ?")
    .get(s.id);
  const h = isOwn
    ? handedProjectOf(
        db,
        projects.find((p) => p.id === a.project)
      )
    : undefined;
  const m = s.matter_id ? findAttentionMatter(s.matter_id) : undefined;
  const of = m ? subjectOfMatter(m) : { matter: s.matter_id ?? undefined };
  const mode = modeOf(
    instructionsFor({
      ...of,
      projects: [...(of.projects ?? []), ...(a.project ? [a.project] : [])],
    })
  );
  // A one-off project's agent on its own assignment: his ask, its goal and the first look by the playbook (the owner's
  // decisions of 27 and 28 Nov 2026, tickets 01, 05, 07, 12 and 18); `handle` adds no mode line, `out` reaches no first
  // turn unasked. No plan card (his yes of 25 Nov 2026, question 19).
  const on = [
    s.opened_by,
    mode,
    ...(h ? ["oneOff"] : []),
    ...(h?.entry === undefined ? [] : ["readTalk"]),
    ...(h?.notes ? ["notes"] : []),
  ];
  return briefText("first-turn.v1", on, {
    ...(h?.entry === undefined ? {} : { entry: String(h.entry) }),
    goal: JSON.stringify(h?.goal ?? ""),
    notes: h?.notes ?? "",
    playbook: PLAYBOOK,
  });
};

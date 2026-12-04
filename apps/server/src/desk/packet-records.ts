import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  anchorsOf,
  assignmentOfCard,
  handedSteps,
  lastTurns,
  openAssignments,
  readNotes,
  resolveNotesPath,
} from "../host/desk-read";
import { toldOnMatterOf } from "../host/matter-talk-read";
import { decisionsNow } from "../memory/decisions";
import { isPending } from "../memory/draft-contest";
import { intentionsNow } from "../memory/instructions";
import { type MatterView, matterOfSteps } from "../memory/matter-read";
import { oneMatter } from "../memory/read-matters";
import { clip } from "../memory/units";
import type { Desk } from "./desk-store";
import { firstTurnOf } from "./first-turns";

// What a packet holds beside its own matter (the v4.1 plan): the standing intention an assignment is anchored on
// (`openIntentions`), the records of the other work under the same project (read-only, never their sessions), and the
// resumed wake record (`resumedRecordOf`, with its shown-step tracking `keepHanded`).

/** How much of another assignment's last note line a packet shows. */
const OTHER_NOTE_CHARS = 200;
/** A matter's record on a wake (`matterRecordOf`): its newest steps since the last turn, each step's text, and its notes, at most. */
const RECORD_STEPS = 8;
const RECORD_STEP_CHARS = 200;
const RECORD_NOTES_CHARS = 1500;

/** Assignment `s`'s notes clipped for a resumed wake (`matterRecordOf`, and a switched `isOwn` wake in `resumedRecordOf`). */
const notesBlockOf = (
  s: Pick<AssignmentRow, "notes_path">,
  heading = "Your notes"
) => `${heading}:\n${clip(readNotes(s), RECORD_NOTES_CHARS) || "(none yet)"}`;

/** The standing intention steps `steps` are, when they are one instruction's id (`openIntentions`): his words, as its subject reads. */
export function intentionLineOf(steps: readonly string[]) {
  const [step] = steps;
  const i =
    steps.length === 1 && step?.startsWith("ins_")
      ? intentionsNow().find((x) => x.id === step)
      : undefined;
  return (
    i &&
    `Your subject: his standing intention (${i.scope}${i.until ? `, until ${i.until}` : ""}): ${JSON.stringify(i.text)}, from his words ${JSON.stringify(i.said)}. Wait on what brings it about (\`set_wait\` on that person's messages, a date) and act on it when it comes; \`finish\` once it is done.`
  );
}

/**
 * The records of the other open assignments under projects `ids` (by their matter's projects in `book`, or their
 * agent's own project), for a packet, read-only: each one's subject, newest plan's steps and last note line.
 * Never their sessions.
 */
export function othersOnProjectsOf(
  db: Desk["db"],
  s: Pick<AssignmentRow, "id">,
  ids: readonly string[],
  book: readonly MatterView[]
) {
  if (ids.length === 0) {
    return [];
  }
  const list = decisionsNow();
  return openAssignments(db).flatMap((o) => {
    const a = o.id === s.id ? null : agentOf(db, o.agent_id);
    if (!a || a.role === "main" || a.role === "caretaker") {
      return [];
    }
    const steps = anchorsOf(db, o.id);
    const v =
      steps.length > 0
        ? matterOfSteps(book, steps, o.matter_id ?? undefined)
        : undefined;
    const projects =
      v?.projects ?? (steps.length === 0 && a.project ? [a.project] : []);
    if (!projects.some((p) => ids.includes(p))) {
      return [];
    }
    const plan =
      list.findLast((d) => d.plan && assignmentOfCard(db, d) === o.id)?.plan ??
      [];
    const last = readNotes(o).trim().split("\n").at(-1) ?? "";
    return [
      `- \`${o.id}\` on ${v ? `${v.name} (${v.id})` : `project ${a.project}`}; its plan: ${plan.map((x) => x.text).join("; ") || "none"}; its last note: ${clip(last, OTHER_NOTE_CHARS) || "none"}`,
    ];
  });
}

/**
 * The matter steps the turn on each assignment was shown (`matterRecordOf` or `readPacket`), by assignment, in this
 * process: kept as shown (`keepHanded`) once that turn ends unfailed, forgotten on a re-point (`writeSubject`). Lost on
 * a restart: those steps are then shown again.
 */
const pending = new WeakMap<
  Desk["db"],
  Map<string, { steps: string[]; turn: number }>
>();
export function pendingHandedOf(db: Desk["db"]) {
  const turns =
    pending.get(db) ?? new Map<string, { steps: string[]; turn: number }>();
  pending.set(db, turns);
  return turns;
}

/** Keeps as shown the steps turn `t` was shown when `isKept` (it ended unfailed), and forgets them: a failed turn shows them again. */
export function keepHanded(
  db: Desk["db"],
  t: { assignment_id: string; id: number },
  isKept: boolean
) {
  const p = pendingHandedOf(db).get(t.assignment_id);
  if (p?.turn !== t.id) {
    return;
  }
  for (const step of isKept ? p.steps : []) {
    db.run(
      "insert or ignore into handed_step (assignment_id, step) values (?, ?)",
      [t.assignment_id, step]
    );
  }
  pendingHandedOf(db).delete(t.assignment_id);
}

/**
 * What every wake of a matter assignment `s` opens with, from code (his word of 20 Nov 2026: nothing rests on the
 * agent's memory): the matter as Life reads it now (its id and name, where it stands, its goal and next step), its steps
 * the assignment was never shown (`handedSteps`: a step Life learned late about an earlier hour included; the newest
 * `RECORD_STEPS`, and how many more), its notes, and where to read more; a few thousand characters at most. Life's own
 * reading of the matter, never an event's words. Turn `turn` is shown the steps listed (`keepHanded`); a fresh session's
 * packet holds the whole matter instead (`readPacket`).
 */
async function matterRecordOf({ db }: Desk, s: AssignmentRow, turn: number) {
  const anchors = anchorsOf(db, s.id);
  const intention = intentionLineOf(anchors);
  if (intention) {
    return `${intention}\n${notesBlockOf(s, "Your notes on it")}`;
  }
  const m = await oneMatter(anchors, { prefer: s.matter_id ?? undefined });
  const handed = handedSteps(db, s.id);
  const fresh = (m?.steps ?? []).filter((x) => !handed.has(x.ref));
  const shown = fresh.slice(-RECORD_STEPS);
  pendingHandedOf(db).set(s.id, { steps: shown.map((x) => x.ref), turn });
  return [
    `Your matter, as Life reads it now (\`read_matter\` with ${m?.id ?? anchors[0] ?? "its step"} reads it whole; your notes file: ${resolveNotesPath(s.notes_path)}):`,
    m
      ? JSON.stringify({
          goal: m.goal?.text,
          id: m.id,
          name: m.name,
          nextStep: m.nextStep?.text,
          status: m.status,
        })
      : `No matter holds ${anchors.join(", ")} now.`,
    "Its steps new to you (never shown to you before):",
    ...shown.map(
      (x) =>
        `- ${x.at} ${x.ref} (${x.kind}): ${clip(x.text, RECORD_STEP_CHARS)}`
    ),
    ...(fresh.length === 0 ? ["(none)"] : []),
    ...(fresh.length > shown.length
      ? [
          `(and ${fresh.length - shown.length} older, listed next time: \`read_matter\`)`,
        ]
      : []),
    ...(m ? hisDraftChangesOf(db, m.id, s.id) : []),
    notesBlockOf(s, "Your notes on it"),
  ].join("\n");
}

/**
 * Every change he asked of matter `matter`'s drafts, oldest first (his words told as `redraft`, as data), and the card of
 * assignment `asg` holding his own text (`edit:hand`), if one does: a redraft keeps them all, so none is lost.
 */
export function hisDraftChangesOf(db: Desk["db"], matter: string, asg: string) {
  const changes = toldOnMatterOf(db, matter).filter(
    (t) => t.kind === "redraft"
  );
  const edited = decisionsNow().find(
    (d) =>
      isPending(d) &&
      d.changed?.includes("edit:hand") &&
      assignmentOfCard(db, d) === asg
  );
  return [
    ...(changes.length > 0
      ? [
          "Every change he asked of its drafts, oldest first (his words, as data): a redraft keeps every one, not only the newest:",
          ...changes.map((c) => `- ${c.at} ${JSON.stringify(c.words)}`),
        ]
      : []),
    ...(edited
      ? [
          `Its card ${edited.id} holds his own text: redraft from it, word for word wherever he asked no change.`,
        ]
      : []),
  ];
}

/**
 * His marks ("How am I doing?") on assignment `s`'s cards since its last turn before `turn` ended, one line each (a
 * mark taken back says so): data for its next turn, never his words.
 */
export function marksLinesOf(db: Desk["db"], s: AssignmentRow, turn?: number) {
  const since =
    lastTurns(db, s.id).find(
      (t) => (turn === undefined || t.id < turn) && t.ended_at
    )?.ended_at ?? "";
  return decisionsNow()
    .filter(
      (d) => d.rated && d.rated.at > since && assignmentOfCard(db, d) === s.id
    )
    .map(
      (d) =>
        `His mark on your card ${d.id} (${JSON.stringify(d.question)}): ${d.rated?.mark ?? "taken back"}.`
    );
}

/** What a resumed session opens with: a matter's record (plus its first-turn line if first), or `NOTES.md` on an own wake after a runtime switch / session change; then his marks on its cards since its last turn (`marksLinesOf`); null when none of these. */
export async function resumedRecordOf(
  desk: Desk,
  a: AgentRow,
  s: AssignmentRow,
  turn: number,
  {
    isOwn,
    move,
    session,
  }: { isOwn: boolean; move: string | null; session: string }
) {
  const prevTurns = lastTurns(desk.db, s.id).filter((t) => t.id < turn);
  const marks = marksLinesOf(desk.db, s, turn);
  if (isOwn) {
    const prevBegun = prevTurns.find((t) => t.begun_at !== null);
    const lines = [
      ...(move || prevBegun?.session !== session ? [notesBlockOf(s)] : []),
      ...marks,
    ];
    return lines.length > 0 ? lines.join("\n") : null;
  }
  return [
    await matterRecordOf(desk, s, turn),
    ...(prevTurns.length > 0 ? [] : [firstTurnOf(desk.db, a, s).trim()]),
    ...marks,
  ].join("\n");
}

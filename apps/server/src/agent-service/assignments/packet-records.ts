import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  handedSteps,
  intentionOf,
  lastSweptEnd,
  lastTurns,
  openAssignments,
  readNotes,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { toldOnMatterOf } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { intentionsNow } from "../../memory/ledger/instructions";
import { oneMatter } from "../../memory/matters/matter-list";
import { matterOfSteps } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import { isPending } from "../../memory/owner-requests/draft-contest";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { clip } from "../../memory/units/units";
import { pendingOwnerRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { recordShownStepInputs } from "../store/turn-writes";
import { firstTurnOf } from "./first-turns";

// What a packet holds beside its own matter (the v4.1 plan): the standing intention an assignment is anchored on
// (`openIntentions`), the records of the other work under the same project (read-only, never their sessions), and the
// resumed wake record (`resumedRecordOf`, with the steps it shows handed to its turn, `handStepsTo`).

/** How much of another assignment's last note line a packet shows. */
const OTHER_NOTE_CHARS = 200;
/** A matter's record on a wake (`matterRecordOf`): its newest steps since the last turn, each step's text, and its notes, at most. */
const RECORD_STEPS = 8;
const RECORD_STEP_CHARS = 200;
const RECORD_NOTES_CHARS = 1500;

/** Assignment `s`'s notes clipped for a resumed wake (`matterRecordOf`, and a switched `isOwn` wake in `resumedRecordOf`), as data. */
const notesBlockOf = (
  s: Pick<AssignmentRow, "notes_path">,
  heading = "Your notes"
) => {
  const notes = clip(readNotes(s), RECORD_NOTES_CHARS);
  return `${heading}:\n${notes ? asDataOf("notes", notes) : "(none yet)"}`;
};

/** The standing intention steps `steps` are, when they are one instruction's id (`openIntentions`): his words, as its subject reads. */
export function intentionLineOf(intention: string | undefined) {
  const i = intention
    ? intentionsNow().find((x) => x.id === intention)
    : undefined;
  return (
    i &&
    `Your subject: his standing intention (${i.scope}${i.until ? `, until ${i.until}` : ""}): ${JSON.stringify(i.text)}, from his words ${JSON.stringify(i.said)}. Wait on what brings it about (\`set_assignment_wake_conditions\` on that person's messages, a date) and act on it when it comes; \`finish_assignment\` once it is done.`
  );
}

/**
 * The records of the other open assignments under projects `ids` (by their matter's projects in `book`), for a packet, read-only: each one's subject, newest plan's steps and last note line.
 * Never their sessions.
 */
/** Formats one sibling open assignment under `ids` as a read-only packet line, or null if unrelated. */
function otherProjectLineOf(
  db: AgentService["db"],
  o: AssignmentRow,
  ids: readonly string[],
  book: readonly MatterView[],
  planned: ReturnType<typeof agentQuestionsNow>,
  planOwners: ReadonlyMap<string, string>
) {
  const a = agentOf(db, o.agent_id);
  if (!a || a.role === "main" || a.role === "caretaker") {
    return null;
  }
  const v = o.matter_id
    ? matterOfSteps(book, [o.matter_id], o.matter_id)
    : undefined;
  if (!v?.projects.some((p) => ids.includes(p))) {
    return null;
  }
  const plan =
    planned.findLast((d) => planOwners.get(d.id) === o.id)?.plan ?? [];
  const last = readNotes(o).trim().split("\n").at(-1) ?? "";
  return `- \`${o.id}\` on ${v.name} (${v.id}); its plan: ${plan.map((x) => x.text).join("; ") || "none"}; its last note: ${clip(last, OTHER_NOTE_CHARS) || "none"}`;
}

function othersOnProjectsOf(
  db: AgentService["db"],
  s: Pick<AssignmentRow, "id">,
  ids: readonly string[],
  {
    book,
    cards,
  }: {
    book: readonly MatterView[];
    cards: ReturnType<typeof agentQuestionsNow>;
  }
) {
  if (ids.length === 0) {
    return [];
  }
  const planned = cards.filter((d) => Boolean(d.plan));
  const planOwners = requestAssignmentsOf(db, planned);
  return openAssignments(db).flatMap((o) => {
    const line =
      o.id === s.id
        ? null
        : otherProjectLineOf(db, o, ids, book, planned, planOwners);
    return line ? [line] : [];
  });
}

/** Hands matter steps `steps` to turn `turn` (`turn_input`): kept as shown once it ends unfailed (`closeTurnInTx`). */
export function handStepsTo(
  db: AgentService["db"],
  turn: number,
  steps: string[]
) {
  recordShownStepInputs(db, turn, steps, clock().toISOString());
}

/**
 * What every wake of a matter assignment `s` opens with, from code (his word of 20 Nov 2026: nothing rests on the
 * agent's memory): the matter as Life reads it now (its id and name, where it stands, its goal and next step), its steps
 * the assignment was never shown (`handedSteps`: a step Life learned late about an earlier hour included; the newest
 * `RECORD_STEPS`, and how many more), its notes, and where to read more; a few thousand characters at most. Life's own
 * reading of the matter, never an event's words. Turn `turn` is handed the steps listed (`turn_input`, kept as shown once
 * it ends unfailed); a fresh session's
 * packet holds the whole matter instead (`readAgentTurnContext`).
 */
async function matterRecordOf(
  { db }: AgentService,
  s: AssignmentRow,
  turn: number
) {
  const intention = intentionLineOf(intentionOf(db, s.id));
  if (intention) {
    return `${intention}\n${notesBlockOf(s, "Your notes on it")}`;
  }
  const m = s.matter_id
    ? await oneMatter([s.matter_id], { prefer: s.matter_id })
    : undefined;
  const handed = handedSteps(db, s.id);
  const fresh = (m?.steps ?? []).filter((x) => !handed.has(x.ref));
  const shown = fresh.slice(-RECORD_STEPS);
  handStepsTo(
    db,
    turn,
    shown.map((x) => x.ref)
  );
  return [
    `Your matter, as Life reads it now (\`read_matter\` with ${m?.id ?? s.matter_id ?? "its step"} reads it whole; your notes file: ${resolveNotesPath(s.notes_path)}):`,
    m
      ? asDataOf(
          "matter",
          JSON.stringify({
            goal: m.goal?.text,
            id: m.id,
            name: m.name,
            nextStep: m.nextStep?.text,
            status: m.status,
          })
        )
      : `No matter holds ${s.matter_id ?? "its step"} now.`,
    "Its steps new to you (never shown to you before):",
    ...(shown.length > 0
      ? [
          asDataOf(
            "matter_steps",
            shown
              .map(
                (x) =>
                  `- ${x.at} ${x.ref} (${x.kind}): ${clip(x.text, RECORD_STEP_CHARS)}`
              )
              .join("\n")
          ),
        ]
      : []),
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
export function hisDraftChangesOf(
  db: AgentService["db"],
  matter: string,
  asg: string
) {
  const changes = toldOnMatterOf(db, matter).filter(
    (t) => t.kind === "redraft"
  );
  const editedCandidates = agentQuestionsNow().filter(
    (d) => isPending(d) && d.changed?.includes("edit:hand")
  );
  const owners = requestAssignmentsOf(db, editedCandidates);
  const edited = editedCandidates.find((d) => owners.get(d.id) === asg);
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
 * His marks ("How am I doing?") on assignment `s`'s cards since its last turn before `turn` that ran to its end (`lastSweptEnd`), one line each (a
 * mark taken back says so), in one data block: data for its next turn, never his words; none, none.
 */
export function marksLinesOf(
  db: AgentService["db"],
  s: AssignmentRow,
  turn?: number,
  all = agentQuestionsNow()
) {
  const since = lastSweptEnd(db, s.id, turn) ?? "";
  const rated = all.filter((d) => Boolean(d.rated && d.rated.at > since));
  const owners = requestAssignmentsOf(db, rated);
  const lines = rated
    .filter((d) => owners.get(d.id) === s.id)
    .map(
      (d) =>
        `His mark on your card ${d.id} (${JSON.stringify(d.question)}): ${d.rated?.mark ?? "taken back"}.`
    );
  return lines.length > 0 ? [asDataOf("marks", lines.join("\n"))] : [];
}

/** What a resumed session opens with: a matter's record (plus its first-turn line if first), or `NOTES.md` on an own wake after a runtime switch / session change; then his marks on its cards since its last turn (`marksLinesOf`); null when none of these. */
export async function resumedRecordOf(
  agentService: AgentService,
  a: AgentRow,
  s: AssignmentRow,
  turn: number,
  {
    isOwn,
    move,
    session,
  }: { isOwn: boolean; move: string | null; session: string }
) {
  const prevTurns = lastTurns(agentService.db, s.id).filter((t) => t.id < turn);
  const marks = marksLinesOf(agentService.db, s, turn);
  if (isOwn) {
    const prevBegun = prevTurns.find((t) => t.begun_at !== null);
    const lines = [
      ...(move || prevBegun?.session !== session ? [notesBlockOf(s)] : []),
      ...marks,
    ];
    return lines.length > 0 ? lines.join("\n") : null;
  }
  return [
    await matterRecordOf(agentService, s, turn),
    ...(prevTurns.length > 0 ? [] : [firstTurnOf(a, s).trim()]),
    ...marks,
  ].join("\n");
}

/** A packet's card-related records from one snapshot, owned here alongside their readers. */
export const readPacketRecords = (
  db: AgentService["db"],
  s: AssignmentRow,
  {
    ids,
    book,
    turn,
  }: {
    ids: readonly string[];
    book: readonly MatterView[];
    turn?: number;
  }
): {
  marks: string[];
  others: string[];
  pending: ReturnType<typeof pendingOwnerRequestsOf>;
} => {
  const cards = agentQuestionsNow();
  return {
    marks: marksLinesOf(db, s, turn, cards),
    others: othersOnProjectsOf(db, s, ids, { book, cards }),
    pending: pendingOwnerRequestsOf(db, s, cards),
  };
};

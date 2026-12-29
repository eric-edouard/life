import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  agentWaitOf,
  handedSteps,
  intentionOf,
  lastSweptEnd,
  lastTurns,
  readWaitSchedule,
} from "../../agent-service-reads/agent-service-read";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import type { StoredWaitSchedule } from "../../agent-service-reads/reminder-schedule";
import { hasCurrentWait } from "../../agent-service-reads/requested-work";
import { toldOnMatterOf } from "../../agent-service-reads/thread-reads";
import type { AgentPower } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import {
  deletionsNow,
  hasDeletedSince,
} from "../../memory/corrections/corrections";
import {
  isCut,
  isGone,
  isObservationDeleted,
} from "../../memory/corrections/deletions";
import { hiddenSourcesLineOf } from "../../memory/corrections/hidden-sources";
import { readObservationsForRefs } from "../../memory/index/memory-reads";
import { instructionsNow } from "../../memory/matters/instructions";
import { renderMatterDocument } from "../../memory/matters/matter-document";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { oneMatter } from "../../memory/needs-owner/matter-list";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { isPending } from "../../memory/owner-requests/draft-contest";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  askerStateOf,
  isHiddenByDeletion,
  STEP_DELETED,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { lifeRefsOf } from "../../memory/refs/refs";
import { clip } from "../../memory/units/units";
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { pendingOwnerRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { recordShownStepInputs } from "../store/turn-writes";
import { cardDraftOf, cardOutcomeOf, chatContextLinesOf } from "./chat-context";
import { firstTurnOf } from "./first-turns";
import { priorAsksOf } from "./forwarded-ask";

// What a packet holds beside its own matter: the instruction an older assignment is anchored on and the resumed wake record (`resumedRecordOf`, with the steps it shows handed to its turn, `handStepsTo`).

/** A matter's record on a wake (`readMatterRecord`): its newest steps since the last turn, each step's text, and its working document, at most. */
const RECORD_STEPS = 8;
const RECORD_STEP_CHARS = 200;

/**
 * Words kept beside the memory (his starting words, an agent's own reason to wait), as a turn is told them: no deletion
 * reaches them there, so any he made since they were written (`writtenAt`) withholds them.
 */
const keptWordsOf = (words: string, writtenAt: string) =>
  hasDeletedSince(new Date(writtenAt))
    ? "(withheld: he deleted something since these words were written. Work from the records as they stand; ask him if the task is no longer clear.)"
    : words;

/** Matter `m`'s working document as a worker is told it: what each wait expects is an agent's own reason (`keptWordsOf`). */
export const workingDocumentOf = (m: MatterNow) =>
  renderMatterDocument({
    ...m,
    waits: Object.fromEntries(
      activeWaitsOfMatter(m).map(([key, { fallbackReason, ...w }]) => [
        key,
        {
          ...w,
          expects: keptWordsOf(w.expects, w.since),
          ...(fallbackReason === undefined
            ? {}
            : { fallbackReason: keptWordsOf(fallbackReason, w.since) }),
        },
      ])
    ),
  });

/** Renders the deletion-safe Matter working Markdown when a stored Matter exists; empty for direct non-Matter tasks. */
const matterWorkingDocBlockOf = (
  s: Pick<AssignmentRow, "matter_id">
): string => {
  const stored =
    typeof s.matter_id === "string" && s.matter_id.length > 0
      ? readMatterById(readMergedInto()(s.matter_id))
      : undefined;
  if (!stored) {
    return "";
  }
  const rendered = workingDocumentOf(stored);
  const body = rendered.length > 0 ? asDataOf("notes", rendered) : "(empty)";
  return `Working document:\n${body}`;
};

/** The instruction an assignment's `steps` name, when they are one instruction's id: his words, as its subject reads. */
export function intentionLineOf(
  intention: string | undefined
): string | undefined {
  const i =
    intention !== undefined && intention.length > 0
      ? instructionsNow().find((x) => x.id === intention)
      : undefined;
  if (i === undefined) {
    return undefined;
  }
  const untilSuffix =
    i.until !== undefined && i.until.length > 0 ? `, until ${i.until}` : "";
  return `Your subject: his standing intention (${i.scope}${untilSuffix}): ${JSON.stringify(i.text)}, from his words ${JSON.stringify(i.said)}. Wait on what brings it about (\`set_assignment_wake_conditions\` on that person's messages, a date) and act on it when it comes; \`finish_assignment\` once it is done.`;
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
async function readMatterRecord(
  { db }: AgentService,
  s: AssignmentRow,
  turn: number,
  cards: SubmittedRequestForOwner[],
  power?: AgentPower
) {
  const intention = intentionLineOf(intentionOf(db, s.id));
  if (intention !== undefined) {
    return intention;
  }
  const m =
    s.matter_id !== null && s.matter_id.length > 0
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
  const workingDoc = matterWorkingDocBlockOf(s);
  return [
    `Your matter, as Life reads it now (\`read_matter\` with ${m?.id ?? s.matter_id ?? "its step"} reads it whole):`,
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
    ...(power === "full" ? saidLineOf(s, m?.goal?.text) : []),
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
    ...(m && power === "full" ? hisDraftChangesOf(db, m.id, s.id, cards) : []),
    ...(workingDoc ? [workingDoc] : []),
  ].join("\n");
}

/**
 * Every change he asked of matter `matter`'s drafts, oldest first (his words told as `redraft`, as data), and the card of
 * assignment `asg` holding his own text (`edit:hand`), if one does: a redraft keeps them all, so none is lost.
 */
export function hisDraftChangesOf(
  db: AgentService["db"],
  matter: string,
  asg: string,
  all = agentQuestionsNow()
) {
  const changes = toldOnMatterOf(db, matter).filter(
    (t) => t.kind === "redraft"
  );
  const editedCandidates = all.filter(
    (d) => isPending(d) && d.changed?.includes("edit:hand") === true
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

/** Assignment `s`'s reason to wait `reason`, written by its last turn that set a wait (`keptWordsOf`). */
export const waitReasonOf = (
  db: AgentService["db"],
  s: Pick<AssignmentRow, "id" | "opened_at">,
  reason: string
) =>
  keptWordsOf(
    reason,
    db
      .query<{ started_at: string }, [string]>(
        "select started_at from turn where assignment_id = ? and outcome = 'waited' order by id desc limit 1"
      )
      .get(s.id)?.started_at ?? s.opened_at
  );

/** His starting words on a matter assignment when they differ from the matter's own goal. */
export const saidLineOf = (
  s: Pick<AssignmentRow, "matter_id" | "opened_at" | "said">,
  goalText?: string
) =>
  s.said !== null &&
  s.said.length > 0 &&
  s.matter_id !== null &&
  s.said !== goalText
    ? [
        `## His words starting this work\n${keptWordsOf(JSON.stringify(s.said), s.opened_at)}`,
      ]
    : [];

export function waitLinesOf(
  db: AgentService["db"],
  a: AgentRow,
  s: AssignmentRow,
  resuming = false,
  schedule?: StoredWaitSchedule
) {
  const held = agentWaitOf(a, s);
  if (!held || (resuming && held.isDefault)) return [];
  return [
    [
      `## Your wait${held.isDefault ? " (the default: the agent service set it, replace it with set_assignment_wake_conditions)" : ""}`,
      `Reason: ${held.isDefault ? JSON.stringify(held.reason) : waitReasonOf(db, s, JSON.stringify(held.reason))}`,
      `Until: ${held.until}`,
      ...(schedule
        ? [
            `Schedule: ${JSON.stringify(schedule.schedule)} (${schedule.zone ?? "where he is"})`,
          ]
        : []),
      `Wakes on: ${held.events.length > 0 ? JSON.stringify(held.events) : "nothing but the time"}`,
    ].join("\n"),
  ];
}

/** Attach the same active Later the phone sees, plus current draft/steering state, once per packet including on resume. */
export function readPendingTiming(
  pending: SubmittedRequestForOwner[],
  isFullPower = false
) {
  const now = clock();
  const laterUntil = pending.some((d) => d.state === "open")
    ? readLaterUntil(now)
    : undefined;
  return pending.map((d) => {
    const isHandEdited =
      d.handEditedAt !== undefined || d.changed?.includes("edit:hand") === true;
    return {
      id: d.id,
      asked: d.at,
      question: d.question,
      ...(isFullPower && d.context ? { context: d.context } : {}),
      deadline: d.deadline,
      ...(d.state === "waiting" ? { state: d.state } : {}),
      laterUntil:
        d.state === "open" ? laterUntil?.(d.id, d.deadline) : undefined,
      ...(isFullPower
        ? cardDraftOf(d)
        : isHandEdited
          ? d.handEditedAt === undefined
            ? {}
            : { editedByHand: d.handEditedAt }
          : cardDraftOf(d)),
      ...(isFullPower && d.revision !== undefined
        ? { revision: { at: d.revision.at, words: d.revision.words } }
        : {}),
      ...(d.notSent || askerStateOf(d, now) === "lapsed"
        ? cardOutcomeOf(d)
        : {}),
    };
  });
}

export const pendingCardsOf = (
  pending: ReturnType<typeof readPendingTiming>
) =>
  pending.length
    ? asDataOf("pending_cards", JSON.stringify(pending))
    : undefined;

/** Current work and outstanding decisions even after provider compaction. */
export async function resumedRecordOf(
  agentService: AgentService,
  {
    a,
    isOwn,
    power,
    s,
    turn,
  }: {
    a?: AgentRow;
    isOwn: boolean;
    move?: string | null;
    power?: AgentPower;
    s: AssignmentRow;
    session: string;
    turn: number;
  }
): Promise<string | null> {
  const prevTurns = lastTurns(agentService.db, s.id).filter((t) => t.id < turn);
  const { cards, earlier, hidden, marks, pending } = readPacketRecords(
    agentService.db,
    s,
    {
      power,
      turn,
      resuming: true,
    }
  );
  const chat = await chatContextLinesOf(agentService.db, s, cards, power);
  // A resumed provider may have compacted away a pending decision or the result of an earlier act.
  const pendingLine = pendingCardsOf(pending);
  const agent = a ?? agentOf(agentService.db, s.agent_id);
  const schedule = hasCurrentWait(agentService.db, s)
    ? readWaitSchedule(agentService.db, s.id)
    : undefined;
  const decisions = [
    ...(agent ? waitLinesOf(agentService.db, agent, s, true, schedule) : []),
    ...(power === "full" ? priorAsksOf(agentService, s) : []),
    ...(pendingLine !== undefined ? [pendingLine] : []),
    ...earlier,
  ];
  if (isOwn) {
    const lines = [...hidden, ...decisions, ...chat, ...marks];
    return lines.length > 0 ? lines.join("\n") : null;
  }
  return [
    await readMatterRecord(agentService, s, turn, cards, power),
    ...(prevTurns.length > 0 ? [] : [firstTurnOf(s).trim()]),
    ...hidden,
    ...decisions,
    ...chat,
    ...marks,
  ].join("\n");
}

export function visibleCardsOf(all: SubmittedRequestForOwner[]) {
  const deleted = deletionsNow();
  // What a card rests on, as a deletion's cascade reads it (`dependentsOf`): its step and the refs its links name.
  const restsOn = (d: SubmittedRequestForOwner) => [
    ...(d.subject === undefined ? [] : [d.subject]),
    ...lifeRefsOf(d.context ?? ""),
  ];
  const hasDeletions =
    deleted.refs.size + deleted.cuts.size + deleted.oldHashes.size > 0;
  const goneFacts = new Set(
    (hasDeletions ? readObservationsForRefs : () => [])({
      ids: all.flatMap((d) => restsOn(d).filter((r) => r.startsWith("obs_"))),
      sourceRefs: [],
      unitIds: [],
    }).flatMap((o) => (isObservationDeleted(o, deleted) ? [o.id] : []))
  );
  return (
    all
      // A card he deleted, or one resting on what he deleted (a fact read from deleted words included), is never shown
      // again, whatever became of it; so is one Life withdrew for that.
      .filter(
        (d) =>
          !(
            isHiddenByDeletion(deleted.refs, d) ||
            d.withdrawn?.why === STEP_DELETED ||
            restsOn(d).some(
              (r) => isGone(r, deleted) || isCut(r, deleted) || goneFacts.has(r)
            )
          )
      )
  );
}

/**
 * The newest settled cards (5) of `s` or on its matter, whoever asked, with what became of each
 * (`cardOutcomeOf`): his silence and a withdrawal are facts the agent weighs, never a refusal (the owner's ruling of
 * 19 Dec 2026).
 */
const earlierCardsOf = (
  db: AgentService["db"],
  s: AssignmentRow,
  all: SubmittedRequestForOwner[],
  limit: number
): string[] => {
  const matterNow = readMergedInto();
  const owners = requestAssignmentsOf(db, all);
  const now = clock();
  const lines = all
    // Settled for its asker: answered, withdrawn or lapsed (the open ones are its pending requests).
    .filter(
      (d) =>
        d.answer !== undefined ||
        d.withdrawn !== undefined ||
        askerStateOf(d, now) === "lapsed"
    )
    .filter((d) => {
      const on = s.matter_id === null ? undefined : matterNow(s.matter_id);
      return (
        owners.get(d.id) === s.id ||
        (on !== undefined &&
          (d.subject === s.matter_id ||
            (d.matter !== undefined && matterNow(d.matter) === on)))
      );
    })
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit)
    .map((d) =>
      JSON.stringify({
        asked: d.at,
        asker: d.agent,
        id: d.id,
        question: d.question,
        ...cardOutcomeOf(d),
      })
    );
  return lines.length > 0
    ? [
        `Earlier cards on this work, newest first (facts to weigh, not answers):\n${asDataOf("earlier_cards", lines.join("\n"))}`,
      ]
    : [];
};

/** The sources he hid from memory, as a fact the agent weighs (`hiddenSourcesLineOf`); none while nothing is hidden. */
export const hiddenSourcesLinesOf = (): string[] => {
  const line = hiddenSourcesLineOf();
  return line === undefined ? [] : [`## Hidden from memory\n${line}`];
};

/** A packet's card-related records from one snapshot, owned here alongside their readers. */
export const readPacketRecords = (
  db: AgentService["db"],
  s: AssignmentRow,
  {
    power,
    turn,
    resuming = false,
  }: { power?: AgentPower; turn?: number; resuming?: boolean } = {}
): {
  cards: SubmittedRequestForOwner[];
  earlier: string[];
  hidden: string[];
  marks: string[];
  pending: ReturnType<typeof readPendingTiming>;
} => {
  const cards = visibleCardsOf(agentQuestionsNow());
  return {
    cards,
    earlier: earlierCardsOf(db, s, cards, resuming ? 1 : 5),
    hidden: hiddenSourcesLinesOf(),
    marks: marksLinesOf(db, s, turn, cards),
    pending: readPendingTiming(
      pendingOwnerRequestsOf(db, s, cards),
      power === "full"
    ),
  };
};

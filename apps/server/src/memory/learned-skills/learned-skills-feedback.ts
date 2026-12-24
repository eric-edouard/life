import { DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import type { LearnedSkillScope } from "../../records/learned-skill";
import { titleOfMatter } from "../../records/matter-event";
import type { StoredDraft } from "../asks/draft";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone, sourceRefOf } from "../corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../corrections/hidden-sources";
import { instructionsNow } from "../matters/instructions";
import {
  readLatestChangedMatters,
  readMattersByIds,
} from "../matters/matter-index-reads";
import {
  readRequestClosureEvents,
  readSubmittedRequestEventsSinceSeq,
} from "../owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { isOwnerComposedMessage } from "../owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  draftReplyOutcomeOf,
  foldSubmittedRequestEvent,
  isDroppedOf,
} from "../owner-requests/submitted-request-state";
import type { ProjectedLearnedSkill } from "../reads/learned-skills";

// Read-only bounded feedback collector for nightly situational skill learning.
// No writes, no backfill: reads only new owner feedback since the last successful cursor (or bounded nightly window).

export interface LearnedSkillsCursor {
  lastFeedbackAt?: string;
  lastInputDigest?: string;
  lastRequestEpoch?: string;
  lastRequestSeq?: number;
  lastRunAt?: string;
}

export interface FeedbackItem {
  at: string;
  kind:
    | "card-answer"
    | "card-hand-edit"
    | "card-rating"
    | "card-revision"
    | "card-withdrawn"
    | "correction"
    | "matter-feedback";
  ref: string;
  scope?: LearnedSkillScope;
  source?: string;
  summary: Record<string, unknown>;
}

export interface CollectedFeedbackBatch {
  allowedRefs: Set<string>;
  feedback: FeedbackItem[];
  inputDigest: string;
  instructions: {
    at: string;
    id: string;
    isNew: boolean;
    scope?: string;
    text: string;
  }[];
  newestFeedbackAt?: string;
  nextRequestEpoch: string;
  nextRequestSeq: number;
  refSources: Map<string, string[]>;
}

/** Max lookback on a fresh cursor (never backfills years of history). */
const MAX_INITIAL_LOOKBACK_MS = 7 * DAY;
/** Upper bound on feedback items sent in one nightly call. */
const MAX_FEEDBACK_ITEMS = 40;
/** Upper bound on cards expanded from the request store per nightly call. */
const MAX_CARDS = 30;
/** Upper bound on recently changed matters inspected per nightly call. */
const MAX_MATTERS = 60;
/** Upper bound on active explicit instructions shown as read-only context. */
const MAX_INSTRUCTIONS = 60;

const FEEDBACK_EVENT_KINDS = new Set([
  "answer-withdrawn",
  "answered",
  "draft-edited",
  "rated",
  "revision-asked",
  "withdrawn",
]);

const draftTextOf = (draft?: StoredDraft) => {
  if (!draft) {
    return undefined;
  }
  const bubbles = draft.bubbles?.filter((b) => b.length > 0);
  return {
    ...(bubbles && bubbles.length > 0 ? { bubbles } : {}),
    ...(draft.subject !== undefined && draft.subject !== ""
      ? { subject: draft.subject }
      : {}),
    text: draft.text,
    to: draft.to,
  };
};

const cardScopeOf = (
  card: Omit<SubmittedRequestForOwner, "state">
): LearnedSkillScope | undefined => {
  const scope: LearnedSkillScope = {};
  if (card.draft?.channel !== undefined && card.draft.channel !== "") {
    scope.channel = card.draft.channel;
  }
  if (card.draft?.chat !== undefined && card.draft.chat !== "") {
    scope.chat = card.draft.chat;
  }
  if (card.project !== undefined && card.project !== "") {
    scope.project = card.project;
  }
  return Object.keys(scope).length > 0 ? scope : undefined;
};

const isCardDeleted = (
  card: Omit<SubmittedRequestForOwner, "state">,
  deletions: Deletions
): boolean =>
  isGone(card.id, deletions) ||
  (card.subject !== undefined && isGone(card.subject, deletions)) ||
  (card.matter !== undefined && isGone(card.matter, deletions));

/** Collects feedback items from submitted-request events touched strictly after `cursorMs`. */
function collectCardFeedback(
  cursor: LearnedSkillsCursor,
  cursorMs: number,
  deletions: Deletions,
  hiddenSources: readonly string[]
): {
  items: FeedbackItem[];
  nextEpoch: string;
  nextSeq: number;
} {
  const since = readSubmittedRequestEventsSinceSeq(
    cursor.lastRequestSeq ?? 0,
    cursor.lastRequestEpoch ?? "",
    CARD_FOLD
  );
  const touched = new Map<string, string>();
  for (const row of since.rows) {
    if (!FEEDBACK_EVENT_KINDS.has(row.kind)) {
      continue;
    }
    const atMs = Date.parse(row.at);
    if (Number.isNaN(atMs) || atMs <= cursorMs) {
      continue;
    }
    const prev = touched.get(row.id);
    if (prev === undefined || atMs > Date.parse(prev)) {
      touched.set(row.id, row.at);
    }
  }
  const cardIds = [...touched.entries()]
    .toSorted((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, MAX_CARDS)
    .map(([id]) => id);
  if (cardIds.length === 0) {
    return {
      items: [],
      nextEpoch: since.epoch,
      nextSeq: since.lastSeq,
    };
  }
  const { rows } = readRequestClosureEvents(cardIds, CARD_FOLD);
  const folded = new Map<string, Omit<SubmittedRequestForOwner, "state">>();
  for (const row of rows) {
    foldSubmittedRequestEvent(folded, row);
  }
  const items: FeedbackItem[] = [];
  for (const id of cardIds) {
    const card = folded.get(id);
    if (
      !card ||
      isOwnerComposedMessage(card) ||
      isCardDeleted(card, deletions)
    ) {
      continue;
    }
    const channel = card.draft?.channel;
    if (isSourceHidden(channel, hiddenSources)) {
      continue;
    }
    const scope = cardScopeOf(card);
    // 1. Hand-edited draft: preserve BOTH original agentDraft and owner's edited draft!
    if (
      card.handEditedAt !== undefined &&
      card.handEditedAt !== "" &&
      Date.parse(card.handEditedAt) > cursorMs &&
      card.draft &&
      card.agentDraft
    ) {
      items.push({
        at: card.handEditedAt,
        kind: "card-hand-edit",
        ref: card.id,
        ...(scope ? { scope } : {}),
        ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
        summary: {
          ...(card.bubblesByOwner
            ? { bubblesByOwner: card.bubblesByOwner }
            : {}),
          handEditedDraft: draftTextOf(card.draft),
          originalDraft: draftTextOf(card.agentDraft),
          question: card.question,
          title: card.title,
        },
      });
    }
    // 2. Draft revision ask ("Change something…")
    if (card.revision && Date.parse(card.revision.at) > cursorMs) {
      items.push({
        at: card.revision.at,
        kind: "card-revision",
        ref: card.id,
        ...(scope ? { scope } : {}),
        ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
        summary: {
          ...(card.draft ? { draft: draftTextOf(card.draft) } : {}),
          question: card.question,
          revisionWords: card.revision.words,
          title: card.title,
        },
      });
    }
    // 3. Explicit card rating ("How am I doing?")
    if (
      card.rated &&
      card.rated.mark !== null &&
      Date.parse(card.rated.at) > cursorMs
    ) {
      items.push({
        at: card.rated.at,
        kind: "card-rating",
        ref: card.id,
        ...(scope ? { scope } : {}),
        ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
        summary: {
          mark: card.rated.mark,
          question: card.question,
          title: card.title,
        },
      });
    }
    // 4. Owner answer with note, discard, no-reply-needed, drop, or undone answer
    if (card.answer && Date.parse(card.answer.at) > cursorMs) {
      const draftOutcome = draftReplyOutcomeOf(card);
      const dropped = isDroppedOf(card);
      const hasNote = card.answer.note !== undefined && card.answer.note !== "";
      if (hasNote || draftOutcome !== undefined || dropped) {
        items.push({
          at: card.answer.at,
          kind: "card-answer",
          ref: card.id,
          ...(scope ? { scope } : {}),
          ...(channel !== undefined && channel !== ""
            ? { source: channel }
            : {}),
          summary: {
            ...(draftOutcome !== undefined ? { draftOutcome } : {}),
            ...(dropped ? { dropped: true } : {}),
            ...(hasNote ? { note: card.answer.note } : {}),
            options: card.answer.options,
            question: card.question,
            title: card.title,
          },
        });
      }
    }
    // 5. Owner withdrew an agent's card
    if (
      card.withdrawn?.byOwner === true &&
      Date.parse(card.withdrawn.at) > cursorMs
    ) {
      items.push({
        at: card.withdrawn.at,
        kind: "card-withdrawn",
        ref: card.id,
        ...(scope ? { scope } : {}),
        ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
        summary: {
          question: card.question,
          title: card.title,
          why: card.withdrawn.why,
        },
      });
    }
  }
  return {
    items,
    nextEpoch: since.epoch,
    nextSeq: since.lastSeq,
  };
}

/** Collects recent matter feedback (useful/not_useful, dismiss, reopen, ownerNotes) after `cursorMs`. */
function collectMatterFeedback(
  cursorMs: number,
  deletions: Deletions,
  hiddenSources: readonly string[]
): FeedbackItem[] {
  const latest = readLatestChangedMatters(MAX_MATTERS, deletions) ?? [];
  const recentIds = latest
    .filter((m) => Date.parse(m.changedAt) > cursorMs)
    .map((m) => m.id);
  if (recentIds.length === 0) {
    return [];
  }
  const matters = readMattersByIds(recentIds, deletions) ?? [];
  const items: FeedbackItem[] = [];
  for (const m of matters) {
    const channel = m.primary.channel;
    if (isSourceHidden(channel, hiddenSources)) {
      continue;
    }
    const newNotes = (m.ownerNotes ?? []).filter(
      (n) => Date.parse(n.at) > cursorMs
    );
    const dismissedNew =
      m.dismissedAt !== undefined && Date.parse(m.dismissedAt) > cursorMs;
    const reopenedNew =
      m.reopenedAt !== undefined && Date.parse(m.reopenedAt) > cursorMs;
    const feedbackNew =
      m.feedback !== undefined &&
      m.feedback !== null &&
      Date.parse(m.lastEventAt) > cursorMs;
    if (!(newNotes.length > 0 || dismissedNew || reopenedNew || feedbackNew)) {
      continue;
    }
    const scope: LearnedSkillScope = {
      ...(channel !== undefined && channel !== "" ? { channel } : {}),
      ...(m.people.length === 1 ? { person: m.people[0] } : {}),
      ...(m.projects.length === 1 ? { project: m.projects[0] } : {}),
    };
    const at = [
      m.dismissedAt,
      m.reopenedAt,
      ...newNotes.map((n) => n.at),
      feedbackNew ? m.lastEventAt : undefined,
    ]
      .filter((x): x is string => x !== undefined && Date.parse(x) > cursorMs)
      .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0];
    if (at === undefined || at === "") {
      continue;
    }
    items.push({
      at,
      kind: "matter-feedback",
      ref: m.id,
      ...(Object.keys(scope).length > 0 ? { scope } : {}),
      ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
      summary: {
        ...(dismissedNew ? { dismissed: true } : {}),
        ...(feedbackNew ? { feedback: m.feedback } : {}),
        goal: m.goal,
        ...(newNotes.length > 0
          ? { ownerNotes: newNotes.map((n) => n.text) }
          : {}),
        ...(reopenedNew ? { reopened: true } : {}),
        title: titleOfMatter(m),
      },
    });
  }
  return items;
}

/** Collects recent non-deleted owner corrections after `cursorMs`, excluding deleted refs. */
function collectCorrectionFeedback(
  cursorMs: number,
  deletions: Deletions
): FeedbackItem[] {
  const items: FeedbackItem[] = [];
  for (const c of readCorrections()) {
    if (c.kind === "deleted") {
      continue;
    }
    const atMs = Date.parse(c.at);
    if (Number.isNaN(atMs) || atMs <= cursorMs) {
      continue;
    }
    const refs =
      "observations" in c && Array.isArray(c.observations)
        ? c.observations
        : [];
    if (refs.some((r) => isGone(r, deletions) || isCut(r, deletions))) {
      continue;
    }
    const note = "note" in c && typeof c.note === "string" ? c.note : undefined;
    if (note === undefined || note === "") {
      continue;
    }
    const primaryRef = refs[0] ?? `correction:${c.at}`;
    const resolvedRef = sourceRefOf(undefined, primaryRef);
    items.push({
      at: c.at,
      kind: "correction",
      ref: resolvedRef !== "" ? resolvedRef : primaryRef,
      summary: {
        kind: c.kind,
        note,
        ...(refs.length > 0 ? { observations: refs } : {}),
      },
    });
  }
  return items;
}

/**
 * Bounded, read-only collection of new feedback since `cursor` (or bounded nightly `since` window on a fresh cursor).
 * Excludes deleted and hidden-source evidence.
 */
export function collectLearnedSkillFeedback(opts: {
  cursor: LearnedSkillsCursor;
  deletions?: Deletions;
  existing: readonly ProjectedLearnedSkill[];
  hiddenSources?: readonly string[];
  now: Date;
  since?: string;
}): CollectedFeedbackBatch {
  const deletions = opts.deletions ?? deletionsNow();
  const hiddenSources = opts.hiddenSources ?? hiddenSourcesNow();
  const fallbackMs = Math.max(
    opts.now.getTime() - MAX_INITIAL_LOOKBACK_MS,
    opts.since !== undefined && opts.since !== ""
      ? Date.parse(opts.since)
      : opts.now.getTime() - MAX_INITIAL_LOOKBACK_MS
  );
  const cursorMs =
    opts.cursor.lastFeedbackAt !== undefined &&
    opts.cursor.lastFeedbackAt !== ""
      ? Date.parse(opts.cursor.lastFeedbackAt)
      : fallbackMs;

  const cards = collectCardFeedback(
    opts.cursor,
    cursorMs,
    deletions,
    hiddenSources
  );
  const matters = collectMatterFeedback(cursorMs, deletions, hiddenSources);
  const corrections = collectCorrectionFeedback(cursorMs, deletions);

  const feedback = [...cards.items, ...matters, ...corrections]
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-MAX_FEEDBACK_ITEMS);

  const activeInstructions = instructionsNow(opts.now)
    .slice(-MAX_INSTRUCTIONS)
    .map((ins) => ({
      at: ins.at,
      id: ins.id,
      isNew: Date.parse(ins.at) > cursorMs,
      ...(ins.scope ? { scope: ins.scope } : {}),
      text: ins.text,
    }));

  const hasActiveSkill = opts.existing.some((s) => s.status === "active");
  const hasNewInstructionReversalCandidate =
    hasActiveSkill && activeInstructions.some((i) => i.isNew);

  const allowedRefs = new Set<string>([
    ...feedback.map((f) => f.ref),
    ...activeInstructions.map((i) => i.id),
  ]);
  const refSources = new Map<string, string[]>();
  for (const item of feedback) {
    if (item.source !== undefined && item.source !== "") {
      const list = refSources.get(item.ref) ?? [];
      if (!list.includes(item.source)) {
        list.push(item.source);
      }
      refSources.set(item.ref, list);
    }
  }

  const newestTimes = [
    ...feedback.map((f) => f.at),
    ...(hasNewInstructionReversalCandidate
      ? activeInstructions.filter((i) => i.isNew).map((i) => i.at)
      : []),
  ];
  const newestFeedbackAt = newestTimes.toSorted(
    (a, b) => Date.parse(b) - Date.parse(a)
  )[0];

  const inputDigest = digest(
    "sha256",
    JSON.stringify({
      existing: opts.existing.map((s) => ({
        at: s.at,
        id: s.id,
        ownerEdited: s.ownerEdited,
        status: s.status,
      })),
      feedback,
      instructions: activeInstructions.map((i) => ({
        at: i.at,
        id: i.id,
        isNew: i.isNew,
      })),
    }),
    16
  );

  return {
    allowedRefs,
    feedback,
    inputDigest,
    instructions: activeInstructions,
    newestFeedbackAt,
    nextRequestEpoch: cards.nextEpoch,
    nextRequestSeq: cards.nextSeq,
    refSources,
  };
}

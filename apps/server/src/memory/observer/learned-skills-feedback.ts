import { DAY, SECOND } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SourceName } from "../../core/source-name";
import type { Correction } from "../../records/correction";
import { RETIRED_MATTER_CORRECTION_KINDS } from "../../records/correction";
import type { LearnedSkillScope } from "../../records/learned-skill";
import type { MatterNow } from "../../records/matter-event";
import { titleOfMatter } from "../../records/matter-event";
import type { SourceEvent } from "../../records/source";
import type { StoredDraft } from "../asks/draft";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { deletionsOf, messageRefOf } from "../corrections/deletions";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { instructionsNow } from "../matters/instructions";
import type { AcceptedMatterEvent } from "../matters/matter-events";
import {
  readLatestChangedMatters,
  readMatterWithEvents,
} from "../matters/matter-index-reads";
import { readSentRefsOf } from "../owner-requests/owner-request-after-answer";
import {
  readAgentCardIdsTouchedSince,
  readRequestClosureEvents,
} from "../owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  cardActsOf,
  draftReplyOutcomeOf,
  foldSubmittedRequestEvent,
  isDroppedOf,
} from "../owner-requests/submitted-request-state";
import type { ProjectedLearnedSkill } from "../reads/learned-skills";
import {
  canonicalSkillRefOf,
  resolveSkillEvidenceBatch,
} from "../reads/learned-skills";
import { readySources, tables } from "../units/sources";

// Read-only bounded feedback collector for nightly situational skill learning.
// No writes, no backfill: reads only new owner feedback since the last successful cursor (or bounded nightly window).

export interface LearnedSkillsCursor {
  lastFeedbackAt?: string;
  lastInputDigest?: string;
  lastRunAt?: string;
}

export interface FeedbackItem {
  at: string;
  kind:
    | "card-answer"
    | "card-draft-sent-after-change"
    | "card-hand-edit"
    | "card-own-words"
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

export interface FeedbackProvenance {
  refs: string[];
  sources: string[];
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
  /** Earlier draft feedback of the last two weeks, shown so a preference can be seen to recur: context, never new. */
  recentDrafts: FeedbackItem[];
  refProvenance: Map<string, FeedbackProvenance>;
  refSources: Map<string, string[]>;
}

interface CollectedEntry {
  item: FeedbackItem;
  provenance: FeedbackProvenance;
}

/** Max lookback on a fresh cursor (never backfills years of history). */
const MAX_INITIAL_LOOKBACK_MS = 7 * DAY;
/** Upper bound on feedback items sent in one nightly call. */
const MAX_FEEDBACK_ITEMS = 40;
/** Upper bound on cards folded from the request store per read: local work, only their items reach the model. */
const MAX_CARDS = 300;
/** How far back earlier draft feedback is shown beside new draft feedback. */
const RECENT_DRAFTS_MS = 14 * DAY;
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
  "sent",
  "withdrawn",
]);

/** The feedback that shows how he words a message, against what Life drafted. */
const DRAFT_KINDS = new Set<FeedbackItem["kind"]>([
  "card-draft-sent-after-change",
  "card-hand-edit",
  "card-own-words",
  "card-revision",
]);

type FoldedCard = Omit<SubmittedRequestForOwner, "state">;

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

interface CardEvidence {
  card: FoldedCard;
  earlier: FoldedCard[];
  own?: SourceEvent;
}

const cardScopeOf = (card: FoldedCard): LearnedSkillScope | undefined => {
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

/** The drafts `card`'s own took the place of, oldest first: each `revises` followed back. */
const earlierCardsOf = (
  card: FoldedCard,
  folded: ReadonlyMap<string, FoldedCard>
): FoldedCard[] => {
  const earlier: FoldedCard[] = [];
  const seen = new Set([card.id]);
  let previous = card.revises;
  while (previous !== undefined && !seen.has(previous)) {
    seen.add(previous);
    const found = folded.get(previous);
    if (!found) {
      break;
    }
    earlier.unshift(found);
    previous = found.revises;
  }
  return earlier;
};

/**
 * The one message of his that withdrew `card` (`answeredInChatAt`), read again from its source with what he deleted
 * left out. None for mail, a source that can't be read, or an instant holding no message of his or several.
 */
const readOwnMessage = (card: FoldedCard): SourceEvent | undefined => {
  const at = card.withdrawn?.answeredInChatAt;
  const { channel, chat, text } = card.draft ?? {};
  // A file or a reaction alone has no wording to set beside his.
  if (
    at === undefined ||
    channel === undefined ||
    chat === undefined ||
    text === undefined
  ) {
    return undefined;
  }
  const instant = Date.parse(at);
  try {
    const source = readySources().find((s) => s.name === channel);
    const read = tables().CHATS[channel];
    const keys = new Set(source?.send?.keysOf?.(chat) ?? [chat]);
    const his = (
      read?.(new Date(instant), new Date(instant + SECOND)) ?? []
    ).filter(
      (e) =>
        e.fromMe &&
        !e.isReaction &&
        e.deleted !== true &&
        keys.has(e.chat) &&
        Date.parse(e.at) === instant
    );
    // One message can be filed under two of its chat's keys.
    const isOne = new Set(his.map((e) => e.id)).size === 1;
    return isOne && his[0]?.text.trim() !== "" ? his[0] : undefined;
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, source: channel });
    return undefined;
  }
};

const cardItemsOf = (
  { card, earlier, own }: CardEvidence,
  cursorMs: number,
  source: string | undefined
): FeedbackItem[] => {
  const items: FeedbackItem[] = [];
  const scope = cardScopeOf(card);
  const meta = {
    ref: card.id,
    ...(scope ? { scope } : {}),
    ...(source !== undefined && source !== "" ? { source } : {}),
  };
  // 1. Hand-edited draft: preserve BOTH original agentDraft and owner's edited draft! One made before the card was
  // asked came with a remainder's words (`remainderLinesOf`): the card it is left of tells it.
  if (
    card.handEditedAt !== undefined &&
    card.handEditedAt !== "" &&
    Date.parse(card.handEditedAt) > cursorMs &&
    Date.parse(card.handEditedAt) >= Date.parse(card.at) &&
    card.draft &&
    card.agentDraft
  ) {
    items.push({
      ...meta,
      at: card.handEditedAt,
      kind: "card-hand-edit",
      summary: {
        ...(card.bubblesByOwner ? { bubblesByOwner: card.bubblesByOwner } : {}),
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
      ...meta,
      at: card.revision.at,
      kind: "card-revision",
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
      ...meta,
      at: card.rated.at,
      kind: "card-rating",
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
        ...meta,
        at: card.answer.at,
        kind: "card-answer",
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
      ...meta,
      at: card.withdrawn.at,
      kind: "card-withdrawn",
      summary: {
        question: card.question,
        title: card.title,
        why: card.withdrawn.why,
      },
    });
  }
  // 6. A draft he sent once it had been changed: what he turned down, and what went.
  const sentAt = cardActsOf(card).find((a) => a.act === "sent")?.at;
  const sent = draftTextOf(card.draft);
  const turnedDown = earlier.flatMap((e) => {
    const draft = draftTextOf(e.draft);
    return draft?.text !== undefined && draft.text !== sent?.text
      ? [draft]
      : [];
  });
  if (
    sentAt !== undefined &&
    Date.parse(sentAt) > cursorMs &&
    sent?.text !== undefined &&
    turnedDown.length > 0
  ) {
    items.push({
      ...meta,
      at: sentAt,
      kind: "card-draft-sent-after-change",
      summary: {
        earlierDrafts: turnedDown,
        question: card.question,
        sentDraft: sent,
        title: card.title,
      },
    });
  }
  // 7. He wrote in the chat himself while the draft waited
  if (own && card.withdrawn && Date.parse(card.withdrawn.at) > cursorMs) {
    items.push({
      ...meta,
      at: card.withdrawn.at,
      kind: "card-own-words",
      summary: {
        draftedAt: card.at,
        originalDraft: draftTextOf(card.draft),
        ownWords: own.text,
        question: card.question,
        title: card.title,
        wroteAt: own.at,
      },
    });
  }
  return items;
};

/** The cards `ids` with every draft they took the place of. */
const readCardsWithEarlier = (ids: readonly string[]) => {
  const folded = new Map<string, FoldedCard>();
  const asked = new Set<string>();
  let missing = [...ids];
  while (missing.length > 0) {
    // A card's closure can bring back one folded by an earlier round: its lines are folded once.
    const known = new Set(folded.keys());
    for (const row of readRequestClosureEvents(missing, CARD_FOLD).rows) {
      if (!known.has(row.id)) {
        foldSubmittedRequestEvent(folded, row);
      }
    }
    for (const id of missing) {
      asked.add(id);
    }
    missing = [...folded.values()].flatMap((c) =>
      c.revises !== undefined && !folded.has(c.revises) && !asked.has(c.revises)
        ? [c.revises]
        : []
    );
  }
  return folded;
};

/** What he did with agents' cards strictly after `cursorMs`, each item with the evidence it rests on. */
function collectCardFeedback(
  cursorMs: number,
  deletions: Deletions,
  hiddenSources: readonly string[]
): CollectedEntry[] {
  const cardIds = readAgentCardIdsTouchedSince(
    new Date(cursorMs),
    FEEDBACK_EVENT_KINDS,
    CARD_FOLD
  ).slice(0, MAX_CARDS);
  if (cardIds.length === 0) {
    return [];
  }
  const folded = readCardsWithEarlier(cardIds);
  const candidates = cardIds.flatMap((id): CardEvidence[] => {
    const card = folded.get(id);
    return card && readSentRefsOf(card).isTraced
      ? [
          {
            card,
            earlier: earlierCardsOf(card, folded),
            own: readOwnMessage(card),
          },
        ]
      : [];
  });
  const resolved = resolveSkillEvidenceBatch(
    candidates.map(({ card, earlier, own }) => ({
      refs: [
        card.id,
        ...earlier.map((e) => e.id),
        ...(own ? [messageRefOf(own.source, own.id)] : []),
      ],
    })),
    deletions,
    hiddenSources,
    { cards: folded }
  );
  return candidates.flatMap((candidate, i): CollectedEntry[] => {
    const evidence = resolved[i];
    if (!evidence || evidence.deleted || evidence.hidden) {
      return [];
    }
    const source = candidate.card.draft?.channel ?? evidence.sources[0];
    const provenance: FeedbackProvenance = {
      refs: evidence.refs,
      sources: evidence.sources,
    };
    return cardItemsOf(candidate, cursorMs, source).map((item) => ({
      item,
      provenance,
    }));
  });
}

const matterFeedbackEventIdsOf = (
  events: readonly AcceptedMatterEvent[],
  flags: {
    dismissedNew: boolean;
    feedbackNew: boolean;
    newNoteIds: readonly string[];
    reopenedNew: boolean;
  }
): string[] => {
  const ids = new Set<string>(flags.newNoteIds);
  const opened = events.find((e) => e.kind === "opened");
  if (opened) {
    ids.add(opened.id);
  }
  if (flags.reopenedNew) {
    const reopened = events.findLast((e) => e.kind === "reopened");
    if (reopened) {
      ids.add(reopened.id);
    }
  }
  if (flags.dismissedNew || flags.feedbackNew) {
    for (const e of events
      .filter((ev) => ev.kind === "control" && ev.by === "owner")
      .slice(-2)) {
      ids.add(e.id);
    }
  }
  return [...ids];
};

/** Collects recent matter feedback (useful/not_useful, dismiss, reopen, ownerNotes) after `cursorMs`. */
function collectMatterFeedback(
  cursorMs: number,
  deletions: Deletions,
  hiddenSources: readonly string[]
): CollectedEntry[] {
  const latest = readLatestChangedMatters(MAX_MATTERS, deletions) ?? [];
  const recentIds = latest
    .filter((m) => Date.parse(m.changedAt) > cursorMs)
    .map((m) => m.id);
  if (recentIds.length === 0) {
    return [];
  }
  const knownMatters = new Map<
    string,
    { events: readonly AcceptedMatterEvent[]; now: MatterNow }
  >();
  const candidates: {
    at: string;
    dismissedNew: boolean;
    eventIds: string[];
    feedbackNew: boolean;
    matter: MatterNow;
    newNotes: { at: string; id: string; text: string }[];
    reopenedNew: boolean;
  }[] = [];

  for (const id of recentIds) {
    const loaded = readMatterWithEvents(id, deletions);
    if (!loaded || loaded.now.mergedInto !== undefined) {
      continue;
    }
    const m = loaded.now;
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
    knownMatters.set(m.id, loaded);
    candidates.push({
      at,
      dismissedNew,
      eventIds: matterFeedbackEventIdsOf(loaded.events, {
        dismissedNew,
        feedbackNew,
        newNoteIds: newNotes.map((n) => n.id),
        reopenedNew,
      }),
      feedbackNew,
      matter: m,
      newNotes,
      reopenedNew,
    });
  }
  if (candidates.length === 0) {
    return [];
  }
  const resolved = resolveSkillEvidenceBatch(
    candidates.map((c) => ({ refs: [c.matter.id, ...c.eventIds] })),
    deletions,
    hiddenSources,
    { matters: knownMatters }
  );
  const entries: CollectedEntry[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const evidence = resolved[i];
    if (!c || !evidence || evidence.deleted || evidence.hidden) {
      continue;
    }
    const m = c.matter;
    const channel = m.primary.channel ?? evidence.sources[0];
    const scope: LearnedSkillScope = {
      ...(channel !== undefined && channel !== "" ? { channel } : {}),
      ...(m.people.length === 1 ? { person: m.people[0] } : {}),
      ...(m.projects.length === 1 ? { project: m.projects[0] } : {}),
    };
    entries.push({
      item: {
        at: c.at,
        kind: "matter-feedback",
        ref: m.id,
        ...(Object.keys(scope).length > 0 ? { scope } : {}),
        ...(channel !== undefined && channel !== "" ? { source: channel } : {}),
        summary: {
          ...(c.dismissedNew ? { dismissed: true } : {}),
          ...(c.feedbackNew ? { feedback: m.feedback } : {}),
          goal: m.goal,
          ...(c.newNotes.length > 0
            ? { ownerNotes: c.newNotes.map((n) => n.text) }
            : {}),
          ...(c.reopenedNew ? { reopened: true } : {}),
          title: titleOfMatter(m),
        },
      },
      provenance: { refs: evidence.refs, sources: evidence.sources },
    });
  }
  return entries;
}

const correctionDirectEvidenceOf = (
  c: Correction
): { observations: string[]; refs: string[]; sources: string[] } => {
  const observations =
    "observations" in c && Array.isArray(c.observations) ? c.observations : [];
  const refs = new Set<string>(observations);
  const sources = new Set<string>();
  if ("units" in c && Array.isArray(c.units)) {
    for (const u of c.units) {
      refs.add(u);
    }
  }
  if ("ref" in c && typeof c.ref === "string" && c.ref !== "") {
    refs.add(c.ref);
  }
  if ("matter" in c && typeof c.matter === "string" && c.matter !== "") {
    refs.add(c.matter);
  }
  if (
    "matterEventId" in c &&
    typeof c.matterEventId === "string" &&
    c.matterEventId !== ""
  ) {
    refs.add(c.matterEventId);
  }
  if ("step" in c && typeof c.step === "string" && c.step !== "") {
    refs.add(c.step);
  }
  if ("steps" in c && Array.isArray(c.steps)) {
    for (const s of c.steps) {
      refs.add(s);
    }
  }
  if (
    c.kind === "move-ended" &&
    c.said?.channel !== undefined &&
    c.said.channel !== null &&
    c.said.channel !== ""
  ) {
    sources.add(c.said.channel);
  }
  if (c.kind === "this-is" && c.inConversation !== undefined) {
    const channel = c.inConversation.split("|")[0];
    if (channel !== undefined && SourceName.safeParse(channel).success) {
      sources.add(channel);
    }
  }
  return { observations, refs: [...refs], sources: [...sources] };
};

const isDeletionCorrection = (c: Correction): boolean => {
  const d = deletionsOf([c]);
  return d.refs.size > 0 || d.cuts.size > 0;
};

/** Collects recent non-deleted owner corrections after `cursorMs`, excluding deleted/cut and hidden-source refs. */
function collectCorrectionFeedback(
  cursorMs: number,
  deletions: Deletions,
  hiddenSources: readonly string[]
): CollectedEntry[] {
  const candidates: {
    correction: Correction;
    direct: ReturnType<typeof correctionDirectEvidenceOf>;
    note: string;
    primaryRef: string;
  }[] = [];
  for (const c of readCorrections()) {
    if (
      isDeletionCorrection(c) ||
      RETIRED_MATTER_CORRECTION_KINDS.has(c.kind)
    ) {
      continue;
    }
    const atMs = Date.parse(c.at);
    if (Number.isNaN(atMs) || atMs <= cursorMs) {
      continue;
    }
    const note = "note" in c && typeof c.note === "string" ? c.note : undefined;
    if (note === undefined || note === "") {
      continue;
    }
    const direct = correctionDirectEvidenceOf(c);
    const firstRef = direct.refs[0] ?? `correction:${c.at}`;
    const canonical = canonicalSkillRefOf(firstRef);
    const primaryRef = canonical !== "" ? canonical : firstRef;
    candidates.push({ correction: c, direct, note, primaryRef });
  }
  if (candidates.length === 0) {
    return [];
  }
  const resolved = resolveSkillEvidenceBatch(
    candidates.map((c) => ({
      refs: [c.primaryRef, ...c.direct.refs],
      sources: c.direct.sources,
    })),
    deletions,
    hiddenSources
  );
  const entries: CollectedEntry[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const evidence = resolved[i];
    if (!c || !evidence || evidence.deleted || evidence.hidden) {
      continue;
    }
    const source = evidence.sources[0];
    entries.push({
      item: {
        at: c.correction.at,
        kind: "correction",
        ref: c.primaryRef,
        ...(source !== undefined && source !== "" ? { source } : {}),
        summary: {
          kind: c.correction.kind,
          note: c.note,
          ...(c.direct.observations.length > 0
            ? { observations: c.direct.observations }
            : {}),
        },
      },
      provenance: {
        refs: [...new Set([c.primaryRef, ...evidence.refs])],
        sources: evidence.sources,
      },
    });
  }
  return entries;
}

/**
 * Bounded, read-only collection of new feedback since `cursor` (or bounded nightly `since` window on a fresh cursor).
 * Excludes deleted and hidden-source evidence while preserving full underlying refs and sources for each item.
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

  const cards = collectCardFeedback(cursorMs, deletions, hiddenSources);
  const matters = collectMatterFeedback(cursorMs, deletions, hiddenSources);
  const corrections = collectCorrectionFeedback(
    cursorMs,
    deletions,
    hiddenSources
  );

  const selectedEntries = [...cards, ...matters, ...corrections]
    .toSorted((a, b) => Date.parse(a.item.at) - Date.parse(b.item.at))
    .slice(-MAX_FEEDBACK_ITEMS);
  const feedback = selectedEntries.map((e) => e.item);
  // New draft feedback alone brings the earlier ones back: with nothing new, there is nothing to weigh them against.
  const recentEntries = feedback.some((f) => DRAFT_KINDS.has(f.kind))
    ? collectCardFeedback(
        Math.min(cursorMs, opts.now.getTime() - RECENT_DRAFTS_MS),
        deletions,
        hiddenSources
      )
        .filter(
          ({ item }) =>
            DRAFT_KINDS.has(item.kind) && Date.parse(item.at) <= cursorMs
        )
        .toSorted((a, b) => Date.parse(a.item.at) - Date.parse(b.item.at))
        .slice(-MAX_FEEDBACK_ITEMS)
    : [];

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
  const refProvenance = new Map<string, FeedbackProvenance>();
  const refSources = new Map<string, string[]>();
  for (const { item, provenance } of [...selectedEntries, ...recentEntries]) {
    const prev = refProvenance.get(item.ref);
    const refs = [
      ...new Set([item.ref, ...(prev?.refs ?? []), ...provenance.refs]),
    ];
    const sources = [
      ...new Set([
        ...(prev?.sources ?? []),
        ...provenance.sources,
        ...(item.source !== undefined && item.source !== ""
          ? [item.source]
          : []),
      ]),
    ];
    refProvenance.set(item.ref, { refs, sources });
    if (sources.length > 0) {
      refSources.set(item.ref, sources);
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
    recentDrafts: recentEntries.map((e) => e.item),
    refProvenance,
    refSources,
  };
}

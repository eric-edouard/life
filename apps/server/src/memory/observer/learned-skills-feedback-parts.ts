import { SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { LearnedSkillScope } from "../../records/learned-skill";
import type { SourceEvent } from "../../records/source";
import type { StoredDraft } from "../asks/draft";
import type { Deletions } from "../corrections/deletions";
import { messageRefOf } from "../corrections/deletions";
import {
  readAgentCardIdsTouchedSince,
  readRequestClosureEvents,
} from "../owner-requests/owner-request-store";
import {
  draftReplyOutcomeOf,
  isDroppedOf,
} from "../owner-requests/submitted-request-acts";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { readSentRefsOf } from "../owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  cardActsOf,
  foldSubmittedRequestEvent,
} from "../owner-requests/submitted-request-state";
import { resolveSkillEvidenceBatch } from "../reads/skill-evidence";
import { readySources, tables } from "../units/sources";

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

export interface CollectedEntry {
  item: FeedbackItem;
  provenance: FeedbackProvenance;
}

/** Upper bound on cards folded from the request store per read: local work, only their items reach the model. */
const MAX_CARDS = 300;

const FEEDBACK_EVENT_KINDS = new Set([
  "answer-withdrawn",
  "answered",
  "draft-edited",
  "rated",
  "revision-asked",
  "sent",
  "withdrawn",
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
export function collectCardFeedback(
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

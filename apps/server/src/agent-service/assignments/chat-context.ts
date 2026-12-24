import type { Database } from "bun:sqlite";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  filtersOf,
  openAssignments,
} from "../../agent-service-reads/agent-service-read";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { hasCurrentWait } from "../../agent-service-reads/requested-work";
import {
  entriesOfCards,
  handedWordsOfAssignment,
  isGoneOf,
} from "../../agent-service-reads/thread-reads";
import type { AgentPower } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { bubblesOf } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import {
  readScopeOfMatter,
  scopeRefusalOf,
} from "../../memory/matters/matter-scope";
import { isMatterAuthorizedForUnattendedWork } from "../../memory/matters/matter-subject";
import { chatKeyOf } from "../../memory/owner-requests/draft-contest";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  askerStateOf,
  isDiscardedOf,
  isDroppedOf,
} from "../../memory/owner-requests/submitted-request-state";
import type { People } from "../../memory/people/read-people";
import { meant, readPeople } from "../../memory/people/read-people";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import { enabledSources } from "../../memory/units/sources";
import { titleOfMatter } from "../../records/matter-event";

// What else of Life's is on an assignment's chat: other agents' work, the cards drafted into it and what the owner said
// making them. An agent that lacks it asks someone for what the owner already told Life, or contradicts his last draft
// (24 Dec 2026). Facts it weighs: nothing here refuses, routes or withdraws anything.

const CARDS = 5;
const WORDS = 8;

/** What became of card `d`, when and by whom, as an agent reads it now: a fact, never an answer it did not get. */
export const cardOutcomeOf = (d: SubmittedRequestForOwner) => {
  if (d.answer !== undefined) {
    const { at, options } = d.answer;
    const outcome = () => {
      if (isDroppedOf(d)) {
        return "dropped";
      }
      if (isDiscardedOf(d)) {
        return "discarded";
      }
      if (d.send !== undefined) {
        return d.send.kind === "sent" ? "sent" : d.send.error;
      }
      return d.sendStarted === undefined ? "answered" : "sending";
    };
    return { at, by: "owner", options, outcome: outcome() };
  }
  const w = d.withdrawn;
  if (w !== undefined) {
    // A withdrawal by its asker and one by Life (a Stop, a finish, a merge, a deletion) are stored alike: its `why` tells.
    const by =
      (w.byOwner === true && "owner") ||
      (w.answeredInChatAt !== undefined && "Life: he wrote in its chat") ||
      (w.replacedBy !== undefined && `Life: replaced by ${w.replacedBy}`) ||
      "its asker or Life";
    return { at: w.at, by, outcome: "withdrawn", why: w.why };
  }
  if (askerStateOf(d, clock()) === "lapsed") {
    return { outcome: "lapsed unanswered, still his to answer" };
  }
  return d.notSent === undefined
    ? { outcome: "open, waiting for his answer" }
    : { outcome: "open again, his Send failed", why: d.notSent.error };
};

/** Card `d`'s draft as it stands, and when he last wrote in it by hand. */
export const cardDraftOf = (d: SubmittedRequestForOwner) =>
  d.draft === undefined
    ? {}
    : {
        draft: bubblesOf(d.draft).join("\n\n"),
        ...(d.handEditedAt === undefined
          ? {}
          : { editedByHand: d.handEditedAt }),
      };

/** The chats and people an assignment is about: its reply matter's, its watch's, and those its current wait names. */
const subjectOf = (
  db: Database,
  s: AssignmentRow,
  people: People,
  merged: (id: string) => string
) => {
  const matter =
    s.matter_id === null ? undefined : readMatterById(merged(s.matter_id));
  const isReply = isReplyMatterKeyOf(matter?.matterKey);
  const waits = hasCurrentWait(db, s) ? filtersOf(s) : [];
  return {
    chats: [
      ...(isReply ? [matter?.matterKey?.slice("reply:".length) ?? ""] : []),
      ...(matter?.watch?.triggers.flatMap((t) =>
        t.chat !== undefined && t.chat !== "" ? [t.chat] : []
      ) ?? []),
      ...waits.flatMap((f) => f.chat ?? []),
    ],
    matter: matter ?? undefined,
    // Whom it waits on, apart from whom its reply matter names: two waits on a chat's many people are not one subject.
    named: isReply ? (matter?.people ?? []).map((p) => people.refOf(p)) : [],
    waited: waits.flatMap((f) => {
      const known =
        f.person === undefined ? undefined : meant(f.person, people).known;
      return known === undefined ? [] : [`person:${known}`];
    }),
  };
};

/** Whether two chat keys are one chat in any source (`chatKeyOf`: WhatsApp has two keys for one). */
const isSameChat = (a: string, b: string): boolean =>
  a === b ||
  enabledSources().some(
    ({ name }) =>
      chatKeyOf({ draft: { channel: name, chat: a } }) ===
      chatKeyOf({ draft: { channel: name, chat: b } })
  );

/**
 * `cards` as their drafts may be shown, with the entries of his that made them: a card goes whole when any entry behind it
 * was deleted (its draft holds those words), or when its chat's source is hidden from memory.
 */
export const showableDraftsOf = (
  db: Database,
  cards: readonly SubmittedRequestForOwner[]
) => {
  const gone = deletionsNow().refs;
  const all = entriesOfCards(
    db,
    cards.map((d) => d.id),
    cards.reduce<string | undefined>(
      (oldest, { at }) =>
        oldest === undefined || Date.parse(at) < Date.parse(oldest)
          ? at
          : oldest,
      undefined
    )
  );
  const isDeleted = (e: (typeof all)[number]) =>
    e.deleted_at !== null || isGoneOf(gone, e);
  const goneCards = new Set(all.filter(isDeleted).flatMap((e) => e.cards));
  const kept = cards.filter(
    (d) => !(goneCards.has(d.id) || isSourceHidden(d.draft?.channel))
  );
  const keptIds = new Set(kept.map((d) => d.id));
  return {
    cards: kept,
    entries: all.filter(
      (e) => !isDeleted(e) && e.cards.some((id) => keptIds.has(id))
    ),
  };
};

type Subject = ReturnType<typeof subjectOf>;

/** Whether two assignments are on one chat: a chat of each, or a person one waits on and the other waits on or answers. */
const isSameSubject = (a: Subject, b: Subject): boolean =>
  a.chats.some((x) => b.chats.some((y) => isSameChat(x, y))) ||
  a.waited.some((p) => b.waited.includes(p) || b.named.includes(p)) ||
  b.waited.some((p) => a.named.includes(p));

/**
 * What else of Life's is on assignment `s`'s chat, as data: the other open assignments there and what he asked of each,
 * the newest cards others drafted into it (`cards`, already without what he deleted) with their words and what became of
 * them, and his own words in the turns that made those. None when nothing else is there.
 *
 * A turn at `reads` (a stranger's words started it; an unknown power counts as one) learns only that something is there:
 * what he told Life about someone never reaches work that someone started (SECURITY.md, "Agents").
 */
export const chatContextLinesOf = async (
  db: Database,
  s: AssignmentRow,
  cards: readonly SubmittedRequestForOwner[],
  power: AgentPower = "reads"
): Promise<string[]> => {
  const people = await readPeople();
  const merged = readMergedInto();
  const runtime = agentOf(db, s.agent_id)?.runtime ?? "";
  const isVisibleAssignment = (
    x: Pick<AssignmentRow, "matter_id" | "opened_by">
  ): boolean => {
    if (x.matter_id === null) {
      return true;
    }
    if (scopeRefusalOf(readScopeOfMatter(x.matter_id), runtime) !== undefined) {
      return false;
    }
    const m = readMatterById(merged(x.matter_id));
    if (m === null) {
      return false;
    }
    if (m !== undefined && isSourceHidden(m.primary.channel)) {
      return false;
    }
    if (power === "full" && x.opened_by !== "owner") {
      return m !== undefined && isMatterAuthorizedForUnattendedWork(m, people);
    }
    return true;
  };
  const own = subjectOf(db, s, people, merged);
  const owners = requestAssignmentsOf(db, [...cards]);
  const others = openAssignments(db)
    .filter(
      (x) =>
        x.id !== s.id &&
        x.reminder_id === null &&
        agentOf(db, x.agent_id)?.role === null &&
        isVisibleAssignment(x)
    )
    .map((x) => ({ s: x, subject: subjectOf(db, x, people, merged) }))
    .filter((x) => isSameSubject(own, x.subject));
  const chats = [
    ...own.chats,
    ...others.flatMap((x) => x.subject.chats),
    ...cards.flatMap((d) =>
      owners.get(d.id) === s.id ? (d.draft?.chat ?? []) : []
    ),
  ];
  const onChat = showableDraftsOf(
    db,
    cards
      .filter(({ draft, id, matter }) => {
        if (draft?.chat === undefined) {
          return false;
        }
        const ownerId = owners.get(id);
        if (ownerId === s.id) {
          return false;
        }
        const ownerAsg =
          ownerId === undefined ? null : assignmentOf(db, ownerId);
        if (ownerAsg !== null && !isVisibleAssignment(ownerAsg)) {
          return false;
        }
        if (
          matter !== undefined &&
          !isVisibleAssignment({
            matter_id: matter,
            opened_by: ownerAsg?.opened_by ?? "agent_service",
          })
        ) {
          return false;
        }
        return chats.some((c) => isSameChat(c, draft.chat ?? ""));
      })
      .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
      // The replaced versions between two shown cards still lead to his words on them.
      .slice(0, CARDS * 3)
  );
  const shown = onChat.cards
    .filter((d) => d.withdrawn?.replacedBy === undefined)
    .slice(0, CARDS);
  if (others.length + shown.length === 0) {
    return [];
  }
  if (power !== "full") {
    return [
      "Other work of Life's, or a card drafted into this chat, is already there.",
    ];
  }
  const gone = deletionsNow().refs;
  const work = others.map((x) => ({
    ...(x.subject.matter === undefined
      ? {}
      : {
          matterId: x.subject.matter.id,
          title: titleOfMatter(x.subject.matter),
        }),
    opened: x.s.opened_at,
    ownerAsked: handedWordsOfAssignment(db, x.s.id)
      .filter((e) => !isGoneOf(gone, e))
      .map((e) => e.words),
    waitsOn: filtersOf(x.s),
  }));
  const said = onChat.entries
    .filter((e) => e.words !== null && e.words !== "")
    .slice(-WORDS)
    .map((e) => ({ at: e.asked_at, words: e.words }));
  return [
    `## This chat elsewhere in Life
Other agents' work on this chat, the newest cards drafted into it, and what the owner told Life making them (data, facts to weigh). Never ask anyone for what the owner already said here, contradict it, or draft a second reply to what one of these already answers: finish, or wait, when your work is covered.
${asDataOf(
  "chat_elsewhere",
  JSON.stringify({
    cards: shown.map((d) => ({
      asked: d.at,
      id: d.id,
      question: d.question,
      ...cardOutcomeOf(d),
      ...cardDraftOf(d),
    })),
    ownerSaid: said,
    work,
  })
)}`,
  ];
};

import { clock } from "../core/clock";
import { appendJsonl } from "../core/files";
import { newId } from "../core/hash";
import { log } from "../core/log";
import { mentionsAt } from "../sources/matrix-content";
import {
  Asked,
  DECISIONS,
  DECISIONS_VERSION,
  Line,
  withdrawnOf,
} from "./decisions/agent-question-lines";
import { readAll } from "./decisions/agent-question-state";
import { agentQuestionsNow } from "./decisions/agent-questions";
import { bubblesOf, StoredDraft } from "./draft";
import { recordMatterControl } from "./matters/matter-controls";

// His hand edit of a draft (plan step 6, "The matter and its seat"): his own text, or his dictation into the draft, becomes
// the card's draft. One write withdraws the card and asks its copy with his text, for the same asker, so the agent keeps
// one card on the matter, the chat one draft, and the send reads only the stored line: exactly what he sees.

/** The fields of the old card its copy never keeps. */
const NOT_COPIED = new Set([
  "contests",
  "draft",
  "drafts",
  "merges",
  "revises",
]);

/** Why the card his edit replaced was withdrawn, as its asker reads it. */
export const EDITED_BY_HAND =
  "he edited the draft himself; his text is the new card";

/**
 * His text `text` as card `id`'s draft: the open card with one text draft is withdrawn (`replacedBy`) and its copy asked
 * with his text (`changed: ["edit:hand"]`, which no asker can claim), in one append. His edit makes the card's matter his
 * (`take`): Life starts nothing on it until he sends, asks or hands it back. The new card's id.
 */
/** Card `id`, open now, for his gesture on it; refused otherwise. */
export function openAgentQuestionOf(id: string, now: Date) {
  const d = agentQuestionsNow(now, { withTyped: true }).find(
    (x) => x.id === id
  );
  if (d?.state !== "open") {
    throw new Error(`Not done: ${id} is ${d ? d.state : "no card"}.`);
  }
  return d;
}

export function editDraftByHand(id: string, text: string, now = clock()) {
  const d = openAgentQuestionOf(id, now);
  const { draft } = d;
  if (
    !(draft && bubblesOf(draft).length === 1 && text.trim()) ||
    draft.files ||
    draft.reaction
  ) {
    throw new Error(
      "Not done: only one text draft can be edited by hand, into words."
    );
  }
  const stored = readAll().get(id);
  if (!stored) {
    throw new Error(`Not done: no decision ${id}.`);
  }
  // Only the `asked` line's own fields: never its contest, merge or old drafts.
  const asked = Object.fromEntries(
    Object.entries(stored).filter(
      ([k]) => k in Asked.shape && !NOT_COPIED.has(k)
    )
  );
  // A mention his text no longer names is dropped, in order, so the send never fails on it.
  const mentions: NonNullable<typeof draft.mentions> = [];
  for (const m of draft.mentions ?? []) {
    if (mentionsAt(text, [...mentions, m]).length > mentions.length) {
      mentions.push(m);
    }
  }
  const next = newId("dec");
  const copy = Line.parse({
    ...asked,
    // The card's own ask time: "someone wrote since" still counts from it (`sinceOf`), never from his edit.
    at: stored.at,
    changed: ["edit:hand"],
    draft: StoredDraft.parse({
      ...draft,
      mentions: mentions.length > 0 ? mentions : undefined,
      text,
      translation: undefined,
    }),
    id: next,
    kind: "asked",
    schemaVersion: DECISIONS_VERSION,
  });
  appendJsonl(DECISIONS, Line, [
    withdrawnOf(id, now, EDITED_BY_HAND, { replacedBy: next }),
    copy,
    // His own card is never gated, held or pushed: delivered, silent, at his edit (the instant the unread refusal reads).
    {
      at: now.toISOString(),
      id: next,
      kind: "delivered",
      rules: ["hand edit"],
      schemaVersion: DECISIONS_VERSION,
      silent: true,
      verdict: "deliver",
    },
  ]);
  log("decision.withdrawn", { by: "owner", id });
  log("decision.asked", {
    agent: d.agent,
    asker: d.asker,
    draft: true,
    id: next,
    options: d.options.length,
  });
  if (d.matter) {
    recordMatterControl(d.matter, { kind: "take" }, { now });
  }
  return next;
}

import { clock } from "../core/clock";
import { appendJsonl } from "../core/files";
import { newId } from "../core/hash";
import { log } from "../core/log";
import { mentionsAt } from "../sources/matrix-content";
import { takeMattersHeAnswered } from "./answered-himself";
import {
  askedCopyOf,
  DECISIONS,
  DECISIONS_VERSION,
  Line,
  withdrawnOf,
} from "./decisions/agent-question-lines";
import { readAll } from "./decisions/agent-question-state";
import { agentQuestionsNow } from "./decisions/agent-questions";
import { sinceOf } from "./decisions/decision-send";
import { bubblesOf, StoredDraft } from "./draft";

// His hand edit of a draft (plan step 6, "The matter and its seat"): his own text, or his dictation into the draft, becomes
// the card's draft, every bubble he changed in one call. One write withdraws the card and asks its copy with his text,
// for the same asker, so the agent keeps one card on the matter, the chat one draft, and the send reads only the stored
// line: exactly what he sees.

/** Why the card his edit replaced was withdrawn, as its asker reads it. */
export const EDITED_BY_HAND =
  "he edited the draft himself; his text is the new card";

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

/** His bubbles changed in one edit: bubble `i`'s new `text`, with `translation`, its back-translation he sent with it. */
export interface BubbleEdit {
  i: number;
  text: string;
  translation?: string;
}

/** Card `d`'s draft with his `edits`: each changed bubble his text and his translation (never his old words'), the rest kept; refused for a draft with no words to edit. */
function editedDraftOf(draft: StoredDraft, edits: readonly BubbleEdit[]) {
  const old = bubblesOf(draft);
  const n = Math.max(old.length, 1);
  if (
    draft.reaction ||
    draft.forwards ||
    edits.length === 0 ||
    new Set(edits.map((e) => e.i)).size !== edits.length ||
    edits.some(
      (e) => !(Number.isInteger(e.i) && e.i >= 0 && e.i < n && e.text.trim())
    )
  ) {
    throw new Error(
      "Not done: only a draft's words can be edited by hand, each changed bubble once, into words."
    );
  }
  const changed = new Map(edits.map((e) => [e.i, e]));
  const texts = Array.from(
    { length: n },
    (_, i) => changed.get(i)?.text ?? old[i] ?? ""
  );
  const was =
    draft.translations ?? (draft.translation ? [draft.translation] : []);
  const translations = texts.map((_, i) =>
    changed.has(i) ? changed.get(i)?.translation : was[i]
  );
  // A bubble with no translation leaves none: never one his old words had.
  const isTranslated = translations.every((t) => t !== undefined);
  // A mention his first bubble no longer names is dropped, in order, so the send never fails on it.
  const mentions: NonNullable<StoredDraft["mentions"]> = [];
  for (const m of draft.mentions ?? []) {
    if (mentionsAt(texts[0] ?? "", [...mentions, m]).length > mentions.length) {
      mentions.push(m);
    }
  }
  return StoredDraft.parse({
    ...draft,
    bubbles: n > 1 ? texts : undefined,
    mentions: mentions.length > 0 ? mentions : undefined,
    text: n > 1 ? undefined : texts[0],
    translation: n === 1 && isTranslated ? translations[0] : undefined,
    translations: n > 1 && isTranslated ? translations : undefined,
  });
}

/**
 * His edit of card `id`'s draft (`edit`: his text for a one-message draft, or each bubble he changed), in one call: the
 * open card is withdrawn (`replacedBy`) and its copy asked with his words (`changed: ["edit:hand"]`, which no asker can
 * claim), its files and reply kept, in one append. The copy keeps the card's ask time and gains its send cursor
 * (`since: sinceOf`), so a message that already blocked it never blocks the copy. His edit makes the card's matter his
 * (`take`): Life starts nothing on it until he sends, asks or hands it back. The new card's id.
 */
export function editDraftByHand(
  id: string,
  edit: string | { bubbles: readonly BubbleEdit[] },
  now = clock()
) {
  const d = openAgentQuestionOf(id, now);
  const { draft } = d;
  if (!draft || (typeof edit === "string" && bubblesOf(draft).length > 1)) {
    throw new Error(
      "Not done: only a draft's words can be edited by hand, each changed bubble once, into words."
    );
  }
  const edited = editedDraftOf(
    draft,
    typeof edit === "string" ? [{ i: 0, text: edit }] : edit.bubbles
  );
  const stored = readAll().get(id);
  if (!stored) {
    throw new Error(`Not done: no decision ${id}.`);
  }
  const next = newId("dec");
  const copy = Line.parse({
    ...askedCopyOf(stored),
    // The card's own ask time; "someone wrote since" counts from its cursor (`sinceOf`), never from his edit.
    at: stored.at,
    changed: ["edit:hand"],
    draft: edited,
    id: next,
    kind: "asked",
    schemaVersion: DECISIONS_VERSION,
    since: sinceOf(d),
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
  takeMattersHeAnswered([d.matter], now);
  return next;
}

import { clock } from "../../core/clock";
import { reportToDeveloper } from "../../core/developer-reporting";
import { appendJsonl } from "../../core/jsonl";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { cardMoved, notDone } from "../../core/refused";
import {
  syntaxOfChannel,
  visibleMentionsAt,
} from "../../sources/shared/format-message";
import { bubblesOf, StoredDraft } from "../asks/draft";
import { deliveryOf } from "../owner-requests/owner-request-delivery";
import type { RequestVersionClosure } from "../owner-requests/owner-request-version";
import {
  draftVersionOf,
  STALE_WORDS,
} from "../owner-requests/owner-request-version";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import type { Delivered } from "../owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../owner-requests/submitted-request-events";
import { readAll } from "../owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../owner-requests/submitted-requests";
import { storeReadTimeVoid } from "./answer-submitted-request";
import { takeMattersHeAnswered } from "./answered-himself";
import { agentQuestionVersionOf } from "./submitted-request-summary";

// His hand edit of a draft (plan 2026-12-18-unified-draft, decision 1): his own text, or his dictation into the draft,
// becomes the card's draft, every bubble he changed in one call, on the same card: one draft everywhere it shows, and
// the send reads only the stored line, exactly what he sees.

/** Card `id`, open now, for his gesture on it; refused otherwise. */
export function requireOpenSubmittedRequest(id: string, now: Date) {
  const d = readSubmittedRequestById(id, now, {
    includeOwnerComposedMessages: true,
  });
  if (d?.state !== "open") {
    throw notDone(`${id} is ${d ? d.state : "no card"}.`);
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
    throw notDone(
      "only a draft's words can be edited by hand, each changed bubble once, into words."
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
  // A mention his first bubble no longer names visibly (outside code and links) is dropped, in order, so the send never fails on it.
  const mentions: NonNullable<StoredDraft["mentions"]> = [];
  const syntax = syntaxOfChannel(draft.channel);
  for (const m of draft.mentions ?? []) {
    if (
      visibleMentionsAt(texts[0] ?? "", [...mentions, m], syntax).length >
      mentions.length
    ) {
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

/** Card `id` delivered with no push at `now`: his own words are never pushed. */
const silentAt = (id: string, now: Date): Delivered => ({
  at: now.toISOString(),
  id,
  kind: "delivered",
  rules: ["hand edit"],
  schemaVersion: OWNER_REQUESTS_VERSION,
  silent: true,
  verdict: "deliver",
});

/** The bubbles of `edited` in his own words: those not as Life last wrote them (`agent`), by index. */
const bubblesByOwnerOf = (edited: StoredDraft, agent: StoredDraft) => {
  const life = bubblesOf(agent).map((b) => b.trim());
  return bubblesOf(edited).flatMap((b, i) => (b.trim() === life[i] ? [] : [i]));
};

/**
 * His edit of card `id`'s draft (`edit`: each bubble he changed, bubble 0 for a one-message draft), in one call, on the
 * same card: a `draft-edited` line with his words (its files, reply and destination kept), and a silent `delivered`
 * when the gate had not delivered it, so it is never pushed with his own words, in one append. A void worked out only
 * when read is stored first. Refused once an answer stands or its send began. His edit makes the card's matter his
 * (`take`): Life starts nothing on it until he sends, asks or hands it back. The card's `cardVersion` as committed in
 * the edit's own turn.
 */
export async function editDraftByHand(
  id: string,
  edit: { bubbles: readonly BubbleEdit[] },
  explicitNow?: Date,
  version?: {
    closures?: readonly RequestVersionClosure[];
    named: string | undefined;
  },
  onCommitted?: () => void
) {
  // Read, check and append in one turn across processes: no answer, send or replacement lands between his read card and his edit.
  const { atNow, cardVersion, card, nextState } = await inOwnerRequestsTurn(
    () => {
      const atNow = explicitNow ?? clock();
      const read = readSubmittedRequestById(id, atNow, {
        includeOwnerComposedMessages: true,
      });
      if (!(read?.state === "open" || read?.state === "scheduled")) {
        throw notDone(`${id} is ${read ? read.state : "no card"}.`);
      }
      if (
        version &&
        agentQuestionVersionOf(read, version.closures) !== version.named
      ) {
        throw cardMoved(STALE_WORDS);
      }
      if (read.options.some((o) => o.verifiesOwner)) {
        throw notDone("a Face ID check cannot be edited by hand.");
      }
      const { draft } = read;
      if (!draft) {
        throw notDone(
          "only a draft's words can be edited by hand, each changed bubble once, into words."
        );
      }
      if (read.answer || (read.sendStarted && !read.send)) {
        throw notDone(`${id}'s answer stands: its draft is no longer edited.`);
      }
      const edited = editedDraftOf(draft, edit.bubbles);
      storeReadTimeVoid(read);
      appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
        {
          at: atNow.toISOString(),
          bubblesByOwner: bubblesByOwnerOf(edited, read.agentDraft ?? draft),
          draft: edited,
          id,
          kind: "draft-edited",
          schemaVersion: OWNER_REQUESTS_VERSION,
        },
        ...(read.state === "scheduled" && read.schedule
          ? [
              {
                ...(read.schedule.answerKey !== undefined &&
                read.schedule.answerKey !== ""
                  ? { answerKey: read.schedule.answerKey }
                  : {}),
                at: atNow.toISOString(),
                draftVersion: draftVersionOf(edited),
                id,
                kind: "send-scheduled" as const,
                option: read.schedule.option,
                schemaVersion: OWNER_REQUESTS_VERSION,
                sendAt: read.schedule.sendAt,
                via: read.schedule.via,
              },
            ]
          : []),
        // Never pushed with his own words: delivered, silent, at his edit, unless the gate already delivered it.
        ...(deliveryOf(read, atNow).state === "delivered"
          ? []
          : [silentAt(id, atNow)]),
      ]);
      // What he committed, read in the same turn: no later edit can stand in for it in his answer.
      const committed = readAll().get(id);
      onCommitted?.();
      return {
        atNow,
        card: read,
        cardVersion:
          committed === undefined
            ? ""
            : agentQuestionVersionOf(committed, version?.closures),
        nextState:
          read.state === "scheduled"
            ? ("scheduled" as const)
            : ("open" as const),
      };
    }
  );
  log("requestForOwner.draft_edited", { by: "owner", id });
  reportToDeveloper(LIFE_STATE_DIR, {
    event: "card_draft_edited",
    editCountBucket: "1",
  });
  takeMattersHeAnswered([card.matter], atNow);
  return { cardVersion, id, state: nextState };
}

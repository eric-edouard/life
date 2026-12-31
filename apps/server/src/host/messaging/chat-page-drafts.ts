import { clock } from "../../core/clock";
import { isPaymentOf } from "../../memory/asks/needs";
import { isRevisableOf } from "../../memory/needs-owner/answer-owner-request";
import {
  readSubmittedRequestVersionAndClosures,
  revisionShownOf,
} from "../../memory/needs-owner/owner-request-model";
import { effectiveAskAgainAtOf } from "../../memory/owner-requests/defer-owner-request";
import { isDraftRecipientGuessOf } from "../../memory/owner-requests/requests-for-owner";
import {
  isPlainNoOf,
  openNotSentOf,
} from "../../memory/owner-requests/submitted-request-state";
import { annotationsForEntities } from "../../plugins/plugin-annotations";
import {
  answerIconOf,
  isPutOffRole,
  optionRoleOf,
} from "../../wire/answer-icon";
import type { ChatDraftCard } from "./chat-draft-visibility";
import type { ChatFoldNow } from "./chat-fold";

/** A stored draft as a page shows it: its files by name, kind and size, in order (their bytes: `GET /files/<card>/<n>`), never their path on his Mac. */
const shownDraftOf = (draft: NonNullable<ChatDraftCard["draft"]>) => {
  const { files, ...rest } = draft;
  return files
    ? {
        ...rest,
        files: files.map(({ mime, name, size }) => ({ mime, name, size })),
      }
    : rest;
};

/**
 * Every draft the page shows, whole (plan 2026-12-18-unified-draft, decision 10): each visible open card of its chats
 * (`readVisibleCards`; on a person page every network's), newest chat first, each chat's oldest first, nothing blanked:
 * the stored draft, every option with its marks, the `cardVersion` an answer names, his hand edit (`handEditedAt`, the
 * bubbles in his own words).
 */
export const pageDraftsOf = (fold: ChatFoldNow, members: { ref: string }[]) => {
  const cards = members.flatMap((x) => fold.cards.get(x.ref) ?? []);
  const annotationsByDraft = annotationsForEntities(
    "draft",
    cards.map((card) => card.id)
  );
  return Promise.all(
    cards.map(async (card) => {
      const { cardVersion, closures } =
        await readSubmittedRequestVersionAndClosures(card);
      const annotations = annotationsByDraft.get(card.id) ?? [];
      return {
        ...(annotations.length > 0 ? { annotations } : {}),
        // When a one-tap Later brings it back, as its card says it (SHARED-RULES §11); null: the phone offers no Later.
        askAgainAt: effectiveAskAgainAtOf(card.askAgainAt, card.deadline),
        at: card.at,
        // His own words, by bubble index; none until he edits it by hand.
        bubblesByOwner: card.bubblesByOwner ?? [],
        cardVersion,
        context: card.context,
        deadline: card.deadline,
        draft: card.draft ? shownDraftOf(card.draft) : null,
        // The chat page is the draft's richest place (decision 8): its quick edits and his ask to change it, as on its card.
        edits: card.edits ?? null,
        // Whether his change can go to its asker (`revise`): the server's own rule, so the page never offers one it refuses.
        isRevisable: isRevisableOf(card),
        // A payment's Drop says the debt stays owed, as on its card (`isPaymentOf`).
        isPayment: isPaymentOf(card.needs),
        // Life only guesses who it goes to: the page shows "~ " before the name, as the card and matter pages do.
        isRecipientGuessed: card.draft
          ? isDraftRecipientGuessOf(fold.people, card.draft)
          : false,
        // His last Send of this very card that did not go, as on its card; `notSent` is why an earlier card's run stopped.
        failedSend: openNotSentOf(card),
        handEditedAt: card.handEditedAt ?? null,
        matter: card.matter ?? null,
        multiSelect: card.multiSelect ?? false,
        // His edit is a draft of his own: why its earlier send stopped no longer describes it.
        notSent:
          card.handEditedAt === undefined ? (card.stoppedWhy ?? null) : null,
        options: card.options.map((option) => {
          const { closesReply, ...o } = option;
          const icon = answerIconOf(o);
          const shown = icon === undefined ? o : { ...o, icon };
          const role = optionRoleOf(
            { group: "agent question", plan: card.plan },
            { ...shown, closesReply }
          );
          const isAskerPlainNo =
            closesReply !== true && !isPutOffRole(role) && isPlainNoOf(option);
          const closes = closures?.get(o.id);
          return {
            ...shown,
            ...(closes === undefined ? {} : { closes }),
            ...(isAskerPlainNo ? { plainNo: true } : {}),
            ...(role === undefined ? {} : { role }),
          };
        }),
        question: card.question,
        remainderOf: card.remainderOf ?? null,
        requestForOwner: card.id,
        revision: revisionShownOf(card),
        ...(card.state === "scheduled" && card.schedule !== undefined
          ? { scheduledFor: card.schedule.sendAt }
          : {}),
        ...(card.state === "open" &&
        card.sendAt !== undefined &&
        Date.parse(card.sendAt) > clock().getTime()
          ? { sendAt: card.sendAt }
          : {}),
        title: card.title,
      };
    })
  );
};

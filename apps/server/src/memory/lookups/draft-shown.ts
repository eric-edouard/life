import { clock } from "../../core/clock";
import type { PaymentEvidenceCard } from "../asks/payment-card-prose";
import { deletionsNow } from "../corrections/corrections";
import { readLaterUntil } from "../owner-requests/defer-owner-request";
import {
  DRAFT_READERS,
  draftVisibilityOf,
  isShownTo,
} from "../owner-requests/draft-visibility";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { isOwnerComposedMessage } from "../owner-requests/submitted-request-events";
import { readPaymentEvidenceProblem } from "./payment-evidence";

type DraftReader = keyof typeof DRAFT_READERS;
const hides = (reader: DraftReader, why: string) => {
  const reasons: readonly string[] = DRAFT_READERS[reader];
  return reasons.includes(why);
};

/**
 * Whether reader `reader` shows each card now (`draftVisibilityOf`, its `DRAFT_READERS` reasons), its reads done once:
 * his deletions; his Laters and the payment check only when this reader honours them and the card is open.
 */
export function readDraftShown(reader: DraftReader, now = clock()) {
  const deleted = deletionsNow().refs;
  let later: ReturnType<typeof readLaterUntil> | undefined;
  return (
    d: Parameters<typeof draftVisibilityOf>[0] &
      Pick<SubmittedRequestForOwner, "deadline"> &
      PaymentEvidenceCard
  ): boolean => {
    const isOpen = d.state === "open";
    // His Later stands only on an open card of an asker, never on his own typed card.
    const isPutOffable =
      isOpen && !isOwnerComposedMessage(d) && hides(reader, "later");
    later ??= isPutOffable ? readLaterUntil(now) : undefined;
    const laterUntil = isPutOffable ? later?.(d.id, d.deadline) : undefined;
    const isUnsafe =
      isOpen &&
      hides(reader, "unsafe") &&
      readPaymentEvidenceProblem(d) !== undefined;
    return isShownTo(
      reader,
      draftVisibilityOf(d, { deleted, isUnsafe, laterUntil, now })
    );
  };
}

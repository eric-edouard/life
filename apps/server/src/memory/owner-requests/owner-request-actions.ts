import { clock } from "../../core/clock";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import type { CardAct, CardActRow } from "./owner-request-store";
import { readCardActRows } from "./owner-request-store";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { CARD_FOLD } from "./submitted-request-state";
import { readSubmittedRequestsByIds } from "./submitted-requests";

// The action log's card acts: what his answers did outside Life, read from the decisions index (`decision_acts`).

/**
 * His answers' acts outside Life (a sent message, a calendar event added, an Apify run), newest first, strictly before
 * the instant `before`: at most `limit`, each with its card settled by the one card fold; cards `isGone` in `deleted`
 * are skipped and the page refilled, so a page is never short while older acts remain. `more`: older acts remain.
 */
export function readCardActs(
  q: { after?: CardActRow; before?: string; limit: number },
  deleted: Deletions,
  now = clock()
): {
  acts: (CardAct & { card: SubmittedRequestForOwner })[];
  more: boolean;
  next?: CardActRow;
} {
  const kept: CardActRow[] = [];
  let { after } = q;
  while (true) {
    const rows = readCardActRows(
      { after, before: q.before, limit: q.limit * 2 + 1 },
      CARD_FOLD
    );
    kept.push(...rows.filter((r) => !isGone(r.card, deleted)));
    after = rows.at(-1);
    if (kept.length > q.limit || rows.length <= q.limit * 2) {
      break;
    }
  }
  const page = kept.slice(0, q.limit);
  // Acted cards are settled on their own lines: no closure pass changes their acts.
  const cards = new Map(
    readSubmittedRequestsByIds([...new Set(page.map((r) => r.card))], now, {
      includeOwnerComposedMessages: true,
    }).map((d) => [d.id, d])
  );
  return {
    acts: page.flatMap((r) => {
      const card = cards.get(r.card);
      return card ? [{ act: r.act, at: r.at, card }] : [];
    }),
    more: kept.length > q.limit,
    next: page.at(-1),
  };
}

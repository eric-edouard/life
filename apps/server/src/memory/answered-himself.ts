import { clock } from "../core/clock";
import { recordAttentionControl } from "./attention-controls";
import { withdrawnOf } from "./decision-lines";
import { sinceOf } from "./decision-send";
import { appendWithdrawals, decisionsNow } from "./decisions";
import { readHisMailTo, wroteSince } from "./draft-send";

// His own send answers a card: in its draft's chat, or by mail to its recipients. Life withdraws it, by code, and the
// matter becomes his to move (plan step 6, "Who acts next").

/** Why Life withdraws a card whose chat he answered himself, as its asker reads it. */
const ANSWERED_IN_CHAT = "he answered in the chat himself";

/**
 * Withdraws each open card he answered himself since it was asked (`sinceOf`), by code: his message in its draft's chat
 * (only that he wrote acts, `fromMe`, never what; anyone else's leaves it open, its send refused), or his own mail to a
 * mail draft's recipients (`readHisMail`). His send is his act: the card's matter becomes his (`take`), Life starting
 * nothing on it until his hand-back. Its asker hears `decision.withdrawn`. Run by the watcher every 30 s. Returns the
 * ids withdrawn.
 * ponytail: a new 1:1 chat by its number has no chat key, so it is never withdrawn.
 */
export function withdrawDraftsAnsweredInChat(
  now = clock(),
  wrote = wroteSince,
  readHisMail = readHisMailTo
) {
  const open = decisionsNow(now).filter((d) => d.state === "open");
  // Each draft's chat: his message in any one of a batch's withdraws the whole card.
  const inChats = open.flatMap((d) =>
    d.drafts.flatMap((draft) => (draft.chat ? [{ d, draft }] : []))
  );
  const found = wrote(
    inChats.map(({ d, draft }) => ({ draft, since: sinceOf(d) }))
  );
  const his = new Map<string, string>();
  inChats.forEach(({ d }, i) => {
    const at = found[i]?.find((e) => e.fromMe)?.at;
    if (at && !his.has(d.id)) {
      his.set(d.id, at);
    }
  });
  for (const d of open) {
    const since = sinceOf(d).toISOString();
    const mail = his.has(d.id)
      ? undefined
      : readHisMail(d.drafts, now).find((m) => m.at > since);
    if (mail) {
      his.set(d.id, mail.at);
    }
  }
  const lines = [...his].map(([id, at]) =>
    withdrawnOf(id, now, ANSWERED_IN_CHAT, { answeredInChatAt: at })
  );
  appendWithdrawals(lines, "life");
  const matters = new Set(
    open.flatMap((d) => (his.has(d.id) && d.matter ? [d.matter] : []))
  );
  for (const m of matters) {
    recordAttentionControl(m, { kind: "take" }, { now });
  }
  return lines.map((l) => l.id);
}

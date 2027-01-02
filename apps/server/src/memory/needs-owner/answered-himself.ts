import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { Refused } from "../../core/refused";
import type { StoredDraft } from "../asks/draft";
import { OWNER } from "../identity/read-truth";
import { recordMatterControl } from "../matters/matter-controls";
import type { HisMail } from "../owner-requests/draft-ask";
import { readHisMailTo } from "../owner-requests/draft-ask";
import { isSameChat, ownIdsOf } from "../owner-requests/draft-contest";
import { wroteSince } from "../owner-requests/draft-send";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import { withdrawnOf } from "../owner-requests/submitted-request-events";
import {
  isSendingOf,
  sinceOf,
} from "../owner-requests/submitted-request-state";
import { readOpenSubmittedRequestsWithClosure } from "../owner-requests/submitted-requests";
import { enabledSources } from "../units/sources";
import { appendWithdrawals } from "./submit-owner-request";

// His own send answers a card: in its draft's chat, or by mail on its thread. Life withdraws it, by code, and the
// matter becomes his to move (plan step 6, "Who acts next").

/** Why Life withdraws a card whose chat he answered himself, as its asker reads it. */
const ANSWERED_IN_CHAT = "he answered in the chat himself";

/** A mail subject's reply and forward prefixes, as mail apps write them. */
const REPLY_PREFIXES = /^(\s*(re|fwd?|tr|aw|wg)\s*:)+/i;
const SPACES = /\s+/g;
/** A mail subject as one thread reads it in every inbox: its reply and forward prefixes, case and spacing aside. */
const subjectKeyOf = (subject: string) =>
  subject.replace(REPLY_PREFIXES, "").replace(SPACES, " ").trim().toLowerCase();

/**
 * The mail of his (`mails`, from every inbox, `readHisMailTo`) that answers mail draft `d` asked at `since`: one on its
 * thread's subject after the thread's last line from someone else (`d.recent`), else after the ask: his reply from
 * another inbox, which the draft would only repeat (the shop report, 3 Dec 2026). His other mail to the same people
 * answers nothing here: whether it changes the card is its asker's to judge (owner-requests audit #2). None for a chat
 * draft. Pure.
 */
export function hisAnswerMailOf(
  d: Pick<StoredDraft, "recent" | "subject"> | undefined,
  mails: readonly Pick<HisMail, "at" | "subject">[],
  since: Date
) {
  if (d === undefined || typeof d.subject !== "string" || d.subject === "") {
    return undefined;
  }
  const asked = since.getTime();
  const theirs = (d.recent ?? [])
    .filter((r) => r.sender.ref !== OWNER)
    .map((r) => Date.parse(r.at));
  const floor = theirs.length > 0 ? Math.max(...theirs) : asked;
  const key = subjectKeyOf(d.subject);
  return mails.find(
    (m) =>
      Date.parse(m.at) > floor && key !== "" && subjectKeyOf(m.subject) === key
  );
}

/** Every mail of his to a draft's recipients from every inbox Life reads (`readHisMailTo`, no cap): the watcher's read. */
const readAllHisMailTo = (d: StoredDraft | undefined, now: Date) =>
  readHisMailTo(d, now, enabledSources(), Number.POSITIVE_INFINITY);

/**
 * Withdraws each open or delivery-held card he answered himself, by code: his message in its draft's chat since it was asked
 * (`sinceOf`; only that he wrote acts, `fromMe`, never what; anyone else's leaves it open, its send refused; his sends
 * of cards and his reactions are no answer, `wroteSince`), or his
 * own mail from any inbox on a mail draft's thread (`hisAnswerMailOf` over `readHisMail`). His send is his act: the
 * card's matter becomes his (`take`), Life starting nothing on it until his hand-back. Its asker hears
 * `requestForOwner.withdrawn`. Run by the watcher every 30 s. Returns the ids withdrawn.
 */
export async function withdrawDraftsAnsweredInChat(
  now = clock(),
  wrote = wroteSince,
  readHisMail: (
    d: StoredDraft | undefined,
    now: Date
  ) => HisMail[] = readAllHisMailTo
) {
  const { all } = readOpenSubmittedRequestsWithClosure(now, {
    includeOwnerComposedMessages: true,
  });
  const candidates = all.filter(
    (d) => d.state === "open" || d.state === "held"
  );
  const inChats = candidates.flatMap((d) =>
    d.draft !== undefined &&
    typeof d.draft.chat === "string" &&
    d.draft.chat !== "" &&
    d.draft.replacesMessage === undefined
      ? [{ d, draft: d.draft }]
      : []
  );
  // His sends of cards are no answer of his own in the chat: left out by id (`ownIdsOf`).
  const found = wrote(
    inChats.map(({ d, draft }) => {
      const since = sinceOf(d);
      return { draft, ownIds: ownIdsOf(all, d, since), since };
    })
  );
  // Every message of his found, by id: in the turn below, one Life sent meanwhile is told from his own.
  const his = new Map<string, { at: string; id?: string }[]>();
  for (const [i, { d }] of inChats.entries()) {
    const mine = (found[i] ?? []).filter((e) => e.fromMe);
    if (mine.length > 0) {
      his.set(d.id, mine);
    }
  }
  for (const d of candidates) {
    const mail = his.has(d.id)
      ? undefined
      : hisAnswerMailOf(
          d.draft,
          readHisMail(d.draft, now),
          new Date(sinceOf(d).at)
        );
    if (mail) {
      his.set(d.id, [{ at: mail.at }]);
    }
  }
  // The chats were read outside the turn; in it, each card read again: one answered, withdrawn or sent since stays as it is.
  // A message a card's send put there since is no answer of his; while a send runs there, its message can't be told yet.
  const lines = await inOwnerRequestsTurn(() => {
    const cards = readOpenSubmittedRequestsWithClosure(now, {
      includeOwnerComposedMessages: true,
    }).all;
    const sending = cards.filter(isSendingOf);
    const withdrawn = cards.flatMap((d) => {
      const mine = his.get(d.id);
      if (
        !mine ||
        !(d.state === "open" || d.state === "held") ||
        sending.some((x) => isSameChat(x, d))
      ) {
        return [];
      }
      const byLife = ownIdsOf(cards, d, sinceOf(d));
      const at = mine.find((e) => e.id === undefined || !byLife.has(e.id))?.at;
      return at !== undefined
        ? [withdrawnOf(d.id, now, ANSWERED_IN_CHAT, { answeredInChatAt: at })]
        : [];
    });
    appendWithdrawals(withdrawn, "life");
    return withdrawn;
  });
  const withdrawnIds = new Set(lines.map((l) => l.id));
  takeMattersHeAnswered(
    candidates.flatMap((d) => (withdrawnIds.has(d.id) ? [d.matter] : [])),
    now
  );
  return lines.map((l) => l.id);
}

/**
 * He answered himself (his message in the chat, his hand edit, his typed Send over an agent's card): each card's
 * matter becomes his to move (`take`), Life starting nothing on it until his hand-back. The one rule all three call.
 */
export function takeMattersHeAnswered(
  matters: readonly (string | undefined)[],
  now: Date
): void {
  for (const m of new Set(matters)) {
    try {
      if (typeof m === "string" && m !== "") {
        recordMatterControl(m, { kind: "take" }, { now });
      }
    } catch (error) {
      // A busy matter index never stops his send or withdrawal: logged, like code's step endings.
      if (!(error instanceof Refused)) {
        throw error;
      }
      log("matter.stale_write", { matter: m, why: error.message });
    }
  }
}

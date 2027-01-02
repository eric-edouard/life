import { clipWords } from "../../core/clip-words";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID, OWNER_ASKER } from "../../core/life-names";
import { notDone } from "../../core/refused";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import type { Cursor, StoredDraft } from "../asks/draft";
import {
  bubblesOf,
  isNewMessageDraft,
  secondOf,
  shownRecipientOf,
} from "../asks/draft";
import { enabledSources } from "../units/sources";
import { isVisibleToOwner } from "./owner-request-delivery";
import { isRedraftOf } from "./request-submission";
import type {
  Delivered,
  SubmittedRequestForOwner,
  Withdrawn,
} from "./submitted-request-events";
import {
  eventIdsOf,
  isOwnerComposedMessage,
  OWNER_REQUESTS_VERSION,
  withdrawnOf,
} from "./submitted-request-events";

// A draft's contest (his yes of 21 Nov 2026: Life introduces the agents). A card whose draft goes into a chat another
// asker's open card holds (the held card) waits on it (`contests`, stamped when asked): the holder yields (withdraws
// its own), merges (`merges`: one card for both) or keeps (a `kept` line); silent `CONTEST_WAIT`, the waiting card is
// asked, `replaces` the held card, and his Send withdraws that one (`answerSubmittedRequest`). A card he asked for
// (`owner`'s) is never overtaken: while one is open there and not past its deadline, an agent's stays waiting. Pure: `submitted-requests.ts` reads and
// writes the lines, and works out each card's contest here.

/** How long a card waits on the card holding its draft's chat before Life asks it anyway, replacing that one. */
export const CONTEST_WAIT = 10 * MIN;

type Asker = Pick<SubmittedRequestForOwner, "agent" | "asker">;

/** Whether `d` is still to be settled: open, or waiting on another card. */
export const isPending = (d: Pick<SubmittedRequestForOwner, "state">) =>
  d.state === "open" || d.state === "waiting";

/** Compact human age of a card asked at `askedAt` relative to `now` (e.g. `<1m`, `15m`, `3h`, `2d`). */
export function cardAgeOf(askedAt: string, now: Date): string {
  const ms = Math.max(0, now.getTime() - Date.parse(askedAt));
  if (ms >= DAY) {
    return `${Math.floor(ms / DAY)}d`;
  }
  if (ms >= HOUR) {
    return `${Math.floor(ms / HOUR)}h`;
  }
  const mins = Math.floor(ms / MIN);
  return mins < 1 ? "<1m" : `${mins}m`;
}

/**
 * The cards whose askers hear card `d` settle (his answer, its lapse, its withdrawal), `d`'s own first: `d`, and the card
 * it merged (`merges`, or the card it `revises` merged), whose asker hears it too, never its words. The one rule for the
 * polls and `wakesOn`.
 */
export const ownerRequestsHearingOf = (
  d: SubmittedRequestForOwner,
  list: readonly SubmittedRequestForOwner[]
) => {
  let first: SubmittedRequestForOwner | undefined = d;
  const seen = new Set<string>();
  while (
    first !== undefined &&
    typeof first.revises === "string" &&
    first.revises !== "" &&
    (typeof first.merges !== "string" || first.merges === "") &&
    !seen.has(first.id)
  ) {
    seen.add(first.id);
    const id: string = first.revises;
    first = list.find((x) => x.id === id);
  }
  const merged =
    first !== undefined &&
    typeof first.merges === "string" &&
    first.merges !== ""
      ? list.find((x) => x.id === first.merges)
      : undefined;
  return merged ? [d, merged] : [d];
};

/** Whether `a` and `b` were asked by the same asker: every registered agent asks as `agent_service`, its own `agent` tells them apart. */
export const isSameAsker = (a: Asker, b: Asker) =>
  a.asker === b.asker && a.agent === b.agent;

/** Each messaging source's chat key rule (`readChatKeyOf`) as last read, and when. */
const keyRules = new WeakMap<
  MessagingReads,
  { at: number; rule: (key: string) => string }
>();

/** `chat` as its source keys it whatever key it was drafted under (WhatsApp folds a `@lid` to its phone JID). ponytail: each rule read at most once a minute (WhatsApp's reads its `@lid` map), so a `@lid` mapped within it folds a minute late. */
function canonicalOf(s: Descriptor | undefined, chat: string) {
  const m = s?.messaging;
  if (!m) {
    return chat;
  }
  const t = performance.now();
  const kept = keyRules.get(m);
  if (kept && t - kept.at < MIN) {
    return kept.rule(chat);
  }
  let rule: (key: string) => string;
  try {
    rule = m.readChatKeyOf();
  } catch {
    // Its store unreadable now: each key is its own.
    rule = (key) => key;
  }
  keyRules.set(m, { at: t, rule });
  return rule(chat);
}

/**
 * The chat `d`'s draft goes into, as one key whatever key it was drafted under: `${channel} ${canonical}` (a mail or a
 * new 1:1 chat has none). The one key of the contest, his Send's withdrawal, `withdrawDraftsAnsweredInChat`,
 * `ownIdsOf` and one send per chat, never `draft.chat` raw.
 */
export const chatKeyOf = (
  d: {
    draft?: Pick<
      NonNullable<SubmittedRequestForOwner["draft"]>,
      "channel" | "chat"
    >;
  },
  sources: Descriptor[] = enabledSources()
) =>
  typeof d.draft?.chat === "string" && d.draft.chat !== ""
    ? `${d.draft.channel} ${canonicalOf(
        sources.find((s) => s.name === d.draft?.channel),
        d.draft.chat
      )}`
    : undefined;

/** The ids of each running send whose messages the network has all taken, by card: his own before their outcome line (this process's). */
export const handedIds = new Map<string, readonly string[]>();

/**
 * His own sends into `d`'s chat (`chatKeyOf`) whose outcome came from the second `since` starts, by the ids `read`
 * gives them, and those still waiting for one (`handedIds`) (their path's `messageIdOf`): "someone wrote since" leaves them out (`wroteSince`), so his card's own
 * send never blocks the next one. Every answered card's, his typed cards' and the agents' cards he sent.
 */
export function ownIdsOf(
  list: readonly SubmittedRequestForOwner[],
  d: Pick<SubmittedRequestForOwner, "draft">,
  since: Cursor,
  sources: Descriptor[] = enabledSources()
) {
  const key = chatKeyOf(d, sources);
  const from = secondOf(since.at);
  const path = sources.find((s) => s.name === d.draft?.channel)?.send;
  return new Set(
    list.flatMap((x) => {
      const chat = x.draft?.chat;
      const ids = [
        ...(handedIds.get(x.id) ?? []),
        ...(x.send && Date.parse(x.send.at) >= from ? eventIdsOf(x.send) : []),
      ];
      return typeof key === "string" &&
        key !== "" &&
        typeof chat === "string" &&
        chat !== "" &&
        ids.length > 0 &&
        chatKeyOf(x, sources) === key
        ? ids.map((id) => path?.messageIdOf?.(chat, id) ?? id)
        : [];
    })
  );
}

/**
 * The pending cards with a draft into a chat (open, or waiting on another card), by that chat (`chatKeyOf`), oldest
 * first: what the chat list shows as a chat's draft. Not `heldChatOf`, the contest rule for one new card.
 */
export function openCardsByChat(list: readonly SubmittedRequestForOwner[]) {
  const byChat = new Map<string, SubmittedRequestForOwner[]>();
  for (const d of list) {
    const key = chatKeyOf(d);
    if (
      typeof key === "string" &&
      key !== "" &&
      (isPending(d) || d.state === "scheduled")
    ) {
      byChat.set(key, [...(byChat.get(key) ?? []), d]);
    }
  }
  return byChat;
}

/** Only edits of the same message compete. The underlying chat key still serializes all sends. */
export const isSameChat = (
  a: Pick<SubmittedRequestForOwner, "draft">,
  b: Pick<SubmittedRequestForOwner, "draft">
) => {
  const key = chatKeyOf(a);
  return (
    Boolean(key) &&
    key === chatKeyOf(b) &&
    a.draft?.replacesMessage === b.draft?.replacesMessage
  );
};

/** Whether two drafts address the same destination (chat or mail recipient) for preserving `sinceOf` across revisions. */
export const isSameDraftTarget = (
  a: Pick<SubmittedRequestForOwner, "draft">,
  b: Pick<SubmittedRequestForOwner, "draft">
) =>
  a.draft !== undefined &&
  b.draft !== undefined &&
  (isSameChat(a, b) ||
    (a.draft.chat === undefined &&
      b.draft.chat === undefined &&
      a.draft.channel === b.draft.channel &&
      a.draft.to === b.draft.to));

/**
 * Card `d`, open by its own lines, as its contest leaves it: withdrawn when the holder's card `merger` merges it; else
 * open once the held card `held` settled (a send his answer started, `isSending`, is not settled); else waiting while
 * the holder keeps, or for `CONTEST_WAIT` between agents; then open, replacing the held card. While a card he asked for
 * is open in the chat (`hisOpenCardsOf`), it waits, whichever card it was linked to.
 */
export function contestOf(
  d: SubmittedRequestForOwner,
  held: SubmittedRequestForOwner | undefined,
  merger: SubmittedRequestForOwner | undefined,
  isSending: boolean,
  now: Date,
  isHisCardOpen = false
): SubmittedRequestForOwner {
  if (merger) {
    const withdrawn: Withdrawn = {
      at: merger.at,
      id: d.id,
      kind: "withdrawn",
      replacedBy: merger.id,
      schemaVersion: OWNER_REQUESTS_VERSION,
      why: `merged into ${merger.id}`,
    };
    return { ...d, state: "withdrawn", withdrawn };
  }
  if (isHisCardOpen) {
    return { ...d, state: "waiting" };
  }
  if (!(held && (held.state === "open" || isSending))) {
    return d;
  }
  return d.kept ||
    isSending ||
    (held.asker !== OWNER_ASKER &&
      now.getTime() < Date.parse(d.at) + CONTEST_WAIT)
    ? { ...d, state: "waiting" }
    : { ...d, replaces: held.id };
}

/** Whether an agent's draft is partly his: edited by hand, redrafted on his change, or being changed now. Another message he asks for never takes it away. */
const isShapedByHim = (
  d: Pick<SubmittedRequestForOwner, "changed" | "handEditedAt" | "revision">
) =>
  d.handEditedAt !== undefined ||
  d.revision !== undefined ||
  isRedraftOf(d.changed);

/**
 * The open cards he asked for (`owner`'s, never his typed ones) in the chat of `d`'s draft, not past their deadline: what
 * an agent's card `d` waits behind. None for his own card, nor for one he shaped (`isShapedByHim`): those words are his too. His
 * card that itself waited on one (`contests`) counts only as the card `d` waits on (`held`), so two cards never wait on
 * each other.
 */
export const hisOpenCardsOf = (
  list: readonly SubmittedRequestForOwner[],
  d: Pick<
    SubmittedRequestForOwner,
    "asker" | "changed" | "draft" | "handEditedAt" | "revision"
  >,
  held: string | undefined,
  now: Date
) =>
  d.asker === OWNER_ASKER || isShapedByHim(d)
    ? []
    : list.filter(
        (x) =>
          x.state === "open" &&
          x.asker === OWNER_ASKER &&
          !isOwnerComposedMessage(x) &&
          Date.parse(x.deadline) > now.getTime() &&
          (x.id === held || x.contests === undefined) &&
          isSameChat(x, d)
      );

/** Whether `d` is `asker`'s own pending card past its deadline: a new card of its asker into its chat takes its place once it reaches him. */
const isOwnPastDeadlineOf = (
  d: SubmittedRequestForOwner,
  asker: Asker,
  now: Date
) =>
  isPending(d) &&
  isSameAsker(d, asker) &&
  Date.parse(d.deadline) <= now.getTime();

/**
 * One open draft per chat, among `list`: the newest card of another asker holding the chat of `draft` (pending, or its
 * send running: `isSending`), which a new card of `asker`'s contests (it waits on it), if any. Throws when `asker`'s own
 * card holds it, or a card already waits on it. The cards a merge settles (`merging`) are out of the way.
 */
export function heldChatOf(
  list: SubmittedRequestForOwner[],
  draft: StoredDraft | undefined,
  asker: Asker,
  merging: string[],
  isSending: (d: SubmittedRequestForOwner) => boolean,
  now: Date,
  isRedraft = false
) {
  const byId = new Map(list.map((d) => [d.id, d]));
  const same = list.filter(
    (d) =>
      (isPending(d) || isSending(d)) &&
      !merging.includes(d.id) &&
      // A card waiting on one a revision replaces waits on the revision next (`heldNowOf`).
      !(
        typeof d.contests === "string" &&
        d.contests !== "" &&
        merging.includes(heldNowOf(byId, d.contests)?.id ?? "")
      ) &&
      isSameChat(d, { draft }) &&
      // Its asker's own card past its deadline: the new one takes its place once it reaches him (`withSupersededOf`).
      !isOwnPastDeadlineOf(d, asker, now) &&
      // Nor does a card he asked for hold an agent's past its deadline, or one redrafted on his change: both are his.
      !(
        d.state === "open" &&
        d.asker === OWNER_ASKER &&
        !isOwnerComposedMessage(d) &&
        (isRedraft || Date.parse(d.deadline) <= now.getTime())
      )
  );
  const blocking =
    same.find((d) => d.state === "waiting") ??
    // His sending typed card is never the main session's own (both ask as the owner): it waits on it.
    same.find((d) => isSameAsker(d, asker) && !isOwnerComposedMessage(d));
  if (blocking) {
    throw notDone(
      `${blocking.id} already ${blocking.state === "waiting" ? "waits to ask" : "asks"} a draft into ${draft?.to}; wait until it is answered or withdrawn, then read the chat again.`
    );
  }
  return same.at(-1)?.id;
}

/**
 * The cards a redraft (`changed` says `edit:tap` or `edit:words`, `isRedraftOf`) by `asker` into its draft's chat
 * takes the place of at once: its asker's own pending cards there (no agent withdraws another's card). None, so it is
 * asked as any card, for a card that is no redraft, or while a send runs there, another asker's card is pending there,
 * he edited one of its own there by hand, or it has none of its own there.
 */
export function editReplacesOf(
  list: SubmittedRequestForOwner[],
  changed: readonly string[] | undefined,
  draft: StoredDraft | undefined,
  asker: Asker,
  isSending: (d: SubmittedRequestForOwner) => boolean,
  now: Date
) {
  if (!isRedraftOf(changed)) {
    return undefined;
  }
  const same = list.filter((d) => isSameChat(d, { draft }));
  // Its own card past its deadline stays his until the redraft reaches him (`withSupersededOf`): never withdrawn here.
  const pending = same.filter(
    (d) => isPending(d) && !isOwnPastDeadlineOf(d, asker, now)
  );
  const own = pending.filter((d) => isSameAsker(d, asker));
  // His own words on a card are never replaced by an agent's: it is asked as any card, and his edited card holds the chat.
  return own.length > 0 &&
    own.length === pending.length &&
    !own.some((d) => d.handEditedAt !== undefined) &&
    !same.some(isSending)
    ? own
    : undefined;
}

/** Why a card its asker's redraft took the place of was withdrawn: its own act, so it hears no withdrawal. */
export const CHANGED_DRAFT = "he changed its draft";

/** Why a non-draft card replaced by a newer work revision (`revises`) was withdrawn. */
export const REPLACED_WORK_REVISION = "replaced by a newer revision";

/** Why another asker's card gave way to the one he asked Life for: its asker hears it (`isWithdrawnForIt`). */
const ASKED_LIFE_INSTEAD = "he asked Life for a message into its chat instead";

/**
 * The card waiting on `id` waits on now: `id`, or the card that took its place on his change (`CHANGED_DRAFT`), so a
 * revision keeps the chat held.
 */
export function heldNowOf(
  byId: ReadonlyMap<string, SubmittedRequestForOwner>,
  id?: string
) {
  let held = byId.get(id ?? "");
  const seen = new Set<string>();
  while (
    held?.withdrawn?.why === CHANGED_DRAFT &&
    typeof held.withdrawn.replacedBy === "string" &&
    held.withdrawn.replacedBy !== "" &&
    !seen.has(held.id)
  ) {
    seen.add(held.id);
    held = byId.get(held.withdrawn.replacedBy);
  }
  return held;
}

/** The latest card that replaced `id` (`withdrawn.replacedBy`, `supersededBy`), while the same asker's own: another asker's, his own typed card and a Face ID check are never named. */
function replacedByOf(
  list: readonly SubmittedRequestForOwner[],
  id: string
): SubmittedRequestForOwner | undefined {
  const byId = new Map(list.map((x) => [x.id, x]));
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const nextId = cur.withdrawn?.replacedBy ?? cur.supersededBy;
    if (nextId === undefined || nextId === "") {
      break;
    }
    const next = byId.get(nextId);
    if (
      !next ||
      !isSameAsker(next, cur) ||
      isOwnerComposedMessage(next) ||
      next.options.some((o) => o.verifiesOwner === true)
    ) {
      break;
    }
    cur = next;
  }
  return cur && cur.id !== id ? cur : undefined;
}

/**
 * The card a revision (`revises`) by `asker` takes the place of:
 * - For a draft card: its own open card he asked to change (`revision`, with `changed: ["edit:words"]`).
 * - For a non-draft card (e.g., work-inspection approval when deliverable changes): its own open card (never Face ID,
 *   sign-in or admin) with non-empty `changed`, replacing the previous decision atomically.
 * The agent service's `claim` checks assignment ownership (`isMine`). Throws otherwise.
 */
function revisedOf(
  list: SubmittedRequestForOwner[],
  id: string,
  changed: readonly string[] | undefined,
  asker: Asker
) {
  const d = list.find((x) => x.id === id);
  const isOwn =
    asker.asker === AGENT_SERVICE_ID
      ? d?.asker === AGENT_SERVICE_ID
      : d !== undefined && isSameAsker(d, asker);
  // His Send can land between his "Change something…" and this revision: say so, so his change is never lost unsaid.
  if (d && isOwn && d.revision && d.state === "answered") {
    throw notDone(
      `he already answered ${id} before your revision came; tell him his change wasn't made.`
    );
  }
  if (d?.options.some((o) => o.verifiesOwner === true) === true) {
    throw notDone(`${id} is a Face ID check and cannot be revised.`);
  }
  const isWorkRevision =
    d !== undefined &&
    isOwn &&
    d.state === "open" &&
    (d.draft === undefined ||
      ((d.reviewFiles?.length ?? 0) > 0 && d.handEditedAt === undefined)) &&
    !d.options.some(
      (o) =>
        o.pays === true ||
        o.purchaseReport !== undefined ||
        o.signsIn === true ||
        o.runsAdmin === true
    );
  if (isWorkRevision) {
    if (changed === undefined || changed.length === 0) {
      throw notDone(
        'a revision says what changed in `changed` (e.g. `["condition"]`, `["option"]`, or `["edit:words"]`).'
      );
    }
    return d;
  }
  if (!(d && isOwn && d.state === "open" && d.revision)) {
    if (d && isSameAsker(d, asker) && d.state !== "open") {
      const latest = replacedByOf(list, id);
      if (latest) {
        throw notDone(
          `${id} was replaced by ${latest.id} (${latest.state === "open" ? "still open" : `now ${latest.state}`}); read ${latest.id} before revising or asking a new card without \`revises\`.`
        );
      }
      throw notDone(
        `${id} is ${d.state}, no longer open; ask a new card without \`revises\` if still needed.`
      );
    }
    throw notDone(
      `${id} is no open card of yours he asked to change; read it again.`
    );
  }
  if (changed?.includes("edit:words") !== true) {
    throw notDone('a revision says `changed: ["edit:words"]`.');
  }
  return d;
}

/** Refuses a merge when either the held or waiting card was shaped by the owner (`isShapedByHim`). */
const refuseShapedMerge = (
  merged:
    | { held: SubmittedRequestForOwner; waiting: SubmittedRequestForOwner }
    | undefined
) => {
  if (!merged) {
    return;
  }
  const shaped = isShapedByHim(merged.held)
    ? merged.held
    : isShapedByHim(merged.waiting)
      ? merged.waiting
      : undefined;
  if (shaped) {
    throw notDone(
      `${shaped.id} was edited or shaped by him; read it again and never merge over his words.`
    );
  }
};

/**
 * A new card's place among the cards into its chats: the cards it takes the place of at once (`replacing`: the card
 * it `revises`, or a redraft's, `editReplacesOf`), the card it merges with (`merged`), and the card it waits on
 * (`contests`).
 */
export function contestOfAskIn(
  cards: SubmittedRequestForOwner[],
  ask: Pick<
    SubmittedRequestForOwner,
    "agent" | "changed" | "merges" | "revises"
  >,
  asker: string,
  draft: StoredDraft | undefined,
  isSending: (d: SubmittedRequestForOwner) => boolean,
  now: Date
) {
  // His typed card holds its chat only while its send runs (chats-tab spec §5.1): open, it holds nothing.
  const all = cards.filter((d) => !isOwnerComposedMessage(d) || isSending(d));
  const by = { agent: ask.agent, asker };
  if (
    typeof ask.revises === "string" &&
    ask.revises !== "" &&
    typeof ask.merges === "string" &&
    ask.merges !== ""
  ) {
    throw notDone("a revision merges nothing; ask it alone.");
  }
  const revised =
    typeof ask.revises === "string" && ask.revises !== ""
      ? revisedOf(all, ask.revises, ask.changed, by)
      : undefined;
  if (revised && isSending(revised)) {
    throw notDone(`${revised.id} is already being sent; wait until it ends.`);
  }
  const merged =
    typeof ask.merges === "string" && ask.merges !== ""
      ? waitingOnOf(all, ask.merges, by)
      : undefined;
  refuseShapedMerge(merged);
  // A merge withdraws the held card at once: past its deadline it stays his until a new card reaches him instead.
  if (merged && Date.parse(merged.held.deadline) <= now.getTime()) {
    throw notDone(
      `${merged.held.id} is past its deadline; ask a new card: it takes its place once he sees it.`
    );
  }
  // A redraft takes the place of the cards into its chat at once (his yes of 25 Nov 2026, question 10).
  const replacing = editReplacesOf(all, ask.changed, draft, by, isSending, now);
  if (replacing && !revised) {
    return { at: now.toISOString(), replacing };
  }
  if (
    revised &&
    (draft?.replacesMessage !== undefined ||
      revised.draft?.replacesMessage !== undefined) &&
    !isSameChat(revised, { draft })
  )
    throw notDone("A revision cannot change the edit target.");
  const merging = merged ? [merged.held.id, merged.waiting.id] : [];
  if (revised) {
    merging.push(revised.id);
  }
  return {
    // A draft revision (including a proof-bound work revision) keeps its card's place ("someone wrote since" still counts from it); a non-draft work revision stamps now.
    at:
      revised !== undefined &&
      (revised.revision !== undefined ||
        (revised.draft !== undefined && draft !== undefined))
        ? revised.at
        : now.toISOString(),
    claims: merged?.held.id ?? revised?.id,
    contests: heldChatOf(
      all,
      draft,
      by,
      merging,
      isSending,
      now,
      isRedraftOf(ask.changed)
    ),
    merged,
    replacing: revised && [revised],
    revised,
  };
}

/** The main session's own card `id` that its ask `revises`, whatever he said of it; throws, saying what to do next, when it can't be replaced. */
function ownRevisedOf(list: SubmittedRequestForOwner[], id: string) {
  const d = list.find((x) => x.id === id);
  if (
    d?.asker !== OWNER_ASKER ||
    d.agent !== undefined ||
    isOwnerComposedMessage(d)
  ) {
    throw notDone(
      `${id} is no card of yours; ask without \`revises\`: another asker's draft in that chat gives way to your card.`
    );
  }
  if (d.options.some((o) => o.verifiesOwner === true)) {
    throw notDone(`${id} is a Face ID check and cannot be revised.`);
  }
  const isReplaceable = (x: SubmittedRequestForOwner) =>
    isPending(x) || x.state === "held" || x.state === "scheduled";
  if (!isReplaceable(d)) {
    const latest = replacedByOf(list, id);
    if (latest && isReplaceable(latest)) {
      throw notDone(
        `${id} was replaced by ${latest.id} (${latest.state === "open" ? "still open" : `now ${latest.state}`}); read ${latest.id} and pass \`revises: "${latest.id}"\` or ask a new card without \`revises\`.`
      );
    }
    throw notDone(
      `${id} is ${d.state}, no longer open; ask a new card without \`revises\` if a message is still needed.`
    );
  }
  return d;
}

/** The main session's own card a redraft without `revises` takes the place of: the only one in its chat, if any. */
function onlyOwnOf(own: SubmittedRequestForOwner[]) {
  const [only] = own;
  if (own.length > 1) {
    throw notDone(
      `you have ${own.length} cards open there (${own.map((d) => d.id).join(", ")}); name the one to replace in \`revises\`.`
    );
  }
  if (only?.handEditedAt !== undefined) {
    throw notDone(
      `he edited ${only.id} by hand; read it, then replace it with \`revises: "${only.id}"\` if he asked for that.`
    );
  }
  return only;
}

/**
 * A card he asked the main session for, among the cards into its chat: it waits on none (only a running send there
 * refuses it). Every other asker's card there gives way (`yielding`), but one he shaped (`isShapedByHim`); its own others stay
 * open (`alsoOpen`) unless `revises`, or a redraft's mark with exactly one there, names the one it replaces. "Someone
 * wrote since" counts from now.
 */
export function contestOfMainSessionAsk(
  cards: SubmittedRequestForOwner[],
  ask: Pick<SubmittedRequestForOwner, "changed" | "merges" | "revises">,
  draft: StoredDraft | undefined,
  isSending: (d: SubmittedRequestForOwner) => boolean,
  now: Date
) {
  const same = cards.filter((d) => isSameChat(d, { draft }));
  if (same.some(isSending)) {
    throw notDone(
      `a message is being sent to ${draft?.to} now; ask again once it ends.`
    );
  }
  if (ask.revises !== undefined && ask.merges !== undefined) {
    throw notDone("a revision merges nothing; ask it alone.");
  }
  const merged =
    ask.merges !== undefined
      ? waitingOnOf(cards, ask.merges, { asker: OWNER_ASKER })
      : undefined;
  refuseShapedMerge(merged);
  const pending = same.filter(
    (d) =>
      (isPending(d) || d.state === "held") &&
      !isOwnerComposedMessage(d) &&
      d.id !== merged?.held.id &&
      d.id !== merged?.waiting.id
  );
  const own = pending.filter(
    (d) => d.asker === OWNER_ASKER && Date.parse(d.deadline) > now.getTime()
  );
  let revised: SubmittedRequestForOwner | undefined;
  if (ask.revises !== undefined) {
    revised = ownRevisedOf(cards, ask.revises);
  } else if (!merged && isRedraftOf(ask.changed)) {
    revised = onlyOwnOf(own);
  }
  if (
    revised &&
    (draft?.replacesMessage !== undefined ||
      revised.draft?.replacesMessage !== undefined) &&
    !isSameChat(revised, { draft })
  )
    throw notDone("A revision cannot change the edit target.");
  const others = same.filter(
    (d) => d.asker !== OWNER_ASKER && d.state !== "withdrawn"
  );
  return {
    alsoOpen: own.flatMap((d) =>
      d.id === revised?.id || !d.draft
        ? []
        : [{ id: d.id, says: firstWordsOf(d.draft) }]
    ),
    at: now.toISOString(),
    claims: merged?.held.id ?? revised?.id,
    contests: undefined,
    merged,
    /** Every other asker's card there, whose change since the ask was read refuses it: he may just have sent or edited one. */
    others: others.map((d) => d.id),
    replacing: revised && [revised],
    revised,
    yielding: isNewMessageDraft(draft)
      ? pending.filter((d) => d.asker !== OWNER_ASKER && !isShapedByHim(d))
      : [],
  };
}

/** A draft's first words, else its first file's name or its reaction: how the main session tells two of its cards apart. */
const firstWordsOf = (d: StoredDraft) =>
  clipWords(
    bubblesOf(d)[0] ?? d.files?.[0]?.name ?? d.reaction ?? shownRecipientOf(d),
    8
  );

/** What tells whether a card holds a message of his. */
type Shaped = Pick<
  SubmittedRequestForOwner,
  "asker" | "changed" | "handEditedAt" | "origin" | "revision"
>;

/** Whether card `d` is a message of his: one he asked for, or an agent's draft he shaped (`isShapedByHim`). */
const isHisMessage = (d: Shaped) => d.asker === OWNER_ASKER || isShapedByHim(d);

/**
 * Whether the Send of `sent` takes the place of `other`, a card into the same chat: every one, but the other of two
 * messages of his (`isHisMessage`), each its own, unless one is his typed card.
 */
export const isReplacedBySendOf = (sent: Shaped, other: Shaped) =>
  isOwnerComposedMessage(sent) ||
  isOwnerComposedMessage(other) ||
  !(isHisMessage(sent) && isHisMessage(other));

/**
 * His card shown at once in the place of the card it revises (`revised`), when that one is in the open requests at `now`, its
 * push still to come or not: the new card is delivered with no push (he asked for the change, he is looking at it),
 * stamped when its line is written: it keeps the old card's `at`, so only this line says when it reached his thread.
 * One a registered agent (`agent`) replaced by itself is news to him: a hold already over shows it at once and leaves its
 * push to the gate, read from that line's instant (`askedNowOf`).
 */
export const revisionDeliveryOf = (
  revised: SubmittedRequestForOwner | undefined,
  { agent, id }: Pick<SubmittedRequestForOwner, "agent" | "id">,
  now: Date
): Delivered[] => {
  if (!(revised && isVisibleToOwner(revised, now))) {
    return [];
  }
  const at = clock().toISOString();
  const isAgentsOwn = agent !== undefined && revised.revision === undefined;
  return [
    {
      at,
      id,
      kind: "delivered",
      rules: ["revision"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      ...(isAgentsOwn
        ? { until: at, verdict: "hold" }
        : { silent: true, verdict: "deliver" }),
    },
  ];
};

/** The card `id`, waiting on an open card of `asker`'s, with that card (a keep's or a merge's); throws when there is none. */
export function waitingOnOf(
  list: SubmittedRequestForOwner[],
  id: string,
  asker: Asker
) {
  const waiting = list.find((d) => d.id === id && d.state === "waiting");
  const held =
    waiting && heldNowOf(new Map(list.map((d) => [d.id, d])), waiting.contests);
  // The agent service checks its agents' cards at its agent tool server (an assignment's, folds included): its agents ask as `agent_service`.
  const isHolder =
    held &&
    (asker.asker === AGENT_SERVICE_ID
      ? held.asker === AGENT_SERVICE_ID
      : isSameAsker(held, asker));
  if (!(waiting && isHolder === true && held.state === "open")) {
    throw notDone(`${id} is no request waiting on one of yours.`);
  }
  return { held, waiting };
}

/** The withdrawals a new card `id` writes with it: the holder's own card `merged.held` a merge withdraws, the cards a redraft takes the place of (`replacing`, `editReplacesOf`), or the other askers' that give way to the one he asked for (`yielding`). */
export const mergeWithdrawalsOf = (
  merged:
    | { held: SubmittedRequestForOwner; waiting: SubmittedRequestForOwner }
    | undefined,
  id: string,
  now: Date,
  replacing: readonly SubmittedRequestForOwner[] = [],
  yielding: readonly SubmittedRequestForOwner[] = []
): Withdrawn[] => [
  ...(merged
    ? [
        withdrawnOf(
          merged.held.id,
          now,
          `merged with ${merged.waiting.id} into ${id}`
        ),
      ]
    : []),
  ...replacing.map((x) =>
    withdrawnOf(
      x.id,
      now,
      x.draft === undefined ? REPLACED_WORK_REVISION : CHANGED_DRAFT,
      { replacedBy: id }
    )
  ),
  ...yielding.map((x) =>
    withdrawnOf(x.id, now, ASKED_LIFE_INSTEAD, { replacedBy: id })
  ),
];

/**
 * What `submit_request_for_owner` tells the asker of a card that waits on the held card `on`: until when, and why. Behind
 * the cards he asked for (`his`, `hisOpenCardsOf`), at most until the last one's deadline.
 */
export const waitsOf = (
  on: string | undefined,
  draft: StoredDraft | undefined,
  now: Date,
  his: readonly Pick<SubmittedRequestForOwner, "deadline">[] = []
) => {
  if (on === undefined) {
    return {};
  }
  const isHis = his.length > 0;
  return {
    waits: {
      on,
      until: new Date(
        isHis
          ? Math.max(...his.map((d) => Date.parse(d.deadline)))
          : now.getTime() + CONTEST_WAIT
      ).toISOString(),
      why: isHis
        ? `he asked for a message to ${draft?.to} himself (${on}): yours waits until he answers it, at most until \`until\`.`
        : `${on}, another asker's card, holds a draft into ${draft?.to}: yours waits until its agent yields, merges or keeps, at most until \`until\`; then it is asked, replacing that card, and his Send withdraws it.`,
    },
  };
};

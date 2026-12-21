import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { notDone } from "../../core/refused";
import type { Descriptor, MessagingReads } from "../../sources/shared/contract";
import type { Cursor, StoredDraft } from "../asks/draft";
import { secondOf } from "../asks/draft";
import { enabledSources } from "../units/sources";
import { deliveryOf } from "./owner-request-delivery";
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
// asked, `replaces` the held card, and his Send withdraws that one (`answerSubmittedRequest`). Pure: `submitted-requests.ts` reads and
// writes the lines, and works out each card's contest here.

/** How long a card waits on the card holding its draft's chat before Life asks it anyway, replacing that one. */
export const CONTEST_WAIT = 10 * MIN;

type Asker = Pick<SubmittedRequestForOwner, "agent" | "asker">;

/** Whether `d` is still to be settled: open, or waiting on another card. */
export const isPending = (d: Pick<SubmittedRequestForOwner, "state">) =>
  d.state === "open" || d.state === "waiting";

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
  while (first?.revises && !first.merges && !seen.has(first.id)) {
    seen.add(first.id);
    const id: string = first.revises;
    first = list.find((x) => x.id === id);
  }
  const merged = first?.merges
    ? list.find((x) => x.id === first?.merges)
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
  d: Pick<SubmittedRequestForOwner, "draft">,
  sources: Descriptor[] = enabledSources()
) =>
  d.draft?.chat &&
  `${d.draft.channel} ${canonicalOf(
    sources.find((s) => s.name === d.draft?.channel),
    d.draft.chat
  )}`;

/**
 * His own sends into `d`'s chat (`chatKeyOf`) whose outcome came from the second `since` starts, by the ids `read`
 * gives them (their path's `messageIdOf`): "someone wrote since" leaves them out (`wroteSince`), so his card's own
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
      return key &&
        chat &&
        x.send &&
        Date.parse(x.send.at) >= from &&
        chatKeyOf(x, sources) === key
        ? eventIdsOf(x.send).map((id) => path?.messageIdOf?.(chat, id) ?? id)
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
    if (key && isPending(d)) {
      byChat.set(key, [...(byChat.get(key) ?? []), d]);
    }
  }
  return byChat;
}

/** Whether the drafts of `a` and `b` go into the same chat. */
export const isSameChat = (
  a: Pick<SubmittedRequestForOwner, "draft">,
  b: Pick<SubmittedRequestForOwner, "draft">
) => {
  const key = chatKeyOf(a);
  return Boolean(key) && key === chatKeyOf(b);
};

/**
 * Card `d`, open by its own lines, as its contest leaves it: withdrawn when the holder's card `merger` merges it; else
 * open once the held card `held` settled (a send his answer started, `isSending`, is not settled); else waiting while
 * the holder keeps, or for `CONTEST_WAIT`; then open, replacing the held card.
 */
export function contestOf(
  d: SubmittedRequestForOwner,
  held: SubmittedRequestForOwner | undefined,
  merger: SubmittedRequestForOwner | undefined,
  isSending: boolean,
  now: Date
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
  if (!(held && (held.state === "open" || isSending))) {
    return d;
  }
  return d.kept || isSending || now.getTime() < Date.parse(d.at) + CONTEST_WAIT
    ? { ...d, state: "waiting" }
    : { ...d, replaces: held.id };
}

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
  now: Date
) {
  const byId = new Map(list.map((d) => [d.id, d]));
  const same = list.filter(
    (d) =>
      (isPending(d) || isSending(d)) &&
      !merging.includes(d.id) &&
      // A card waiting on one a revision replaces waits on the revision next (`heldNowOf`).
      !(
        d.contests && merging.includes(heldNowOf(byId, d.contests)?.id ?? "")
      ) &&
      isSameChat(d, { draft }) &&
      // Its asker's own card past its deadline: the new one takes its place once it reaches him (`withSupersededOf`).
      !isOwnPastDeadlineOf(d, asker, now)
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
    return;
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
    held.withdrawn.replacedBy &&
    !seen.has(held.id)
  ) {
    seen.add(held.id);
    held = byId.get(held.withdrawn.replacedBy);
  }
  return held;
}

/**
 * The card a revision (`revises`) by `asker` takes the place of: its own open card he asked to change (`revision`; the
 * agent service's agent tool server checks the assignment, `submitAgentRequest`), the new one saying it (`edit:words`). Throws otherwise.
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
  if (!(d && isOwn && d.state === "open" && d.revision)) {
    throw notDone(
      `${id} is no open card of yours he asked to change; read it again.`
    );
  }
  if (!changed?.includes("edit:words")) {
    throw notDone('a revision says `changed: ["edit:words"]`.');
  }
  return d;
}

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
  if (ask.revises && ask.merges) {
    throw notDone("a revision merges nothing; ask it alone.");
  }
  const revised = ask.revises
    ? revisedOf(all, ask.revises, ask.changed, by)
    : undefined;
  const merged = ask.merges ? waitingOnOf(all, ask.merges, by) : undefined;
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
  const merging = merged ? [merged.held.id, merged.waiting.id] : [];
  if (revised) {
    merging.push(revised.id);
  }
  return {
    // A revision keeps its card's place: "someone wrote since" still counts from the card he asked to change.
    at: revised?.at ?? now.toISOString(),
    claims: merged?.held.id ?? revised?.id,
    contests: heldChatOf(all, draft, by, merging, isSending, now),
    merged,
    replacing: revised && [revised],
    revised,
  };
}

/**
 * His card shown at once in the place of the card it revises (`revised`), as that one was: delivered at `now` (its gate
 * passed, or it went ungated past its wait), so the new card is delivered with no push (he is looking at it), stamped
 * when its line is written: it keeps the old card's `at`, so only this line says when it reached his thread.
 */
export const revisionDeliveryOf = (
  revised: SubmittedRequestForOwner | undefined,
  id: string,
  now: Date
) =>
  revised && deliveryOf(revised, now).state === "delivered"
    ? [
        {
          at: clock().toISOString(),
          id,
          kind: "delivered" as const,
          rules: ["revision"],
          schemaVersion: OWNER_REQUESTS_VERSION,
          silent: true,
          verdict: "deliver",
        } satisfies Delivered,
      ]
    : [];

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
  if (!(waiting && isHolder && held?.state === "open")) {
    throw notDone(`${id} is no request waiting on one of yours.`);
  }
  return { held, waiting };
}

/** The withdrawals a new card `id` writes with it: the holder's own card `merged.held` a merge withdraws, or the cards a redraft takes the place of (`replacing`, `editReplacesOf`). */
export const mergeWithdrawalsOf = (
  merged:
    | { held: SubmittedRequestForOwner; waiting: SubmittedRequestForOwner }
    | undefined,
  id: string,
  now: Date,
  replacing: readonly SubmittedRequestForOwner[] = []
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
    withdrawnOf(x.id, now, CHANGED_DRAFT, { replacedBy: id })
  ),
];

/** What `submit_request_for_owner` tells the asker of a card that waits on the held card `on`: until when, and why. */
export const waitsOf = (
  on: string | undefined,
  draft: StoredDraft | undefined,
  now: Date
) =>
  on
    ? {
        waits: {
          on,
          until: new Date(now.getTime() + CONTEST_WAIT).toISOString(),
          why: `${on}, another asker's card, holds a draft into ${draft?.to}: yours waits until its agent yields, merges or keeps, at most until \`until\`; then it is asked, replacing that card, and his Send withdraws it.`,
        },
      }
    : {};

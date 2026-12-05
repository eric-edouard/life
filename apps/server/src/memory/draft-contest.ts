import { MIN } from "../core/clock";
import { DESK_AGENT } from "../core/names";
import { isRedraftOf } from "./card-request";
import {
  DECISIONS_VERSION,
  type Decision,
  type Delivered,
  type Withdrawn,
  withdrawnOf,
} from "./decision-lines";
import type { StoredDraft } from "./draft";

// A draft's contest (his yes of 21 Nov 2026: Life introduces the agents). A card whose draft goes into a chat another
// asker's open card holds (the held card) waits on it (`contests`, stamped when asked): the holder yields (withdraws
// its own), merges (`merges`: one card for both) or keeps (a `kept` line); silent `CONTEST_WAIT`, the waiting card is
// asked, `replaces` the held card, and his Send withdraws that one (`answerDecision`). Pure: `decisions.ts` reads and
// writes the lines, and works out each card's contest here.

/** How long a card waits on the card holding its draft's chat before Life asks it anyway, replacing that one. */
export const CONTEST_WAIT = 10 * MIN;

type Asker = Pick<Decision, "agent" | "asker">;

/** Whether `d` is still to be settled: open, or waiting on another card. */
export const isPending = (d: Pick<Decision, "state">) =>
  d.state === "open" || d.state === "waiting";

/** Whether `d` counts as asked: not withdrawn, or withdrawn because another card took its place (`replacedBy`). An assignment's first such card is its plan (`hasAsked`). */
export const isAsked = (d: Pick<Decision, "state" | "withdrawn">) =>
  d.state !== "withdrawn" || !!d.withdrawn?.replacedBy;

/**
 * The cards whose askers hear card `d` settle (his answer, its lapse, its withdrawal), `d`'s own first: `d`, and the card
 * it merged (`merges`, or the card it `revises` merged), whose asker hears it too, never its words. The one rule for the
 * polls and `wakesOn`.
 */
export const cardsHearingOf = (d: Decision, list: readonly Decision[]) => {
  let first: Decision | undefined = d;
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

/** Whether `a` and `b` were asked by the same asker: every registered agent asks as `desk`, its own `agent` tells them apart. */
const isSameAsker = (a: Asker, b: Asker) =>
  a.asker === b.asker && a.agent === b.agent;

/** The chats `d`'s drafts go into, as keys (a mail or a new 1:1 chat has none). */
const chatKeysOf = (drafts: readonly Pick<StoredDraft, "channel" | "chat">[]) =>
  drafts.flatMap((x) => (x.chat ? [`${x.channel} ${x.chat}`] : []));

/** Whether a draft of `a` and one of `b` go into the same chat: a batch is held and contested per chat. */
export const isSameChat = (
  a: Pick<Decision, "drafts">,
  b: Pick<Decision, "drafts">
) => {
  const chats = new Set(chatKeysOf(b.drafts));
  return chatKeysOf(a.drafts).some((k) => chats.has(k));
};

/** Whether two of `drafts` go into the same chat: the first sent would refuse the next ("someone wrote since"). */
export const isChatTwiceOf = (
  drafts: readonly Pick<StoredDraft, "channel" | "chat">[]
) => {
  const keys = chatKeysOf(drafts);
  return new Set(keys).size < keys.length;
};

/** The chats `drafts` go into, by name, for an asker's words. */
const chatNamesOf = (drafts: readonly StoredDraft[]) =>
  drafts.map((x) => x.to).join(", ");

/**
 * Card `d`, open by its own lines, as its contest leaves it: withdrawn when the holder's card `merger` merges it; else
 * open once the held card `held` settled (a send his answer started, `isSending`, is not settled); else waiting while
 * the holder keeps, or for `CONTEST_WAIT`; then open, replacing the held card.
 */
export function contestOf(
  d: Decision,
  held: Decision | undefined,
  merger: Decision | undefined,
  isSending: boolean,
  now: Date
): Decision {
  if (merger) {
    const withdrawn: Withdrawn = {
      at: merger.at,
      id: d.id,
      kind: "withdrawn",
      replacedBy: merger.id,
      schemaVersion: DECISIONS_VERSION,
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

/**
 * One open draft per chat, among `list`: the newest card of another asker holding a chat of `drafts` (pending, or its
 * send running: `isSending`), which a new card of `asker`'s contests (it waits on it), if any. Throws when `asker`'s own
 * card holds one of them, a card already waits on one, or the new card is a batch (it waits on no card: `contests`
 * names one). The cards a merge settles (`merging`) are out of the way.
 */
export function heldChatOf(
  list: Decision[],
  drafts: StoredDraft[],
  asker: Asker,
  merging: string[],
  isSending: (d: Decision) => boolean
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
      isSameChat(d, { drafts })
  );
  const blocking =
    same.find((d) => d.state === "waiting") ??
    same.find((d) => isSameAsker(d, asker)) ??
    (drafts.length > 1 ? same[0] : undefined);
  if (blocking) {
    throw new Error(
      `Not done: ${blocking.id} already ${blocking.state === "waiting" ? "waits to ask" : "asks"} a draft into ${chatNamesOf(drafts)}; wait until it is answered or withdrawn, then read the chat again.`
    );
  }
  return same.at(-1)?.id;
}

/**
 * The cards a redraft (`changed` says `edit:tap` or `edit:words`, `isRedraftOf`) by `asker` into its drafts' chats
 * takes the place of at once: its asker's own pending cards there (no agent withdraws another's card). None, so it is
 * asked as any card, for a card that is no redraft, or while a send runs there, another asker's card is pending there,
 * or it has none of its own there.
 */
export function editReplacesOf(
  list: Decision[],
  changed: readonly string[] | undefined,
  drafts: StoredDraft[],
  asker: Asker,
  isSending: (d: Decision) => boolean
) {
  if (!isRedraftOf(changed)) {
    return;
  }
  const same = list.filter((d) => isSameChat(d, { drafts }));
  const pending = same.filter(isPending);
  const own = pending.filter((d) => isSameAsker(d, asker));
  return own.length > 0 &&
    own.length === pending.length &&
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
export function heldNowOf(byId: ReadonlyMap<string, Decision>, id?: string) {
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
 * desk's door checks the assignment, `askDecision`), the new one saying it (`edit:words`). Throws otherwise.
 */
function revisedOf(
  list: Decision[],
  id: string,
  changed: readonly string[] | undefined,
  asker: Asker
) {
  const d = list.find((x) => x.id === id);
  const isOwn =
    asker.asker === DESK_AGENT
      ? d?.asker === DESK_AGENT
      : d !== undefined && isSameAsker(d, asker);
  // His Send can land between his "Change something…" and this revision: say so, so his change is never lost unsaid.
  if (d && isOwn && d.revision && d.state === "answered") {
    throw new Error(
      `Not done: he already answered ${id} before your revision came; tell him his change wasn't made.`
    );
  }
  if (!(d && isOwn && d.state === "open" && d.revision)) {
    throw new Error(
      `Not done: ${id} is no open card of yours he asked to change; read it again.`
    );
  }
  if (!changed?.includes("edit:words")) {
    throw new Error('Not done: a revision says `changed: ["edit:words"]`.');
  }
  return d;
}

/**
 * A new card's place among the cards into its chats: the cards it takes the place of at once (`replacing`: the card
 * it `revises`, or a redraft's, `editReplacesOf`), the card it merges with (`merged`), and the card it waits on
 * (`contests`).
 */
export function contestOfAskIn(
  all: Decision[],
  ask: Pick<Decision, "agent" | "changed" | "merges" | "revises">,
  asker: string,
  drafts: StoredDraft[],
  isSending: (d: Decision) => boolean,
  now: Date
) {
  const by = { agent: ask.agent, asker };
  if (ask.revises && ask.merges) {
    throw new Error("Not done: a revision merges nothing; ask it alone.");
  }
  const revised = ask.revises
    ? revisedOf(all, ask.revises, ask.changed, by)
    : undefined;
  // A redraft takes the place of the cards into its chat at once (his yes of 25 Nov 2026, question 10).
  const replacing = editReplacesOf(all, ask.changed, drafts, by, isSending);
  if (replacing && !revised) {
    return { at: now.toISOString(), replacing };
  }
  const merged = ask.merges ? waitingOnOf(all, ask.merges, by) : undefined;
  const merging = merged ? [merged.held.id, merged.waiting.id] : [];
  if (revised) {
    merging.push(revised.id);
  }
  return {
    // A revision keeps its card's place: "someone wrote since" still counts from the card he asked to change.
    at: revised?.at ?? now.toISOString(),
    claims: merged?.held.id ?? revised?.id,
    contests: heldChatOf(all, drafts, by, merging, isSending),
    merged,
    replacing: revised && [revised],
    revised,
  };
}

/**
 * His card shown at once in the place of the card it revises (`revised`), as that one was: its gate passed, so the new
 * card is delivered with no push (he is looking at it).
 */
export const revisionDeliveryOf = (
  revised: Decision | undefined,
  id: string,
  now: Date
) =>
  revised?.delivered?.verdict === "deliver"
    ? [
        {
          at: now.toISOString(),
          id,
          kind: "delivered" as const,
          rules: ["revision"],
          schemaVersion: DECISIONS_VERSION,
          silent: true,
          verdict: "deliver",
        } satisfies Delivered,
      ]
    : [];

/** The card `id`, waiting on an open card of `asker`'s, with that card (a keep's or a merge's); throws when there is none. */
export function waitingOnOf(list: Decision[], id: string, asker: Asker) {
  const waiting = list.find((d) => d.id === id && d.state === "waiting");
  const held =
    waiting && heldNowOf(new Map(list.map((d) => [d.id, d])), waiting.contests);
  // The desk checks its agents' cards at its door (an assignment's, folds included): its agents ask as `desk`.
  const isHolder =
    held &&
    (asker.asker === DESK_AGENT
      ? held.asker === DESK_AGENT
      : isSameAsker(held, asker));
  if (!(waiting && isHolder && held?.state === "open")) {
    throw new Error(`Not done: ${id} is no card waiting on one of yours.`);
  }
  return { held, waiting };
}

/** The withdrawals a new card `id` writes with it: the holder's own card `merged.held` a merge withdraws, or the cards a redraft takes the place of (`replacing`, `editReplacesOf`). */
export const mergeWithdrawalsOf = (
  merged: { held: Decision; waiting: Decision } | undefined,
  id: string,
  now: Date,
  replacing: readonly Decision[] = []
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

/** What `request_decision` tells the asker of a card that waits on the held card `on`: until when, and why. */
export const waitsOf = (
  on: string | undefined,
  drafts: StoredDraft[],
  now: Date
) =>
  on
    ? {
        waits: {
          on,
          until: new Date(now.getTime() + CONTEST_WAIT).toISOString(),
          why: `${on}, another asker's card, holds a draft into ${chatNamesOf(drafts)}: yours waits until its agent yields, merges or keeps, at most until \`until\`; then it is asked, replacing that card, and his Send withdraws it.`,
        },
      }
    : {};

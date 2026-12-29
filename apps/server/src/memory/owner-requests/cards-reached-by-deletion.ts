import { refKeyOf, sourceRefOf } from "../corrections/deletions";
import { lifeRefsOf } from "../refs/refs";
import { isOwnerComposedMessage } from "./submitted-request-events";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { actDueOf } from "./submitted-request-state";

// Which cards a deletion reaches, from what each card recorded it was written from. Never from its words: a card that
// recorded nothing is only named to him (`unlinked`).

/** What a deletion took, as cards are matched to it. */
export interface DeletedSources {
  /** The thread entries he deletes, as their told asks' ids (`answersAsk`). */
  asks: ReadonlySet<string>;
  /** His named refs and what they reach (facts, units), as `refKeyOf` spells them. */
  refs: ReadonlySet<string>;
  /** Each matter reached, as folded now: when its oldest deleted source was said (ms), or -Infinity for one he named. */
  matters: ReadonlyMap<string, number>;
}

type Card = SubmittedRequestForOwner;

/** What card `d` recorded it rests on, its matter aside: its step, its context's links and the message its draft answers, edits or forwards. */
const sourcesOfCard = ({ context, draft, subject }: Card): string[] => [
  ...(subject === undefined ? [] : [subject]),
  ...lifeRefsOf(context),
  ...[
    draft?.onMessage,
    draft?.replacesMessage,
    draft?.forwards?.message,
  ].flatMap((id) =>
    id === undefined ? [] : [sourceRefOf(draft?.channel, id)]
  ),
];

const isReachedAlone = (d: Card, gone: DeletedSources): boolean => {
  if (gone.refs.has(d.id)) {
    return true;
  }
  // What he typed is his own words: it goes only when he names it.
  if (isOwnerComposedMessage(d)) {
    return false;
  }
  // A source said after the card was asked can't have fed it.
  const said = d.matter === undefined ? undefined : gone.matters.get(d.matter);
  return (
    (said !== undefined && said <= Date.parse(d.at)) ||
    (d.answersAsk !== undefined && gone.asks.has(d.answersAsk)) ||
    sourcesOfCard(d).some((r) => gone.refs.has(refKeyOf(r)))
  );
};

/** The states a card may still be sent from, or come back to be: what a deletion withdraws. */
export const isWithdrawable = ({ state }: Card) =>
  state === "open" ||
  state === "waiting" ||
  state === "held" ||
  state === "sent_back";

/**
 * The cards of `cards` a deletion reaches, in their order: `reached`, every one, whatever its state; `withdrawn`, those it
 * takes back; `sending`, those his Send already took; `unlinked`, the open drafts that recorded no source, which stay.
 * A card that revises, merges or finishes another is the same draft: one reached, all are. Pure.
 */
export function cardsReachedOf(cards: readonly Card[], gone: DeletedSources) {
  const linked = new Map<string, string[]>();
  const link = (a: string, b: string) =>
    linked.set(a, [...(linked.get(a) ?? []), b]);
  for (const d of cards) {
    for (const other of [d.revises, d.merges, d.remainderOf]) {
      if (other !== undefined) {
        link(d.id, other);
        link(other, d.id);
      }
    }
  }
  const ids = new Set(
    cards.filter((d) => isReachedAlone(d, gone)).map((d) => d.id)
  );
  // A set grows while it is read: each card found brings the ones linked to it.
  for (const id of ids) {
    for (const other of linked.get(id) ?? []) {
      ids.add(other);
    }
  }
  const reached = cards.filter((d) => ids.has(d.id));
  return {
    reached,
    sending: reached.filter(
      (d) => d.state === "answered" && actDueOf(d) === "send" && !d.send
    ),
    unlinked: cards.filter(
      (d) =>
        d.state === "open" &&
        d.draft !== undefined &&
        !ids.has(d.id) &&
        !isOwnerComposedMessage(d) &&
        d.matter === undefined &&
        d.answersAsk === undefined &&
        sourcesOfCard(d).length === 0
    ),
    withdrawn: reached.filter(isWithdrawable),
  };
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** What a deletion does to his cards, one plain sentence each, the same on every screen that asks him to confirm it. */
export const cardLinesOf = ({
  sending,
  unlinked,
  withdrawn,
}: Pick<
  ReturnType<typeof cardsReachedOf>,
  "sending" | "unlinked" | "withdrawn"
>): string[] => {
  const edited = withdrawn.filter((d) => d.handEditedAt !== undefined).length;
  const his =
    edited === 0
      ? ""
      : ` You edited ${withdrawn.length === 1 ? "it" : `${edited} of them`}.`;
  return [
    ...(withdrawn.length > 0
      ? [`This also withdraws ${count(withdrawn.length, "card")}.${his}`]
      : []),
    ...(sending.length > 0
      ? [
          `${count(sending.length, "message")} ${sending.length === 1 ? "is" : "are"} already being sent.`,
        ]
      : []),
    ...(unlinked.length > 0
      ? [
          `${count(unlinked.length, "open draft")} ${unlinked.length === 1 ? "stays" : "stay"}. Life can’t tell if ${unlinked.length === 1 ? "it uses" : "they use"} this.`,
        ]
      : []),
  ];
};

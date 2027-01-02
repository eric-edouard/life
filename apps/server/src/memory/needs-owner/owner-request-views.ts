import { isReviewFileReadableFast } from "../asks/review-files";
import { matterBookStampOf } from "../matters/matters";
import type { Fix } from "../owner-requests/fix-owner-requests";
import { eventTargetOf } from "../owner-requests/owner-request-add";
import { draftVersionOf } from "../owner-requests/owner-request-version";
import type {
  HeldRead,
  RequestForOwner,
  RequestHoldersById,
} from "../owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { atOrganizationPairOf } from "../people/at-organization";
import { samePersonPairOf } from "../people/same-person";
import { dayNow } from "../time/zone-store";
import { CHECKS_READ } from "./owner-request-poll-slices";
import type { BaseProjection } from "./owner-request-poll-slices";

/** Checks in the order they were asked, the newest last (a matter's thread stacks them so); Life's own guesses, never asked (`at` null), after. */
export const byAsked = (
  a: Pick<RequestForOwner, "at">,
  b: Pick<RequestForOwner, "at">
) =>
  Number(a.at === null) - Number(b.at === null) ||
  (a.at !== null && b.at !== null ? Date.parse(a.at) - Date.parse(b.at) : 0);

/** The requests for the owner about matter `id`: every kind, open matters they ride on and the one holding their subject (an ending is about a matter that reads probably done). */
export const requestsOnMatterOf = <
  C extends Pick<RequestForOwner, "matter" | "ridesOn">,
>(
  list: readonly C[],
  id: string
) =>
  list.filter((c) => c.matter?.id === id || c.ridesOn.matterIds.includes(id));

/** The people and organizations a check is about: who it may be (`likelyPeople`, never a guess's `suggestedPeople`), and the person refs its `ref` and
 * `subject` name (a guessed person's own ref, the pair a same person or an at organization card joins, the person a voice is guessed to be). Pure. */
type CheckParties = Pick<RequestForOwner, "likelyPeople" | "ref" | "subject">;
const partiesOf = (c: CheckParties) =>
  [
    ...c.likelyPeople.map((p) => p.ref),
    c.ref,
    c.subject ?? "",
    ...Object.values(samePersonPairOf(c.ref)),
    ...Object.values(atOrganizationPairOf(c.ref)),
  ].filter((r) => r.startsWith("person:"));

/**
 * The open requests for the owner on no matter (`matter` null; one on a matter reaches its people through the matter's row), by each
 * party they are about now (`partiesOf`, folded by `canon`): a person's or an organization's read lists them, and their
 * row's `needsYou` counts them. Pure.
 */
export function requestsWithoutMatterByPartyOf<
  C extends CheckParties & Pick<RequestForOwner, "matter">,
>(list: readonly C[], canon: (ref: string) => string) {
  const by = new Map<string, C[]>();
  for (const c of list) {
    for (const ref of new Set(c.matter ? [] : partiesOf(c).map(canon))) {
      let bucket = by.get(ref);
      if (!bucket) {
        bucket = [];
        by.set(ref, bucket);
      }
      bucket.push(c);
    }
  }
  return by;
}

/** Currently-future `askAgainAt` timestamps across open matters, steps, and submitted requests, and their drafts' `sendAt`, so the open requests cache key rotates once the earliest shown one passes. */
export const activeAskAgainKeyOf = (
  storedMatters: readonly BaseProjection["storedMatters"][number][],
  requestsForOwner: readonly SubmittedRequestForOwner[],
  now: Date
) => {
  const nowMs = now.getTime();
  const active = new Set<string>();
  const add = (at: string | null | undefined) => {
    if (at !== null && at !== undefined && at !== "") {
      const ms = Date.parse(at);
      if (Number.isFinite(ms) && ms > nowMs) {
        active.add(at);
      }
    }
  };
  for (const m of storedMatters) {
    add(m.askAgainAt);
    for (const s of m.steps) {
      if (s.ending === undefined) {
        add(s.askAgainAt);
      }
    }
  }
  for (const d of requestsForOwner) {
    add(d.askAgainAt);
    add(d.sendAt);
  }
  return [...active].sort((a, b) => a.localeCompare(b)).join(",");
};

export const ownerRequestsKeyOf = (
  held: HeldRead | null,
  requestsForOwner: readonly SubmittedRequestForOwner[],
  holders: RequestHoldersById,
  fixes: readonly Fix[],
  contactStores: readonly string[]
) =>
  JSON.stringify([
    // The question too: a PIN Life got for a sign-in changes it under the same ref; budgetMonthly changes fix:budget's cardVersion.
    fixes.map((f) => [f.ref, f.question, f.budgetMonthly]),
    // His Contacts, which the at organization cards read (`readAtOrganizationPairs`).
    matterBookStampOf([...CHECKS_READ, ...contactStores]),
    dayNow(),
    requestsForOwner.map((d) => [
      d.id,
      d.revision?.at ?? "",
      eventTargetOf(d),
      // The whole draft (every bubble, its files, its reply), and his newest edit of it in place.
      d.draft ? draftVersionOf(d.draft) : "",
      d.handEditedAt ?? "",
      d.askAgainAt ?? "",
      d.sendAt ?? "",
      d.reviewFiles?.map((f) => [
        f.id,
        f.sha256,
        isReviewFileReadableFast(f),
      ]) ?? null,
    ]),
    held && [held.stamp, holders],
  ]);

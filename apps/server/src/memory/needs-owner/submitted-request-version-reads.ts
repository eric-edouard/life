import { readMatterBookAndRecords } from "../matters/matters";
import type { RequestVersionClosure } from "../owner-requests/owner-request-version";
import type { AnswerClosure } from "../owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { isOwnerComposedMessage } from "../owner-requests/submitted-request-events";
import { readPeople } from "../people/read-people";
import { dayNow } from "../time/zone-store";
import { optionClosuresFor, versionClosuresOf } from "./owner-request-context";
import { agentQuestionVersionOf } from "./submitted-request-summary";

/** Per-option `AnswerClosure` map for card `d`; skips matter reads when no option has `ends` and a draft card has no matter or subject. */
const readOptionClosures = async (
  d: Pick<
    SubmittedRequestForOwner,
    "draft" | "matter" | "options" | "origin" | "subject"
  >
): Promise<Map<string, AnswerClosure> | undefined> => {
  const hasDraft = d.draft !== undefined && !isOwnerComposedMessage(d);
  const hasExplicitEnds = d.options.some(
    (o) => o.ends === "matter" || o.ends === "step"
  );
  if (!(hasDraft || hasExplicitEnds)) {
    return undefined;
  }
  const hasMatterRef =
    (d.matter !== undefined && d.matter !== "") ||
    (d.subject !== undefined && d.subject !== "");
  const { book, ownerSteps } =
    hasExplicitEnds || hasMatterRef
      ? await readMatterBookAndRecords(await readPeople(), dayNow())
      : { book: [], ownerSteps: [] };
  return optionClosuresFor(
    {
      group: "agent question",
      hasDraft,
      matter: d.matter,
      options: d.options,
      subject: d.subject,
    },
    book,
    ownerSteps
  );
};

/** What card `d`'s closing options would close, as its `cardVersion` reads them; undefined (no matter read) when no option closes a step or matter and `d` is not a non-typed draft card. */
export const readVersionClosures = async (
  d: Pick<
    SubmittedRequestForOwner,
    "draft" | "matter" | "options" | "origin" | "subject"
  >
): Promise<RequestVersionClosure[] | undefined> =>
  versionClosuresOf(await readOptionClosures(d));

/** `cardVersion` and per-option `AnswerClosure`s of an open `SubmittedRequestForOwner`. */
export const readSubmittedRequestVersionAndClosures = async (
  d: Omit<SubmittedRequestForOwner, "state">
): Promise<{
  cardVersion: string;
  closures: Map<string, AnswerClosure> | undefined;
}> => {
  const closures = await readOptionClosures(d);
  return {
    cardVersion: agentQuestionVersionOf(d, versionClosuresOf(closures)),
    closures,
  };
};

/** `cardVersion` of an open `SubmittedRequestForOwner` (reads matters whenever any option closes a step or matter, or on a non-typed draft card). */
export const readSubmittedRequestVersion = async (
  d: Omit<SubmittedRequestForOwner, "state">
): Promise<string> => agentQuestionVersionOf(d, await readVersionClosures(d));

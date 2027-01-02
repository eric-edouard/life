import { z } from "zod";

import { reportToDeveloper } from "../../core/developer-reporting";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import type { PluginCard } from "../../wire/plugin-card";
import type { AdminUse } from "../asks/admin-command";
import { readAdminUses } from "../asks/admin-command";
import type { Cursor, StoredDraft } from "../asks/draft";
import { adminNeedOf, signInNeedOf } from "../asks/needs";
import type { ReviewFileInput, StoredReviewFile } from "../asks/review-files";
import { readHisMailTo, resolveDraft } from "../owner-requests/draft-ask";
import { contestOfAskIn } from "../owner-requests/draft-contest";
import { FACE_ID_INLINE } from "../owner-requests/owner-request-delivery";
import { RecentOwnerMailWarning } from "../owner-requests/owner-request-preview";
import {
  optionProblemsOf,
  outgoingProblemOf,
  pageHintOf,
  rawContextProblemsOf,
  requestSubmissionProblemsOf,
  timeAndQuestionProblemsOf,
} from "../owner-requests/owner-request-problems";
import {
  Ask,
  draftPartsRefusalOf,
  VERIFIES_OWNER_ONLY_REFUSAL,
} from "../owner-requests/request-submission";
import type { SignInTask } from "../owner-requests/sign-in-refusals";
import {
  adminRefusalFor,
  adminRefusalWordsOf,
  signInRefusalFor,
  signInRefusalWordsOf,
  signInRefusalsOf,
} from "../owner-requests/sign-in-refusals";
import type {
  Delivered,
  RuntimeApproval,
  SubmittedRequestDetails,
  SubmittedRequestForOwner,
} from "../owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../owner-requests/submitted-request-events";
import { isSendingOf } from "../owner-requests/submitted-request-state";
import type { agentQuestionsNow } from "../owner-requests/submitted-requests";

export const isPresent = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  value !== "" &&
  value !== 0;

/** What a writer read of the cards it may withdraw or replace, before its awaits (`cardsSeenNow`): checked again in its turn. */
export type CardsSeen = ReadonlyMap<
  string,
  Omit<SubmittedRequestForOwner, "state">
>;

export interface AgentChecks {
  instructions?: string[];
  sourceVersions?: string;
}

/** Whose a card is (the agent service's claim): handed the subject Life will store, the matter it files the card under, the card's id, the asker's own card a merge withdraws and the card's write, which it runs at once inside its own writes (whose card it is, its matter's sources' stamp), or refuses by throwing. */
export type Claim = (
  subject: string | undefined,
  matter: string | undefined,
  id: string,
  replacing: string | undefined,
  write: (stamps: Pick<SubmittedRequestDetails, "assignment">) => void
) => void;

export interface Held {
  purchaseWorker?: true;
  /** Internally reserved for a plugin action saved before its card becomes visible. */
  requestId?: string;
  /** Agent acknowledged a recent-owner-mail warning and still wants to submit this mail draft. */
  acknowledgeRecentMail?: boolean;
  /** What else refuses this asker's card, read from its raw arguments, reported with the rest in the one refusal (`parseAsk`): an agent's missing `ask` or `recommended`. */
  alsoRefuses: (request: Record<string, unknown>) => string | false | undefined;
  /** The asking assignment: the task an off-matter card belongs to for his sign-in declines (`signInRefusalFor`), and the only asker of a `signin` card. */
  assignment: string;
  /** Bind agent permissions and evidence to the actual destination before submission. */
  checkAgent: (draft?: StoredDraft) => Promise<AgentChecks>;
  claim: Claim;
  /**
   * The main session's submit alone (`agentToolCallerOf`, never told by `asker`: his other apps ask as `owner` too): what
   * its turn already asked, each draft (`draftVersionOf`) with its card, so a retry is no second message. Its card
   * contests nothing, and every other asker's draft into its chat gives way (`contestOfMainSessionAsk`).
   */
  mainSession: { cards: Map<string, string> };
  /** A plugin's approval alone (`requestPluginApproval`): what its card shows of it, written by Life from the manifest. */
  plugin?: PluginCard;
  prefer?: string;
  /** Refuse agent withdrawals on cards with owner hand-edits or active revision requests, checked inside `inOwnerRequestsTurn`. */
  refuseOwnerSteered?: boolean;
  /** Resolves and authorizes `ask.reviewFiles` into stamped private `StoredReviewFile` entries (never trusted raw). */
  resolveReviewFiles?: (
    files: readonly ReviewFileInput[]
  ) => Promise<StoredReviewFile[]>;
  /** A runtime approval card's structured metadata, set by the T3 approval bridge alone. */
  runtimeApproval?: RuntimeApproval;
  /** The cards as its asker first read them, before any await (`cardsSeenNow`): a card it withdraws or replaces that changed since is refused in its write's turn. Taken at the submit's start when not given. */
  seen: CardsSeen;
  /** His typed card's `seenUpTo` (`Cursor`), its chat's newest message his phone showed. */
  seenUpTo: Cursor;
  /** His typed card (`typedRequestOf`), from his phone's token alone (the connector checks the caller): `origin: "typed"` on its asked line, delivered silently in the same append. */
  typed: true;
  /** The main session's card it sends at once on his ask (`sendOnHisAsk`): delivered silently in the same append, never pushed mid-send. */
  silent: true;
  /** Internal to `request_owner_face_id` and `ask_owner_to_unlock_host`: permits a `verifiesOwner` (and `unlocksHost`) option and delivers it immediately so it pushes right away. */
  verifiesOwner: true;
  /** With `verifiesOwner`, asked while his phone's Ask Life shows it inline: held (no push, not in his thread) until this instant. */
  faceIdHeldUntil: string;
  /** Whether this card of a worker's, as it is stored, is one Life sends at once under his standing permission: its push is then held a minute, in the same append, so no look of the gate comes between. */
  isStandingSend: (card: Omit<SubmittedRequestForOwner, "state">) => boolean;
}

/** One `requestForOwner.withdrawn` line for each card withdrawn, by `by` (who withdrew it). */
export const logWithdrawn = (by: string, cards: { id: string }[]) => {
  const closedBy =
    by === "owner" || by === "undo" || by === "expired" || by === "superseded"
      ? by
      : "other";
  for (const { id } of cards) {
    log("requestForOwner.withdrawn", { by, id });
    reportToDeveloper(LIFE_STATE_DIR, {
      event: "card_withdrawn",
      by: closedBy,
    });
  }
};

/** A card's draft with its chat resolved now (`readChat`); refused when its options don't fit what Life can send (`outgoingProblemOf`). */
export async function resolveAskDraft(
  ask: z.infer<typeof Ask>,
  readChat: typeof resolveDraft,
  now: Date,
  onSeen: (since: Cursor) => void
) {
  // Strip optional `styleDigest` if a caller supplied it; communication style is guidance, not a submission gate.
  const { styleDigest: _styleDigest, ...asked } = ask.draft ?? { to: "" };
  const draft = ask.draft && (await readChat(asked, now, undefined, onSeen));
  const outgoingProblem = outgoingProblemOf(ask.options, draft);
  if (outgoingProblem !== false) {
    throw notDone(`${outgoingProblem}.`);
  }
  return draft;
}

/** Whether raw `request.options` carries a `verifiesOwner` or `unlocksHost` field (checked even when another field fails schema parse). */
const hasRawVerifiesOwner = (request: Record<string, unknown>): boolean =>
  Array.isArray(request.options) &&
  request.options.some(
    (o: unknown) =>
      typeof o === "object" &&
      o !== null &&
      ["verifiesOwner", "unlocksHost"].some(
        (mark) => Object.hasOwn(o, mark) && Reflect.get(o, mark) !== undefined
      )
  );

/**
 * A card's ask, checked whole: every problem found goes back in one refusal (its shape's, the rules beyond it, a blank
 * `context` without a draft, `alsoRefuses`'), so the asker fixes them all in one more call, never one per call.
 */
export function parseAsk(
  request: Record<string, unknown>,
  now: Date,
  {
    typed,
    alsoRefuses,
    verifiesOwner,
  }: Pick<Partial<Held>, "typed" | "alsoRefuses" | "verifiesOwner">
): z.infer<typeof Ask> {
  const parsed = Ask.safeParse(request);
  if (parsed.success) {
    const refusal = draftPartsRefusalOf(parsed.data.draft, typed);
    if (refusal !== undefined && refusal !== "") {
      throw new Error(refusal);
    }
  }
  const problems = [
    ...(parsed.success
      ? requestSubmissionProblemsOf(parsed.data, now)
      : [
          ...timeAndQuestionProblemsOf(request, now),
          ...optionProblemsOf(request),
          ...rawContextProblemsOf(request),
        ]),
    !verifiesOwner &&
      hasRawVerifiesOwner(request) &&
      VERIFIES_OWNER_ONLY_REFUSAL,
    request.draft === undefined &&
      !(typeof request.context === "string" && request.context.trim() !== "") &&
      "`context` is required without a `draft`, in Markdown: why you ask, what you tried, with links",
    Array.isArray(request.changed) &&
      request.changed.includes("edit:hand") &&
      "`edit:hand` is his own edit, never an asker's",
    alsoRefuses?.(request),
  ].filter((p): p is string => typeof p === "string" && p !== "");
  if (!parsed.success) {
    const also = problems.length > 0 ? ` Also: ${problems.join("; ")}.` : "";
    throw notDone(
      `${z.prettifyError(parsed.error)}${also}${pageHintOf(request, parsed.error)}`
    );
  }
  if (problems.length > 0) {
    throw notDone(`${problems.join("; ")}.`);
  }
  return parsed.data;
}

/** Warns an agent before publishing a mail draft when the owner already emailed those recipients recently. */
export const warnIfRecentOwnerMail = (
  asker: string,
  ask: z.infer<typeof Ask>,
  now: Date,
  typed: true | undefined,
  isRecentMailAcknowledged: boolean | undefined
) => {
  if (
    asker === OWNER_ASKER ||
    asker === LIFE_ASKER ||
    typed ||
    isRecentMailAcknowledged === true ||
    !ask.draft
  ) {
    return;
  }
  const hisMail = readHisMailTo(ask.draft, now);
  if (hisMail.length > 0) {
    throw new RecentOwnerMailWarning(hisMail);
  }
};

/** Why a `signin` card asked outside a worker's assignment is refused, in words its asker can act on. */
export const SIGN_IN_IS_A_WORKERS =
  "a `signin` card is a worker's, asked on its own assignment: once he signs in, only that worker is woken and can use the site (`read_signed_in_site`, and `act_on_signed_in_site` when `interactive: true`). Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`, or start one with `change_registered_agent` `start`) and let it ask the card";

/** Why an `admin` card asked outside a worker's assignment is refused. */
export const ADMIN_IS_A_WORKERS =
  "an `admin` card is a worker's, asked on its own assignment: only that worker is woken with how the command ended. Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`, or start one with `change_registered_agent` `start`) and let it ask the card";

/** Why a `browser` card asked outside a worker's assignment is refused. */
export const BROWSER_IS_A_WORKERS =
  "a `browser` card is a worker's, asked on its own assignment: only that worker is woken and has the browser. Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`, or start one with `change_registered_agent` `start`) and let it ask the card";

/** Refuses an `admin` card his no on this task already answered, then any not asked on a worker's own assignment. */
export const refuseDeclinedAdmin = (
  needs: z.infer<typeof Ask>["needs"],
  cards: Parameters<typeof adminRefusalFor>[0],
  task: SignInTask
): void => {
  const need = adminNeedOf(needs);
  if (need === undefined) {
    return;
  }
  const declined = adminRefusalFor(cards, task, need.command);
  if (declined !== undefined) {
    throw notDone(adminRefusalWordsOf(declined.id));
  }
  if (task.assignment === undefined) {
    throw notDone(ADMIN_IS_A_WORKERS);
  }
};

/** `needs` with what an `admin` command uses, read now and Life's own (whatever the asker gave). */
export const withAdminUses = async (needs: z.infer<typeof Ask>["needs"]) => {
  const need = adminNeedOf(needs);
  if (need === undefined) {
    return needs;
  }
  let uses: AdminUse[];
  try {
    uses = await readAdminUses(need.command);
  } catch (error: unknown) {
    throw notDone(error instanceof Error ? error.message : String(error));
  }
  return needs?.map((n) => (n === need ? { ...need, uses } : n));
};

/** Refuses a `signin` card his decline on this task already answered (`signInRefusalFor`), with any account or page of that site, whoever asks: a worker, a paired agent or the main session; then any `signin` card not asked on a worker's own assignment (`SIGN_IN_IS_A_WORKERS`). */
export const refuseDeclinedSignIn = (
  needs: z.infer<typeof Ask>["needs"],
  cards: Parameters<typeof signInRefusalsOf>[0],
  task: SignInTask
): void => {
  const need = signInNeedOf(needs);
  const refusal =
    need === undefined
      ? undefined
      : signInRefusalFor(signInRefusalsOf(cards), task, need.url);
  if (refusal !== undefined) {
    throw notDone(signInRefusalWordsOf(refusal));
  }
  // His sign-in serves one worker's turn (`read_signed_in_site`) and wakes that assignment alone: asked by anyone else
  // (the main session, his token, a paired agent), it would sign him in for no one. After his decline, whose words say more.
  if (need !== undefined && task.assignment === undefined) {
    throw notDone(SIGN_IN_IS_A_WORKERS);
  }
};

/** A new card's contest (`contestOfAskIn`); his typed card holds and waits on nothing when asked: it preempts only at his Send (`answerSubmittedRequest`). */
export const askContestOf = (
  ask: z.infer<typeof Ask>,
  asker: string,
  draft: Awaited<ReturnType<typeof resolveAskDraft>>,
  typed: true | undefined,
  now: Date,
  cards: ReturnType<typeof agentQuestionsNow>
) =>
  typed
    ? {
        at: now.toISOString(),
        claims: undefined,
        contests: undefined,
        merged: undefined,
        replacing: undefined,
        revised: undefined,
      }
    : contestOfAskIn(cards, ask, asker, draft, isSendingOf, now);

/** The silent delivery of card `id`, at its ask (`at`): in Life, never pushed. */
export const silentDeliveryOf = (id: string, at: string): Delivered => ({
  at,
  id,
  kind: "delivered",
  schemaVersion: OWNER_REQUESTS_VERSION,
  silent: true,
  verdict: "deliver",
});

/** Card `id`'s delivery at its ask (`at`), its push held by `rule` until `until`. */
export const holdOf = (
  id: string,
  at: string,
  rule: string,
  until: string
): Delivered => ({
  at,
  id,
  kind: "delivered",
  rules: [rule],
  schemaVersion: OWNER_REQUESTS_VERSION,
  until,
  verdict: "hold",
});

/**
 * A Face ID check `id`'s delivery at its ask (`at`): immediate (pushed), so an agent waiting in-turn is never held by the
 * gate; or, shown inline in his phone's Ask Life, held unseen until `heldUntil` (`request_owner_face_id` delivers it then).
 */
export const faceIdDeliveryOf = (
  id: string,
  at: string,
  heldUntil?: string
): Delivered =>
  heldUntil === undefined
    ? {
        at,
        id,
        kind: "delivered",
        rules: ["face id"],
        schemaVersion: OWNER_REQUESTS_VERSION,
        verdict: "deliver",
      }
    : holdOf(id, at, FACE_ID_INLINE, heldUntil);

/** A card's `requestForOwner.asked` line, after the `requestForOwner.withdrawn` lines of the cards it takes the place of. */
export function logAsked(
  ask: z.infer<typeof Ask>,
  asker: string,
  id: string,
  hasDraft: boolean,
  withdrawn: { id: string }[]
) {
  logWithdrawn("merge", withdrawn);
  const options = ask.options.length;
  log("requestForOwner.asked", {
    agent: ask.agent,
    asker,
    draft: hasDraft,
    id,
    options,
  });
}

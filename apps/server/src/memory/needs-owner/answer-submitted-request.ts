import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  answeredAlready,
  cardMoved,
  noLongerOpen,
  notDone,
} from "../../core/refused";
import type { SentFrom } from "../asks/draft";
import { isNewMessageDraft } from "../asks/draft";
import { adminNeedOf, signInNeedOf } from "../asks/needs";
import type { StoredReviewFile } from "../asks/review-files";
import {
  isReviewFileReadableFast,
  readBrokenReviewFile,
} from "../asks/review-files";
import {
  isPending,
  isReplacedBySendOf,
  isSameChat,
} from "../owner-requests/draft-contest";
import { sendDraft } from "../owner-requests/draft-send";
import type { Freshen, OnStep } from "../owner-requests/draft-send-parts";
import type { AddEventByHisWord } from "../owner-requests/owner-request-add";
import { NEWER_STILL_GOING } from "../owner-requests/owner-request-after-answer";
import { isNonApprovalReviewOption } from "../owner-requests/owner-request-problems";
import { sendOnAnswer } from "../owner-requests/owner-request-send";
import type { RequestVersionClosure } from "../owner-requests/owner-request-version";
import {
  draftVersionOf,
  STALE_WORDS,
} from "../owner-requests/owner-request-version";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import {
  flushPurchase,
  refuseRepeatPurchase,
  requireUnsettledPurchase,
} from "../owner-requests/purchase-attempts";
import { hasOptionMarkWhere } from "../owner-requests/request-submission";
import type { HeldNow } from "../owner-requests/send-outcome";
import { isNothingSentOf } from "../owner-requests/send-outcome";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import {
  Added,
  Answered,
  answerRevisionOf,
  DoneSeen,
  doneSeenShownOf,
  Ended,
  isOwnerComposedMessage,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  Ran,
  SendFailed,
  SendScheduled,
  withdrawnOf,
} from "../owner-requests/submitted-request-events";
import type { Act } from "../owner-requests/submitted-request-state";
import {
  OWNER_ANSWER_ACTS,
  actDueOf,
  actOf,
  actOfOption,
  isPlainNoOf,
  isRevisingOf,
  readAll,
  sendAtAheadOf,
} from "../owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  readOpenSubmittedRequest,
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestsByIds,
} from "../owner-requests/submitted-requests";
import { takeMattersHeAnswered } from "./answered-himself";
import { appendWithdrawals } from "./submit-owner-request";
import { agentQuestionVersionOf } from "./submitted-request-summary";

// His answer to a card (submitted-requests.ts) and the act it runs, each with its outcome line: his Send of its draft
// (`sendDraft`, the only caller), withdrawing every other card into its chat first; an end, an add or a look.

/** Closes the step or matter of the request `d` by his word (host: `endByHisWord`); throws when it could not. */
export type EndByHisWord = (
  d: Omit<SubmittedRequestForOwner, "state">
) => Promise<unknown>;

/** What makes the acts an answer would do refused, in words; false when none is. */
function actProblemOf(
  acts: (Act | undefined)[],
  via: Answered["via"],
  can: {
    canAdd: boolean;
    canEnd: boolean;
    canLook: boolean;
    canRun: boolean;
  }
) {
  const own =
    "only on his own answer, through `answer_request_for_owner` in his app.";
  const isStanding = via === "standing";
  const refusals: Record<Act, string | false> = {
    add: (!can.canAdd || isStanding) && `an event is added ${own}`,
    end: (!can.canEnd || isStanding) && `a step is closed ${own}`,
    look: (!can.canLook || isStanding) && `Life looks for a step done ${own}`,
    pay: isStanding && `a purchase needs phone approval`,
    run: (!can.canRun || isStanding) && `an admin command runs ${own}`,
    send:
      via !== "connector" &&
      via !== "ask" &&
      via !== "standing" &&
      `a draft is sent ${own}`,
  };
  const refused = OWNER_ANSWER_ACTS.find(
    (act) => acts.includes(act) && refusals[act] !== false
  );
  return refused !== undefined && refusals[refused];
}

/** What a pick refuses before anything else: an option not on the card, then a sign-in card's own rules (its `signsIn` option is picked by his sign-in form alone, once the site shows him signed in (`isSignedIn`), and it takes no words), then a Face ID check's (`verifiesOwner` is picked only from an owner app after it checked him, `isOwnerVerified`, with no words). */
const pickProblemOf = (
  d: Omit<SubmittedRequestForOwner, "state">,
  options: string[],
  picked: SubmittedRequestForOwner["options"],
  note: string | undefined,
  isSignedIn: boolean,
  isOwnerVerified = false,
  isAdminApproved = false
): string | false => {
  const unknown = options.filter((o) => !d.options.some((x) => x.id === o));
  if (unknown.length > 0) {
    return `${unknown.join(", ")} not among ${d.id}'s options.`;
  }
  if (picked.some((o) => o.showsComputer)) {
    return "it only opens your computer's screen, in the newest Life app: the card waits for your answer.";
  }
  if (picked.some((o) => o.runsAdmin) !== isAdminApproved) {
    return "Approve this in the newest Life app on your iPhone.";
  }
  if (picked.some((o) => o.signsIn) !== isSignedIn) {
    return "its sign-in goes through his card's own sign-in form only.";
  }
  if (picked.some((o) => o.verifiesOwner)) {
    if (!isOwnerVerified) {
      return picked.some((o) => o.unlocksHost)
        ? "Confirm on your phone."
        : "Confirm on your phone or Mac.";
    }
    if (
      note !== undefined &&
      hasOptionMarkWhere(picked, (rule) => rule.forbidsNote)
    ) {
      return "an identity confirmation takes no words.";
    }
  }
  if (note !== undefined && adminNeedOf(d.needs) !== undefined) {
    return "an admin card takes no words: pick one of its options.";
  }
  return (
    note !== undefined &&
    signInNeedOf(d.needs) !== undefined &&
    "a sign-in card takes no words: pick one of its options."
  );
};

/** Review files that must be intact before accepting `options`/`note` on card `d` (never blocks declines, drops, or correction notes). */
function requiredReviewFilesFor(
  d: Pick<SubmittedRequestForOwner, "options" | "reviewFiles">,
  options: readonly string[],
  note: string | undefined
): StoredReviewFile[] {
  if (d.reviewFiles === undefined || d.reviewFiles.length === 0) {
    return [];
  }
  if (options.length === 0 && (note ?? "").trim() !== "") {
    return [];
  }
  const picked = d.options.filter((o) => options.includes(o.id));
  if (picked.length === 0) {
    return [];
  }
  const approving = new Set(
    picked.filter((o) => !isNonApprovalReviewOption(o)).map((o) => o.id)
  );
  if (approving.size === 0) {
    return [];
  }
  return d.reviewFiles.filter(
    (f) => f.optionId === undefined || approving.has(f.optionId)
  );
}

/** Human-readable refusal when a required review/proof file is missing or its bytes changed since submission. */
const brokenReviewFileMessage = (file: StoredReviewFile) =>
  `required proof "${file.name}" is unavailable or changed since this request was prepared; retry loading it or ask for a revised file.`;

/** What makes an answer to `d` refused, in words; false when nothing does. An act (`actOfOption`) is his own app's alone: a send `via` the connector, an end or a look only where host gives `end` or `look` (`canEnd`, `canLook`). */
function answerProblemOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  options: string[],
  note: string | undefined,
  {
    canAdd,
    canEnd,
    canLook,
    canRun = false,
    grant,
    isAdminApproved = false,
    isOwnerVerified = false,
    isSignedIn = false,
    now,
    via,
  }: {
    canAdd: boolean;
    canEnd: boolean;
    canLook: boolean;
    /** The `send-on-schedule` instruction id authorizing `via: "standing"`. */
    grant?: string;
    /** His phone's `POST /admin/run`, the password already accepted by macOS: its `runsAdmin` option is his answer. */
    isAdminApproved?: boolean;
    canRun?: boolean;
    /** His paired app checked him (`isOwnersApp` and `ownerVerified: true`). */
    isOwnerVerified?: boolean;
    /** His card's own sign-in form signed in on the site (`signInByHisWord`): its `signsIn` option is his answer. */
    isSignedIn?: boolean;
    now: Date;
    via: Answered["via"];
  }
) {
  const picked = d.options.filter((o) => options.includes(o.id));
  const acts = picked.map((o) => actOfOption(d, o));
  const wordless = note ? undefined : picked.find((o) => o.takes);
  const early = pickProblemOf(
    d,
    options,
    picked,
    note,
    isSignedIn,
    isOwnerVerified,
    isAdminApproved
  );
  return (
    (early !== false && early) ||
    (options.length === 0 &&
      !note &&
      "pick an option or give his words as `note`.") ||
    (!d.multiSelect &&
      new Set(options).size > 1 &&
      "this card takes one pick.") ||
    (d.multiSelect &&
      options.length > 1 &&
      picked.some(isPlainNoOf) &&
      "its plain no is picked alone.") ||
    (acts.includes("send") &&
      isRevisingOf(d, now) &&
      "he asked to change its draft: the new one comes first.") ||
    (acts.includes("send") &&
      d.draft?.replacesMessage !== undefined &&
      via !== "connector" &&
      "An edit needs his approval in Life on his phone or Mac.") ||
    (acts.includes("send") &&
      (d.reviewFiles?.length ?? 0) > 0 &&
      via !== "connector" &&
      "A proof-bound draft needs his approval on the card after inspecting its review files.") ||
    (via === "standing" &&
      (grant === undefined ||
        options.length !== 1 ||
        Boolean(note) ||
        acts.length !== 1 ||
        acts[0] !== "send" ||
        hasOptionMarkWhere(picked, (rule) => !rule.allowsAutoSend) ||
        (d.draft?.files?.length ?? 0) > 0 ||
        d.draft?.cc !== undefined ||
        d.draft?.reaction !== undefined ||
        d.draft?.forwards !== undefined ||
        (d.draft?.mentions?.length ?? 0) > 0) &&
      "a standing scheduled send may only pick the one plain new text outgoing option with a live grant.") ||
    actProblemOf(acts, via, { canAdd, canEnd, canLook, canRun }) ||
    (wordless && `${wordless.id} takes his words: give them as \`note\`.`)
  );
}

/** Looks once for the card `d`'s step done (host: `lookForDone`): seen (with the event that shows it, when one does), a `maybe` to put to him, or undefined; throws when it could not look. On an access card, a step still missing is placed as a computer handoff (never opening permission prompts or System Settings by itself): what his "Show on my computer" asks. */
export type LookForDone = (
  d: Omit<SubmittedRequestForOwner, "state">
) => Promise<
  Pick<DoneSeen, "eventId" | "paidAt" | "payee" | "state"> | undefined
>;

/** Appends Life's outcome of a look for `id`'s step done: `seen` with its event, a `maybe`, or `not_found` (with the look's error). Never his answer. */
export function recordDoneSeen(
  id: string,
  outcome: Pick<DoneSeen, "error" | "eventId" | "paidAt" | "payee" | "state">,
  now = clock()
) {
  const line: DoneSeen = {
    at: now.toISOString(),
    id,
    kind: "done-seen",
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...outcome,
  };
  appendJsonl(OWNER_REQUESTS, DoneSeen, [line]);
  return line;
}

/** His answer's look (`look`): `looking`, then its outcome line (`done_seen`); a failed look found nothing, with its error. */
async function lookOnAnswer(
  d: Omit<SubmittedRequestForOwner, "state">,
  look: LookForDone,
  onStep?: OnStep
) {
  onStep?.("looking");
  const outcome = await look(d).then(
    (seen) => seen ?? { state: "not_found" as const },
    (e: unknown) => ({
      error: e instanceof Error ? e.message : String(e),
      state: "not_found" as const,
    })
  );
  const line = recordDoneSeen(d.id, outcome);
  onStep?.("done_seen", doneSeenShownOf(line, d.needs) ?? undefined);
  return line;
}

/** Runs an admin card's command once his answer stands: its outcome, or that nothing ran and why. */
export type RunAdminOnAnswer = (
  d: Omit<SubmittedRequestForOwner, "state">
) => Promise<
  Pick<Ran, "error" | "exitCode" | "lastLine" | "output" | "result">
>;

/** Waits for an admin command's end and appends its one `ran` line, however late. */
async function settleRunOnAnswer(
  d: Omit<SubmittedRequestForOwner, "state">,
  run: RunAdminOnAnswer
) {
  const outcome = await run(d).then(
    (r) => r,
    (e: unknown) => ({
      error: e instanceof Error ? e.message : String(e),
      result: "nothing" as const,
    })
  );
  const line: Ran = {
    at: clock().toISOString(),
    id: d.id,
    kind: "ran",
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...outcome,
  };
  appendJsonl(OWNER_REQUESTS, Ran, [line]);
}

/** Runs the act of his answer that writes outside Life (`end` closes the step or matter, `add` writes the calendar event) and appends its outcome line, `ended` or `added`, with the error when it failed. Never retried. */
async function settleOnAnswer(
  kind: "added" | "ended",
  d: Omit<SubmittedRequestForOwner, "state">,
  run: () => Promise<unknown>,
  onStep?: OnStep
) {
  // An add gives its event and calendar (`AddEventByHisWord`), an end nothing kept.
  const outcome = await run().then(
    (r) =>
      ({
        added: r as Pick<
          Added,
          "account" | "calendar" | "eventId" | "popupsConfirmed"
        >,
        ended: {},
      })[kind],
    (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })
  );
  const line = {
    at: clock().toISOString(),
    id: d.id,
    kind,
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...outcome,
  } as Added | Ended;
  appendJsonl(OWNER_REQUESTS, z.union([Added, Ended]), [line]);
  onStep?.(kind, "error" in line ? { error: line.error } : undefined);
  return line;
}

/**
 * His Send of a new message (`isNewMessageDraft`, an agent's card or his typed one) withdraws every other card into its chat,
 * open or waiting (the one it `replaces`, any other a contest opened), but of two messages of his neither
 * (`isReplacedBySendOf`). A
 * reaction or edit, typed or an agent's, contests nothing. His typed card's words in their place: he answered himself, as in the chat (`withdrawDraftsAnsweredInChat`),
 * so each withdrawn card's matter becomes his (`take`); his pick of one agent's draft over another's is no answer of his own.
 * Read before the send (`preemptedOf`), written after it (`preemptChatAfter`), only when something may have gone: a
 * `not sent:` reopens his card and leaves the others as they were.
 */
function preemptedOf(
  d: Omit<SubmittedRequestForOwner, "state"> & { answer: Answered },
  now: Date
) {
  if (!isNewMessageDraft(d.draft)) {
    return Promise.resolve([]);
  }
  // In the owner-requests turn, his answer read again: a send whose answer no longer stands withdraws nothing.
  return inOwnerRequestsTurn(() => {
    const stored = readAll().get(d.id);
    // The same answer, on the same revision of the card: an answer whose card was revised since sends nothing.
    if (
      !(stored && isDeepStrictEqual(stored.answer, d.answer)) ||
      answerRevisionOf(stored) !== answerRevisionOf(d)
    ) {
      throw cardMoved(STALE_WORDS);
    }
    return readOpenSubmittedRequestsWithClosure(now, {
      includeOwnerComposedMessages: true,
    })
      .all.filter(
        (x) =>
          x.id !== d.id &&
          (isPending(x) || x.state === "held") &&
          isSameChat(x, d) &&
          isReplacedBySendOf(d, x)
      )
      .map((x) => x.id);
  });
}

/** Withdraws the cards `ids` read before card `d`'s send that are still open or waiting, after a send that may have gone. */
async function preemptChatAfter(
  d: Omit<SubmittedRequestForOwner, "state">,
  ids: readonly string[],
  send: NonNullable<SubmittedRequestForOwner["send"]>,
  now: Date
) {
  if (ids.length === 0 || isNothingSentOf(send)) {
    return;
  }
  const preempted = await inOwnerRequestsTurn(() => {
    const still = readSubmittedRequestsByIds(ids, now, {
      includeOwnerComposedMessages: true,
    }).filter(
      (x) => ids.includes(x.id) && (isPending(x) || x.state === "held")
    );
    appendWithdrawals(
      still.map((x) =>
        withdrawnOf(x.id, now, "he sent a newer draft into its chat instead", {
          replacedBy: d.id,
        })
      ),
      "send"
    );
    return still;
  });
  if (isOwnerComposedMessage(d)) {
    takeMattersHeAnswered(
      preempted.map((x) => x.matter),
      now
    );
  }
}

/** Card `d`'s newest read-time void, when the stored answer is the one it voided: never another process's answer just written. */
export const unstoredVoidOf = (
  d: Pick<SubmittedRequestForOwner, "voided">,
  storedAnswer: Answered | undefined
): NonNullable<SubmittedRequestForOwner["voided"]>[number] | undefined => {
  const last = d.voided?.at(-1);
  return storedAnswer && isDeepStrictEqual(storedAnswer, last?.answer)
    ? last
    : undefined;
};

/**
 * Writes card `card`'s void worked out only when read (a look that never finished, a send whose turn never came), so
 * the stored fold voids the old answer too and the line written next (his answer, his edit) is kept. In the
 * owner-requests turn.
 */
export const storeReadTimeVoid = (
  card: Pick<SubmittedRequestForOwner, "id" | "voided">
) => {
  const voidedNow = unstoredVoidOf(card, readAll().get(card.id)?.answer);
  if (voidedNow?.doneSeen) {
    appendJsonl(OWNER_REQUESTS, DoneSeen, [voidedNow.doneSeen]);
  } else if (voidedNow?.notSent) {
    appendJsonl(OWNER_REQUESTS, SendFailed, [voidedNow.notSent]);
  }
};

/**
 * Records his answer to an open request: option ids, or none with his words. The first answer stands; a second is
 * refused, unless its send ended `not sent:` (then the card is open and the next answer is the first). When it is a
 * draft's outgoing option alone, through his app (`via` connector) or the main session on his explicit ask (`via` ask, `sendOnHisAsk`), Life sends the draft once (`deliver`) and records
 * the outcome: the answer is written first, so a repeated or concurrent answer never sends again. When it is an `ends`
 * option alone, `end` (host's `endByHisWord`, given only for his own token's `answer_request_for_owner`) closes its step or matter
 * once, and the `ended` line records it. `onStep` hears `recorded` and then the act's own steps (an end's: `ended`).
 */
export async function answerSubmittedRequest(
  id: string,
  options: string[],
  note?: string,
  {
    add,
    answerKey,
    deliver = sendDraft,
    end,
    expectedDraftVersion,
    freshen,
    grant,
    fromScheduled,
    heldNow,
    purchase,
    isOwnerApp,
    isAdminApproved,
    isOwnerVerified,
    look,
    now: explicitNow,
    onStep,
    isSignedIn,
    run,
    scheduledAt,
    sentFrom,
    version,
    via = "session",
  }: {
    add?: AddEventByHisWord;
    answerKey?: string;
    deliver?: typeof sendDraft;
    end?: EndByHisWord;
    expectedDraftVersion?: string;
    freshen?: Freshen;
    grant?: string;
    fromScheduled?: "fire" | "send_at_once";
    heldNow?: HeldNow;
    /** Only from his phone's `POST /admin/run`, once macOS accepted the password, with `run`. */
    isAdminApproved?: true;
    purchase?: Answered["purchase"];
    isOwnerApp?: boolean;
    /** Runs an admin card's command: started once his answer is written, never awaited by the answer. */
    run?: RunAdminOnAnswer;
    /** Only from his paired phone app after Face ID, a fingerprint or the phone's lock passed (`isHisPhone` and `ownerVerified: true`). */
    isOwnerVerified?: true;
    look?: LookForDone;
    now?: Date;
    onStep?: OnStep;
    /** Only from his card's own sign-in form, once the site showed him signed in (`signInByHisWord`). */
    isSignedIn?: true;
    scheduledAt?: string;
    /** Where his paired phone answered from (`isChatCheckedOf`). */
    sentFrom?: SentFrom;
    /** The card's version his answer names (`named`), the version of the card as Life showed it (`shown`) and what its closing options would close as that version read it (`closures`): a moved card is refused before anything is written, and again in the turn that writes. */
    version?: {
      closures?: readonly RequestVersionClosure[];
      named?: string;
      shown: string;
    };
    via?: Answered["via"];
  } = {}
) {
  if (version && version.named !== version.shown) {
    throw cardMoved(STALE_WORDS);
  }
  // Cryptographically verify any required proof files for still-open cards before acquiring the lock (never await I/O under the lock).
  const preCheck = readAll().get(id);
  if (
    preCheck !== undefined &&
    preCheck.withdrawn === undefined &&
    preCheck.answer === undefined &&
    preCheck.reviewFiles !== undefined &&
    preCheck.reviewFiles.length > 0
  ) {
    const required = requiredReviewFilesFor(preCheck, options, note);
    const broken = await readBrokenReviewFile(required);
    if (broken !== undefined) {
      throw notDone(brokenReviewFileMessage(broken));
    }
  }
  // Read, check and append in one turn across processes: no hand edit, replacement or other answer lands between
  // the card his answer names and his `answered` line.
  const { atNow, d, line, scheduledLine, stored } = await inOwnerRequestsTurn(
    () => {
      const atNow = explicitNow ?? clock();
      const card = readOpenSubmittedRequest(id, atNow, {
        includeOwnerComposedMessages: true,
        isHeldToo: true,
        isScheduledToo: fromScheduled !== undefined,
      });
      if (fromScheduled !== undefined && card.state !== "scheduled") {
        throw noLongerOpen(`${id} is ${card.state}.`);
      }
      // Only a Face ID check is answered while held: his phone's Ask Life confirms it inline before it is ever shown.
      if (
        card.state === "held" &&
        !hasOptionMarkWhere(card.options, (rule) => rule.allowsHeldAnswer)
      ) {
        throw noLongerOpen(`${id} is held.`);
      }
      // The card as stored now, against the version his answer names: a change since his read is refused unwritten.
      if (
        version &&
        agentQuestionVersionOf(card, version.closures) !== version.named
      ) {
        throw cardMoved(STALE_WORDS);
      }
      const missingNow = requiredReviewFilesFor(card, options, note).find(
        (f) => !isReviewFileReadableFast(f)
      );
      if (missingNow !== undefined) {
        throw notDone(brokenReviewFileMessage(missingNow));
      }
      const problem = answerProblemOf(card, options, note, {
        canAdd: Boolean(add),
        canEnd: Boolean(end),
        canLook: Boolean(look),
        canRun: Boolean(run),
        grant,
        isAdminApproved: isAdminApproved === true,
        isOwnerVerified: isOwnerVerified === true,
        isSignedIn: isSignedIn === true,
        now: atNow,
        via,
      });
      if (problem) {
        throw notDone(problem);
      }
      const picked = card.options.find((o) => options.includes(o.id));
      const purchaseReport = picked?.purchaseReport;
      if (
        card.options.some(
          (o) => o.pays === true || o.purchaseReport !== undefined
        ) &&
        (note !== undefined || options.length !== 1)
      )
        throw notDone("A purchase takes one pick and no words.");
      if (Boolean(picked?.pays) !== Boolean(purchase))
        throw notDone("Approve this purchase on your phone.");
      if (purchase || purchaseReport) {
        if (
          via !== "connector" ||
          fromScheduled !== undefined ||
          version?.named === undefined ||
          card.assignment === undefined ||
          Date.parse(card.deadline) <= atNow.getTime()
        )
          throw notDone("Open the current purchase in Life.");
        if (purchaseReport) {
          if (isOwnerApp !== true)
            throw notDone("Only your app can say how the purchase ended.");
          requireUnsettledPurchase(purchaseReport.attempt, card.assignment);
        }
        if (purchase) {
          const need = card.needs?.find((n) => n.kind === "purchase");
          if (
            !need?.checkout ||
            purchase.assignment !== card.assignment ||
            purchase.browser !== need.browser ||
            purchase.seller !== need.checkout.seller ||
            (purchase.kind === "automatic" &&
              (purchase.item !== need.item ||
                purchase.amount !== need.amount ||
                purchase.currency !== need.currency))
          )
            throw notDone("The checkout changed.");
          refuseRepeatPurchase(purchase);
        }
      }
      const sendAt =
        fromScheduled === undefined && actOf(card, options, note) === "send"
          ? sendAtAheadOf(card, atNow)
          : undefined;
      const [scheduledOption] = options;
      if (
        sendAt !== undefined &&
        (via === "ask" || via === "connector") &&
        card.draft &&
        scheduledOption !== undefined
      ) {
        const scheduled: SendScheduled = {
          ...(answerKey !== undefined && answerKey !== "" ? { answerKey } : {}),
          at: atNow.toISOString(),
          draftVersion: draftVersionOf(card.draft),
          id,
          kind: "send-scheduled",
          option: scheduledOption,
          schemaVersion: OWNER_REQUESTS_VERSION,
          sendAt,
          via,
        };
        storeReadTimeVoid(card);
        appendJsonl(OWNER_REQUESTS, SendScheduled, [scheduled]);
        return {
          atNow,
          d: card,
          line: undefined,
          scheduledLine: scheduled,
          stored: readAll().get(id),
        };
      }
      // His Send of another new message into its chat, answered after this card was asked and not ended `not sent:` (that
      // voids its answer): running, it holds the chat; sent or may have gone, it supersedes this card, withdrawn or not yet
      // (`preemptChatAfter`), unless both are messages of his (`isReplacedBySendOf`).
      const newer =
        actOf(card, options, note) === "send"
          ? agentQuestionsNow(atNow, {
              includeOwnerComposedMessages: true,
            }).find(
              (x) =>
                x.id !== id &&
                actDueOf(x) === "send" &&
                isNewMessageDraft(x.draft) &&
                isSameChat(x, card) &&
                // A scheduled one he approved for its own time: only a send still running there holds it.
                (!x.send ||
                  (fromScheduled === undefined &&
                    isReplacedBySendOf(x, card))) &&
                Date.parse(card.at) < Date.parse(x.answer?.at ?? "")
            )
          : undefined;
      if (newer) {
        throw notDone(
          newer.send
            ? "a newer message he sent into its chat went, or may have: this older draft can't go, so drop it."
            : NEWER_STILL_GOING
        );
      }
      const answered: Answered = {
        ...(purchase ? { purchase } : {}),
        ...(purchaseReport ? { purchaseReport } : {}),
        at: atNow.toISOString(),
        ...(answerKey !== undefined && answerKey !== "" ? { answerKey } : {}),
        ...(version?.named === undefined ? {} : { cardVersion: version.named }),
        ...(card.draft === undefined
          ? {}
          : {
              draftVersion: expectedDraftVersion ?? draftVersionOf(card.draft),
            }),
        ...(grant === undefined ? {} : { grant }),
        id,
        kind: "answered",
        ...(note !== undefined && note !== "" ? { note } : {}),
        options,
        schemaVersion: OWNER_REQUESTS_VERSION,
        via,
      };
      storeReadTimeVoid(card);
      appendJsonl(OWNER_REQUESTS, Answered, [answered]);
      if (purchase || purchaseReport) flushPurchase();
      // Tell the purchase route before any further read or side effect can fail.
      if (purchase) onStep?.("recorded");
      const after = readAll().get(id);
      if (!(after && isDeepStrictEqual(after.answer, answered))) {
        throw answeredAlready(`${id} was answered already.`);
      }
      return {
        atNow,
        d: card,
        line: answered,
        scheduledLine: undefined,
        stored: after,
      };
    }
  );
  if (scheduledLine !== undefined) {
    log("requestForOwner.scheduled", { id, sendAt: scheduledLine.sendAt, via });
    onStep?.("recorded");
    return [scheduledLine];
  }
  log("requestForOwner.answered", {
    id,
    note: note !== undefined && note !== "",
    options: options.length,
    via,
  });
  if (!purchase) onStep?.("recorded");
  return [
    line,
    ...(await actOnAnswer(
      { ...stored, answer: line },
      d.doneSeen,
      {
        add,
        deliver,
        end,
        freshen,
        heldNow,
        look,
        onStep,
        run,
        scheduledAt:
          fromScheduled === "fire"
            ? (scheduledAt ?? d.schedule?.at)
            : undefined,
        sentFrom,
      },
      atNow
    )),
  ];
}

/** The act his recorded answer `line` on card `stored` is due (`actDueOf`), run once: an act outside Life with its outcome line, the look for it done, or the send of its draft; none when nothing is due or its writer isn't given. */
async function actOnAnswer(
  stored: Omit<SubmittedRequestForOwner, "state"> & { answer: Answered },
  seenBefore: SubmittedRequestForOwner["doneSeen"],
  {
    add,
    deliver,
    end,
    freshen,
    heldNow,
    look,
    onStep,
    run,
    scheduledAt,
    sentFrom,
  }: {
    add?: AddEventByHisWord;
    deliver: typeof sendDraft;
    end?: EndByHisWord;
    freshen?: Freshen;
    heldNow?: HeldNow;
    look?: LookForDone;
    onStep?: OnStep;
    run?: RunAdminOnAnswer;
    scheduledAt?: string;
    sentFrom?: SentFrom;
  },
  now: Date
) {
  const act = actDueOf(stored);
  if (act === undefined) {
    return [];
  }
  // How each act runs, once: nothing where host gave no writer for it.
  const runs: Record<Act, () => Promise<unknown[]>> = {
    add: async () =>
      add
        ? [await settleOnAnswer("added", stored, () => add(stored), onStep)]
        : [],
    end: async () =>
      end
        ? [await settleOnAnswer("ended", stored, () => end(stored), onStep)]
        : [],
    // The look reads the `maybe` he was shown before this answer (the answer's fold clears it): his tap is its yes.
    look: async () =>
      look
        ? [
            await lookOnAnswer(
              { ...stored, doneSeen: seenBefore },
              look,
              onStep
            ),
          ]
        : [],
    // The command outlives the call that answered it (`POST /admin/run` answers "started"): its outcome line, `ran`, is
    // written when it ends, and a failure to write it is logged, never with its words.
    pay: () => Promise.resolve([]), // The gateway holds the browser and the card.
    run: () => {
      if (run) {
        void settleRunOnAnswer(stored, run).catch((e: unknown) =>
          log("run.error", { ...errorOf(e), step: "admin.ran", id: stored.id })
        );
      }
      return Promise.resolve([]);
    },
    send: async () =>
      await sendDraftOnAnswer(
        stored,
        { deliver, freshen, heldNow, onStep, scheduledAt, sentFrom },
        now
      ),
  };
  return await runs[act]();
}

/** The send his answer is due: its draft exactly as shown, into its chat, once; then every other card into that chat is withdrawn. */
async function sendDraftOnAnswer(
  stored: Omit<SubmittedRequestForOwner, "state"> & { answer: Answered },
  {
    deliver,
    freshen,
    heldNow,
    onStep,
    scheduledAt,
    sentFrom,
  }: {
    deliver: typeof sendDraft;
    freshen?: Freshen;
    heldNow?: HeldNow;
    onStep?: OnStep;
    scheduledAt?: string;
    sentFrom?: SentFrom;
  },
  now: Date
) {
  const { draft } = stored;
  if (!draft) {
    return [];
  }
  const preempted = await preemptedOf(stored, now);
  const send = await sendOnAnswer(
    { ...stored, draft },
    {
      deliver,
      freshen,
      heldNow,
      onStep,
      readCards: () =>
        agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
      scheduledAt,
      sentFrom,
    }
  );
  // His message's outcome is his answer's whatever follows: a busy turn here leaves the other cards open, logged.
  await preemptChatAfter(stored, preempted, send, now).catch((e: unknown) =>
    log("draft.send", {
      id: stored.id,
      preemptError: e instanceof Error ? e.message : String(e),
    })
  );
  return [send];
}

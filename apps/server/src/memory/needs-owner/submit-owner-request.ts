import { z } from "zod";

import { clock, iso, MIN } from "../../core/clock";
import { reportToDeveloper } from "../../core/developer-reporting";
import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { keepSound } from "../../core/notification-sounds";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { isOnlyWhatHeAsks } from "../../core/settings";
import type { PluginCard } from "../../wire/plugin-card";
import type { AdminUse } from "../asks/admin-command";
import { readAdminUses } from "../asks/admin-command";
import type { Cursor, StoredDraft } from "../asks/draft";
import { latestCursorOf } from "../asks/draft";
import { adminNeedOf, captchaNeedOf, signInNeedOf } from "../asks/needs";
import type { ReviewFileInput, StoredReviewFile } from "../asks/review-files";
import { readRequestRefsProblem, readsOnce } from "../lookups/find-refs";
import { effectOf } from "../matters/instructions";
import {
  isAwaitingHisWord,
  matterOfSteps,
  openStepsOf,
} from "../matters/matter-steps";
import { readThreadBook } from "../matters/matters";
import { readHisMailTo, resolveDraft } from "../owner-requests/draft-ask";
import {
  contestOfAskIn,
  contestOfMainSessionAsk,
  hisOpenCardsOf,
  isSameAsker,
  isSameChat,
  isSameDraftTarget,
  mergeWithdrawalsOf,
  revisionDeliveryOf,
  waitingOnOf,
  waitsOf,
} from "../owner-requests/draft-contest";
import { effectiveAskAgainAtOf, laterOf } from "../owner-requests/later-time";
import {
  FACE_ID_INLINE,
  STANDING_SEND,
} from "../owner-requests/owner-request-delivery";
import {
  RecentOwnerMailWarning,
  requestShownOf,
} from "../owner-requests/owner-request-preview";
import {
  endsProblemOf,
  optionProblemsOf,
  outgoingProblemOf,
  pageHintOf,
  rawContextProblemsOf,
  requestInstructionsOf,
  withDraftPerson,
  requestSubmissionProblemsOf,
  timeAndQuestionProblemsOf,
} from "../owner-requests/owner-request-problems";
import { draftVersionOf } from "../owner-requests/owner-request-version";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import {
  Ask,
  draftPartsRefusalOf,
  Keep,
  VERIFIES_OWNER_ONLY_REFUSAL,
  Withdrawal,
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
import {
  Kept,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
  Withdrawn,
  withdrawnOf,
} from "../owner-requests/submitted-request-events";
import {
  STEP_DELETED,
  isSendingOf,
  isPendingOrHeld,
  readAll,
  sinceOf,
} from "../owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  isOnMatter,
  readOpenSubmittedRequest,
} from "../owner-requests/submitted-requests";
import { dayNow } from "../time/zone-store";

// A card's writes: his asker's new card (`submitOwnerRequest`: checked, its draft's chat resolved, its contest found, then
// written), its keep and withdrawal, and Life's withdrawal of the cards a deletion reaches. Reads are `submitted-requests.ts`.

/**
 * Withdraws the pending and held cards a deletion reaches (`dependentsOf`: their step, or the words they rest on, are gone), by Life's
 * word: nothing is asked from what he deleted. Returns the ids withdrawn.
 */
export const withdrawRequestsForDeletedSources = (
  ids: readonly string[],
  now = clock()
) => withdrawRequestsByLife(ids, STEP_DELETED, now);

/** Withdraws those of `ids` still open, by Life's word: `why` is what his card and its asker read. Returns the ids withdrawn. */
export function withdrawRequestsByLife(
  ids: readonly string[],
  why: string,
  now = clock()
) {
  // Read and withdraw in one turn: a card answered meanwhile is never withdrawn under his answer.
  return inOwnerRequestsTurn(() => {
    const eligible = new Set(
      agentQuestionsNow(now, { includeOwnerComposedMessages: true })
        .filter((d) => isPendingOrHeld(d) || d.state === "scheduled")
        .map((d) => d.id)
    );
    const lines = ids
      .filter((id) => eligible.has(id))
      .map((id) => withdrawnOf(id, now, why));
    appendWithdrawals(lines, "life");
    return lines.map((l) => l.id);
  });
}

/** Withdrawals appended in one write, each one `requestForOwner.withdrawn` line by `by` (who withdrew it). Unlocked: its callers hold `inOwnerRequestsTurn` around their read and this append. */
export function appendWithdrawals(lines: Withdrawn[], by: string) {
  appendJsonl(OWNER_REQUESTS, Withdrawn, lines);
  logWithdrawn(by, lines);
}

/** One `requestForOwner.withdrawn` line for each card withdrawn, by `by` (who withdrew it). */
const logWithdrawn = (by: string, cards: { id: string }[]) => {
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

/** The holder's keep (`request.keep`): the card waiting on its open card stays waiting until that one settles, and its asker hears why. */
function keepDraft(asker: string, request: object, now: Date) {
  const k = Keep.safeParse(request);
  if (!k.success) {
    throw notDone(z.prettifyError(k.error));
  }
  const { waiting } = waitingOnOf(agentQuestionsNow(now), k.data.keep, {
    agent: k.data.agent,
    asker,
  });
  appendJsonl(OWNER_REQUESTS, Kept, [
    {
      at: now.toISOString(),
      id: waiting.id,
      kind: "kept",
      schemaVersion: OWNER_REQUESTS_VERSION,
      why: k.data.why,
    },
  ]);
  return { id: waiting.id };
}

/**
 * Withdraws the open request `request.withdraw`: by the asker that asked it, or by his own word (`OWNER_ASKER`: his
 * app, or the main session on his ask), any card in the open requests; its asker hears it like any withdrawal.
 */
function withdrawRequestForOwner(
  asker: string,
  request: object,
  explicitNow?: Date,
  refuseOwnerSteered = false
) {
  const w = Withdrawal.safeParse(request);
  if (!w.success) {
    throw notDone(z.prettifyError(w.error));
  }
  const isHis = asker === OWNER_ASKER;
  // Read, check and withdraw in one turn: an answer or edit landing between them is never withdrawn unseen.
  return inOwnerRequestsTurn(() => {
    const now = explicitNow ?? clock();
    const d = readOpenSubmittedRequest(w.data.withdraw, now, {
      isHeldToo: true,
      isScheduledToo: isHis,
      isWaitingToo: true,
    });
    // Every registered agent asks as `agent_service`: its own `agent` tells them apart.
    if (!isHis && (d.asker !== asker || d.agent !== w.data.agent)) {
      throw notDone(`${d.id} was asked by another agent.`);
    }
    if (
      refuseOwnerSteered &&
      (d.handEditedAt !== undefined ||
        d.revision !== undefined ||
        d.changed?.includes("edit:hand") === true)
    ) {
      throw notDone(
        `${d.id} has his own edits or a pending change request; read it again and never withdraw it.`
      );
    }
    const byOwner = isHis && d.asker !== OWNER_ASKER;
    appendWithdrawals(
      [withdrawnOf(d.id, now, w.data.why, byOwner ? { byOwner } : {})],
      isHis ? OWNER_ASKER : "asker"
    );
    return { id: d.id };
  });
}

/**
 * Records a request `asker` (an agent's pairing, or `agent_service`) asks, or its withdrawal by that same asker, or its keep
 * (`keepDraft`). A draft's chat is resolved now (`readChat`), so his card names it and nothing is sent to a chat he
 * didn't see; into a chat another asker's open card holds, the card waits on it (`waits`), but the main session's
 * (`held.mainSession`), which the others there give way to. `held`, the agent service's for an
 * assignment's card: its `claim`, `prefer` (its matter, taken on a tie) and `checkAgent` for its instructions and evidence.
 */
export function submitOwnerRequest(
  asker: string,
  // An agent's arguments arrive unchecked (`OwnerRequestSubmission` is loose where the contract grows); `Ask` checks them here.
  request: Record<string, unknown>,
  explicitNow?: Date,
  readChat = resolveDraft,
  held?: Partial<Held>
): Promise<{
  /** Review/proof files bound to this request revision when `reviewFiles` was supplied. */
  attachedFiles?: (StoredReviewFile & { index: number })[];
  id: string;
  shown?: string;
  /** The main session's other cards still open in that chat. */
  alsoOpen?: { id: string; says: string }[];
  /** This draft was already asked in this turn (`Held.mainSession`): `id` is that card, and nothing was written. */
  isAlreadyAsked?: true;
  waits?: { on: string; until: string; why: string };
}> {
  if (isPresent(request.withdraw)) {
    return Promise.try(() =>
      withdrawRequestForOwner(
        asker,
        request,
        explicitNow,
        held?.refuseOwnerSteered
      )
    );
  }
  return isPresent(request.keep)
    ? // Its read and its line in one turn, like every write on a card.
      inOwnerRequestsTurn(() =>
        keepDraft(asker, request, explicitNow ?? clock())
      )
    : submitRequestForOwner(
        asker,
        request,
        explicitNow ?? clock(),
        readChat,
        held
      );
}

const isPresent = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  value !== "" &&
  value !== 0;

export interface AgentChecks {
  instructions?: string[];
  sourceVersions?: string;
}

interface Held {
  /** Internally reserved for a plugin action saved before its card becomes visible. */
  requestId?: string;
  /** Stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`). */
  runtimeApproval?: RuntimeApproval;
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

/** Whose a card is (the agent service's claim): handed the subject Life will store, the matter it files the card under, the card's id, the asker's own card a merge withdraws and the card's write, which it runs at once inside its own writes (whose card it is, its matter's sources' stamp), or refuses by throwing. */
type Claim = (
  subject: string | undefined,
  matter: string | undefined,
  id: string,
  replacing: string | undefined,
  write: (stamps: Pick<SubmittedRequestDetails, "assignment">) => void
) => void;

/** A card's draft with its chat resolved now (`readChat`); refused when its options don't fit what Life can send (`outgoingProblemOf`). */
async function resolveAskDraft(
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

/**
 * A card's ask, checked whole: every problem found goes back in one refusal (its shape's, the rules beyond it, a blank
 * `context` without a draft, `alsoRefuses`'), so the asker fixes them all in one more call, never one per call.
 */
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

function parseAsk(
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
const warnIfRecentOwnerMail = (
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
  "a `signin` card is a worker's, asked on its own assignment: once he signs in, only that worker is woken and can use the site (`read_signed_in_site`, and `act_on_signed_in_site` when `interactive: true`). Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`) and let it ask the card";

/** Why an `admin` card asked outside a worker's assignment is refused. */
export const ADMIN_IS_A_WORKERS =
  "an `admin` card is a worker's, asked on its own assignment: only that worker is woken with how the command ended. Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`) and let it ask the card";

/** Why a `captcha` card asked outside a worker's assignment is refused. */
export const CAPTCHA_IS_A_WORKERS =
  "a `captcha` card is a worker's, asked on its own assignment: only that worker is woken and has the browser. Hand the task to a registered agent (the main session: `forward_owner_ask_to_agent`) and let it ask the card";

/** Refuses an `admin` card his no on this task already answered, then any not asked on a worker's own assignment. */
const refuseDeclinedAdmin = (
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
const withAdminUses = async (needs: z.infer<typeof Ask>["needs"]) => {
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
const refuseDeclinedSignIn = (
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

/** A new card (`submitOwnerRequest`): checked, its draft's chat resolved and its contest found, then written. */
async function submitRequestForOwner(
  asker: string,
  request: Record<string, unknown>,
  now: Date,
  readChat: typeof resolveDraft,
  {
    acknowledgeRecentMail,
    alsoRefuses,
    assignment,
    claim = (_subject, _matter, _id, _replacing, write) => write({}),
    checkAgent = async (): Promise<AgentChecks> => ({}),
    faceIdHeldUntil,
    isStandingSend,
    mainSession,
    plugin,
    prefer,
    resolveReviewFiles,
    requestId,
    runtimeApproval,
    seen = cardsSeenNow(),
    seenUpTo,
    silent,
    typed,
    verifiesOwner,
  }: Partial<Held> = {}
) {
  const ask = parseAsk(request, now, {
    alsoRefuses,
    typed,
    verifiesOwner,
  });
  if (
    asker !== LIFE_ASKER &&
    ask.options.some((o) => o.id === "open_encryption")
  ) {
    throw notDone("Only Life can offer Encryption.");
  }
  if (ask.answersAsk !== undefined && assignment === undefined) {
    throw notDone(
      "`answersAsk` is for an agent's card on work he handed it; leave it out."
    );
  }
  let reviewFiles: StoredReviewFile[] | undefined;
  const requestedReviewFiles = ask.reviewFiles;
  if (requestedReviewFiles !== undefined && requestedReviewFiles.length > 0) {
    if (resolveReviewFiles === undefined) {
      throw notDone(
        "attaching `reviewFiles` requires an authorized full-power turn on this computer; a pasted file hash or arbitrary path grants no access."
      );
    }
    reviewFiles = await resolveReviewFiles(requestedReviewFiles);
  }
  // A step no open matter holds would never be listed: refused, so no question goes unseen. A matter's own id rides on
  // its newest step: a step outlives a re-group, a matter id doesn't.
  const reads = readsOnce();
  const contextProblem = await readRequestRefsProblem(ask, reads, {
    typed,
  });
  if (contextProblem !== undefined) {
    throw notDone(`${contextProblem}.`);
  }
  const matter = isOnMatter(ask.subject)
    ? matterOfSteps(
        (
          (ask.subject.startsWith("matter_")
            ? (
                await readThreadBook(
                  ask.subject,
                  await reads.people(),
                  dayNow()
                )
              )?.book
            : undefined) ?? (await reads.book())
        ).filter(isAwaitingHisWord),
        [ask.subject],
        prefer
      )
    : undefined;
  if (isOnMatter(ask.subject) && !matter) {
    throw notDone(
      `no open matter is or holds ${ask.subject}; give its id or a step's, \`project:<id>\`, \`area:<id>\` or no subject.`
    );
  }
  const endsProblem = endsProblemOf(ask, matter);
  if (endsProblem !== false) {
    throw notDone(`${endsProblem}.`);
  }
  // An `ends` card on a matter's id rides on its newest open step (`endsProblemOf` checked one is there): its newest
  // step may be closed, or a unit other matters share, and closing would then find another matter.
  const newest = ask.options.some((o) => o.ends)
    ? matter && openStepsOf(matter).at(-1)
    : matter?.steps.at(-1);
  const subject =
    matter && matter.id === ask.subject ? newest?.ref : ask.subject;
  let since: Cursor | undefined;
  const draft = await resolveAskDraft(ask, readChat, now, (cursor) => {
    if (!typed) {
      since = cursor;
    }
  });
  const version = mainSession && draft ? draftVersionOf(draft) : undefined;
  const first =
    version === undefined ? undefined : mainSession?.cards.get(version);
  // The same draft again, or the same replacement: a retry. Naming another card in `revises` is a new act.
  if (
    first !== undefined &&
    (ask.revises === undefined || readAll().get(first)?.revises === ask.revises)
  ) {
    return {
      id: first,
      isAlreadyAsked: true as const,
      // As it stands: he may have edited its draft by hand since.
      shown: requestShownOf(ask, readAll().get(first)?.draft ?? draft),
    };
  }
  // Read once for his sign-in decline and the contest; the decline before the agent's own checks, so its words reach the asker.
  // His typed card contests nothing.
  const readCards = () =>
    typed ? [] : agentQuestionsNow(now, { includeOwnerComposedMessages: true });
  const cards = readCards();
  const task = { assignment, matter: matter?.id };
  refuseDeclinedSignIn(ask.needs, cards, task);
  refuseDeclinedAdmin(ask.needs, cards, task);
  if (captchaNeedOf(ask.needs) !== undefined && task.assignment === undefined) {
    throw notDone(CAPTCHA_IS_A_WORKERS);
  }
  const needs = await withAdminUses(ask.needs);
  const { instructions = [], sourceVersions } = await checkAgent(draft);
  warnIfRecentOwnerMail(asker, ask, now, typed, acknowledgeRecentMail);
  const shown = {
    shown: requestShownOf(ask, draft, undefined, reviewFiles),
  };
  const isAgentsUnderOnlyAsked = assignment !== undefined && isOnlyWhatHeAsks();
  // No gate reads Life's own card or a paired agent's (its Face ID check aside: its caller waits for it): nothing here
  // shows he asked for it, so only his `interrupt` lets it push.
  const isUnasked =
    assignment === undefined &&
    asker !== OWNER_ASKER &&
    !verifiesOwner &&
    isOnlyWhatHeAsks() &&
    effectOf(
      requestInstructionsOf(
        withDraftPerson(await reads.people(), { draft, matter: matter?.id }),
        now
      ),
      "interrupt",
      "quiet"
    ) !== true;
  const id = requestId ?? newId("dec");
  const { draft: _asked, reviewFiles: _files, sound: _given, ...given } = ask; // Stored as Life resolved it.
  const sound =
    ask.sound === undefined
      ? undefined
      : await keepSound(ask.sound, {
          // Only an agent working on this computer has files here to bring.
          canReadFiles: resolveReviewFiles !== undefined,
        });
  // The contest, the claim and the write in one turn across processes, the cards read again in it: a card it
  // withdraws, merges or replaces that changed since the first read (his edit, his answer, a send) refuses it, and
  // the agent reads again. The agent service's own writes (`claim`) run inside this turn, never the other way.
  return await inOwnerRequestsTurn(() => {
    const cardsNow = readCards();
    // Its own card into the same chat that changed since its read (his hand edit stays on it) is read again first,
    // never a contest's "already asks": its asker answers the card he changed, not a stale one. The main session's other
    // cards there are messages of their own: none refuses this one.
    if (!mainSession) {
      refuseChangedSince(
        seen,
        cardsNow
          .filter(
            (d) =>
              isSameAsker(d, { agent: ask.agent, asker }) &&
              isSameChat(d, { draft })
          )
          .map((d) => d.id)
      );
    }
    const hisAsk = mainSession
      ? contestOfMainSessionAsk(cardsNow, ask, draft, isSendingOf, now)
      : undefined;
    const { at, claims, contests, merged, replacing, revised } =
      hisAsk ?? askContestOf(ask, asker, draft, typed, now, cardsNow);
    const effectiveSince =
      !hisAsk && revised && isSameDraftTarget(revised, { draft })
        ? latestCursorOf([
            sinceOf(revised),
            ...(since && ask.changed?.includes("message") === true
              ? [since]
              : []),
          ])
        : since;
    refuseChangedSince(seen, [
      ...(hisAsk?.others ?? []),
      ...(merged ? [merged.held.id] : []),
      ...(replacing ?? []).map((x) => x.id),
    ]);
    const deadlineIso = new Date(ask.deadline).toISOString();
    const askAgainAt = ask.options.some(
      (o) => o.id === "later" || o.icon === "later"
    )
      ? effectiveAskAgainAtOf(
          laterOf(
            {
              deadline: deadlineIso,
              ...(draft ? { draft } : {}),
              matter: matter ? { id: matter.id } : null,
            },
            now
          ),
          deadlineIso,
          now
        )
      : null;
    const write = (stamps: Pick<SubmittedRequestDetails, "assignment">) => {
      const asked = {
        ...given,
        ...(needs ? { needs } : {}),
        ...stamps,
        sourceVersions,
        ...(matter ? { matter: matter.id } : {}),
        ...(instructions.length > 0 ? { instructions } : {}),
        ...(contests !== undefined && contests !== "" ? { contests } : {}),
        ...(draft ? { draft } : {}),
        ...(plugin ? { plugin } : {}),
        ...(runtimeApproval ? { runtimeApproval } : {}),
        ...(reviewFiles !== undefined && reviewFiles.length > 0
          ? { reviewFiles }
          : {}),
        ...(sound === undefined ? {} : { sound }),
        ...(subject !== undefined && subject !== "" ? { subject } : {}),
        ...(typed ? { origin: "typed" as const } : {}),
        ...(seenUpTo ? { seenUpTo } : {}),
        ...(ask.sendAt !== undefined
          ? { sendAt: new Date(ask.sendAt).toISOString() }
          : {}),
        ...(effectiveSince ? { since: effectiveSince } : {}),
        ...(askAgainAt === null ? {} : { askAgainAt }),
        asker,
        at,
        // In UTC, so deadlines sort as strings (`requestsForOwnerOf`).
        deadline: deadlineIso,
        id,
        kind: "asked" as const,
        schemaVersion: OWNER_REQUESTS_VERSION as typeof OWNER_REQUESTS_VERSION,
      };
      appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
        // In the same append as its card.
        ...mergeWithdrawalsOf(merged, id, now, replacing, hisAsk?.yielding),
        asked,
        // His typed card is never pushed nor in the open requests: delivered silently in its own append, so no reader ever sees it undelivered.
        // So is the main session's card it sends at once on his ask (`silent`): he is in the conversation; and, under
        // his Only what I ask, one that is no agent's of Life (`isUnasked`): it waits quietly in Life.
        // A Face ID check (`verifiesOwner`) delivers immediately (not silent) so it pushes while the caller waits in-turn;
        // an agent's under his Only what I ask is the gate's, like its other cards.
        ...(typed || silent || isUnasked
          ? [silentDeliveryOf(id, at)]
          : verifiesOwner && !isAgentsUnderOnlyAsked
            ? [faceIdDeliveryOf(id, at, faceIdHeldUntil)]
            : isStandingSend?.(asked) === true
              ? [holdOf(id, at, STANDING_SEND, iso(clock().getTime() + MIN))]
              : revisionDeliveryOf(revised, { agent: ask.agent, id }, now)),
      ]);
    };
    claim(subject, matter?.id, id, claims, write);
    if (version !== undefined) {
      mainSession?.cards.set(version, id);
    }
    logAsked(ask, asker, id, draft !== undefined, [
      ...(merged ? [merged.held, merged.waiting] : (replacing ?? [])),
      ...(hisAsk?.yielding ?? []),
    ]);
    return {
      ...(reviewFiles !== undefined && reviewFiles.length > 0
        ? {
            attachedFiles: reviewFiles.map((f, index) => ({ ...f, index })),
          }
        : {}),
      id,
      ...shown,
      ...(hisAsk && hisAsk.alsoOpen.length > 0
        ? { alsoOpen: hisAsk.alsoOpen }
        : {}),
      ...waitsOf(
        contests,
        draft,
        now,
        hisOpenCardsOf(
          cardsNow,
          { asker, changed: ask.changed, draft },
          contests,
          now
        )
      ),
    };
  });
}

/** Atomically records `runtime-approval-continued` on an expired or withdrawn runtime approval card (idempotent). */
export function markRuntimeApprovalContinued(
  id: string,
  now = clock()
): Promise<{
  alreadyContinued: boolean;
  card: Omit<SubmittedRequestForOwner, "state">;
  runtimeApproval: RuntimeApproval;
}> {
  return inOwnerRequestsTurn(() => {
    const card = readAll().get(id);
    if (!card || card.runtimeApproval === undefined) {
      throw notDone("This card is not a runtime approval request.");
    }
    const isWithdrawn = card.withdrawn !== undefined;
    const isPastDeadline =
      card.answer === undefined && Date.parse(card.deadline) <= now.getTime();
    if (!isWithdrawn && !isPastDeadline) {
      throw notDone("This approval request is not expired.");
    }
    if (card.continuedAt !== undefined) {
      return {
        alreadyContinued: true,
        card,
        runtimeApproval: card.runtimeApproval,
      };
    }
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        at: now.toISOString(),
        id,
        kind: "runtime-approval-continued",
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    ]);
    return {
      alreadyContinued: false,
      card: { ...card, continuedAt: now.toISOString() },
      runtimeApproval: card.runtimeApproval,
    };
  });
}

/** A new card's contest (`contestOfAskIn`); his typed card holds and waits on nothing when asked: it preempts only at his Send (`answerSubmittedRequest`). */
const askContestOf = (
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
const silentDeliveryOf = (id: string, at: string): Delivered => ({
  at,
  id,
  kind: "delivered",
  schemaVersion: OWNER_REQUESTS_VERSION,
  silent: true,
  verdict: "deliver",
});

/** Card `id`'s delivery at its ask (`at`), its push held by `rule` until `until`. */
const holdOf = (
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
const faceIdDeliveryOf = (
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
function logAsked(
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

/** What a writer read of the cards it may withdraw or replace, before its awaits (`cardsSeenNow`): checked again in its turn. */
export type CardsSeen = ReadonlyMap<
  string,
  Omit<SubmittedRequestForOwner, "state">
>;

/** The cards as stored now, kept as read: a writer hands it to `refuseChangedSince` in its turn. */
export const cardsSeenNow = (): CardsSeen => new Map(readAll());

/** What makes a card another card than the one read: its draft's words, an answer, a withdrawal, a send begun or ended. A gate's delivery or a rating is no change. */
const cardStampOf = (d: Omit<SubmittedRequestForOwner, "state"> | undefined) =>
  JSON.stringify(
    d
      ? [
          d.draft ? draftVersionOf(d.draft) : null,
          d.answer?.at ?? null,
          d.withdrawn?.at ?? null,
          d.sendStarted?.at ?? null,
          d.send?.at ?? null,
        ]
      : null
  );

/** Refused (`Not done`, nothing written) when any of `ids` changed since `seen` was read: its writer reads them again. Call in `inOwnerRequestsTurn`. */
function refuseChangedSince(seen: CardsSeen, ids: readonly string[]) {
  const now = readAll();
  const moved = ids.filter(
    (id) => cardStampOf(seen.get(id)) !== cardStampOf(now.get(id))
  );
  if (moved.length > 0) {
    throw notDone(
      `${moved.join(", ")} changed since you read ${moved.length > 1 ? "them" : "it"}; read again and ask again.`
    );
  }
}

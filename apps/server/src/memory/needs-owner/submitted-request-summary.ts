import { clock } from "../../core/clock";
import type { PayWith } from "../../core/settings";
import {
  answerIconOf,
  isPutOffRole,
  optionRoleOf,
} from "../../wire/answer-icon";
import type { AccessStatuses } from "../asks/access";
import { needsShownOf } from "../asks/needs";
import { shownReviewFilesOf } from "../asks/review-files";
import { readCachedAskVisual } from "../owner-requests/ask-visual-cache";
import { effectiveAskAgainAtOf } from "../owner-requests/later-time";
import { eventTargetOf } from "../owner-requests/owner-request-add";
import { requiresProofReviewOf } from "../owner-requests/owner-request-problems";
import type {
  RequestVersionAction,
  RequestVersionClosure,
} from "../owner-requests/owner-request-version";
import { cardVersionOf } from "../owner-requests/owner-request-version";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import {
  doneSeenByOf,
  doneSeenShownOf,
  isOwnerComposedMessage,
} from "../owner-requests/submitted-request-events";
import {
  isPlainNoOf,
  blockedByOf,
  sendBlockOf,
  isRevisingOf,
  openNotSentOf,
  readAll,
  sendAtAheadOf,
} from "../owner-requests/submitted-request-state";
import type { MatterId } from "./owner-request-context";
import {
  NO_SAID,
  optionClosuresFor,
  ridingOf,
  sessionOf,
  versionClosuresOf,
} from "./owner-request-context";

// An agent's card as the open requests and the thread show it, built from its stored question.

/** What a submitted request's card holds beyond every check's shape (`owner-request-model.ts`): its `ask` line, its `recommended` option, a draft's quick `edits`, what a replacing card `changed`, its needs with their lines (an access need's steps with their status, from `access`, the Mac's statuses read once per read), how and whether Life saw it done, its plan's steps and what they were gathered from, its options with what each takes, its last send that did not go, the older card it replaces ("Replaces an older draft"), his change asked of its draft
 * (`revision`: being redone, or not changed once `REVISION_WAIT` passed) and, on the card that made it, his words it
 * answered (`revised`). */
export const submittedRequestOf = (
  d: Omit<SubmittedRequestForOwner, "state">,
  access: AccessStatuses = { statuses: {} },
  payWith: PayWith = [],
  eventTarget = eventTargetOf(d)
) => ({
  ask: d.ask ?? null,
  changed: d.changed ?? null,
  // A `maybe` Life no longer looks for (its code came to ask another amount, or payments went off) is no longer put to him.
  doneSeen: doneSeenShownOf(
    d.doneSeen?.state === "maybe" && doneSeenByOf(d) === "tap"
      ? undefined
      : d.doneSeen,
    d.needs
  ),
  doneSeenBy: doneSeenByOf(d),
  edits: d.edits ?? null,
  gathered: d.gathered ?? null,
  ...(d.multiSelect ? { multiSelect: true } : {}),
  needs: needsShownOf(d.needs, access, payWith, undefined, eventTarget),
  notSent: openNotSentOf(d),
  options: d.options.map((option) => {
    const { closesReply, ...o } = option;
    const icon = answerIconOf(o);
    const role = optionRoleOf(
      { group: "agent question", plan: d.plan },
      { ...o, closesReply, ...(icon === undefined ? {} : { icon }) }
    );
    const isAskerPlainNo =
      closesReply !== true && !isPutOffRole(role) && isPlainNoOf(option);
    return {
      ...o,
      ...(isAskerPlainNo ? { plainNo: true as const } : {}),
      ...(d.reviewFiles !== undefined && d.reviewFiles.length > 0
        ? {
            requiresProofReview: requiresProofReviewOf(option, d.reviewFiles),
          }
        : {}),
      ...(closesReply === true ? { role: "no-reply" as const } : {}),
      takes: o.takes ?? null,
    };
  }),
  plan: d.plan ?? null,
  ...(d.plugin === undefined ? {} : { plugin: d.plugin }),
  ...(d.runtimeApproval === undefined
    ? {}
    : { runtimeApproval: d.runtimeApproval }),
  ...(d.continuedAt === undefined ? {} : { continuedAt: d.continuedAt }),
  recommended: d.recommended ?? null,
  ...(d.remainderOf === undefined ? {} : { remainderOf: d.remainderOf }),
  replaces: d.replaces ?? null,
  ...(d.reviewFiles !== undefined && d.reviewFiles.length > 0
    ? { reviewFiles: shownReviewFilesOf(d.reviewFiles) }
    : {}),
  ...(d.sound === undefined ? {} : { sound: d.sound }),
  revised: revisedWordsOf(d),
  revision: revisionShownOf(d),
  scheduledFor: d.schedule?.sendAt,
  sendAt: sendAtAheadOf(d, clock()),
  visual: d.visual ?? readCachedAskVisual(d),
});

/** His ask to change card `d`'s draft as every reader shows it: being redone, or not changed once `REVISION_WAIT` passed. */
export const revisionShownOf = (
  d: Pick<SubmittedRequestForOwner, "revision">,
  now = clock()
) =>
  d.revision
    ? {
        at: d.revision.at,
        state: isRevisingOf(d, now)
          ? ("redoing" as const)
          : ("not_changed" as const),
        words: d.revision.words,
      }
    : null;

/** Act-relevant `doneSeen` fields for `cardVersionOf` (mirrors `submittedRequestOf`'s payment suppression). */
export function doneSeenVersionOf(
  d: Omit<SubmittedRequestForOwner, "state">
): RequestVersionAction["doneSeen"] {
  if (
    !d.doneSeen ||
    (d.doneSeen.state === "maybe" && doneSeenByOf(d) === "tap")
  ) {
    return undefined;
  }
  return {
    ...(typeof d.doneSeen.eventId === "string" && d.doneSeen.eventId !== ""
      ? { eventId: d.doneSeen.eventId }
      : {}),
    state: d.doneSeen.state,
  };
}

/** `cardVersion` of a stored `SubmittedRequestForOwner`, its one source (the open requests, `agentQuestionCheckOf`, `chat-page`, `shared-write`, and `answer-result`). */
export const agentQuestionVersionOf = (
  d: Omit<SubmittedRequestForOwner, "state">,
  closures?: readonly RequestVersionClosure[],
  eventTarget = eventTargetOf(d)
) => {
  const doneSeen = doneSeenVersionOf(d);
  const askAgainAt = effectiveAskAgainAtOf(d.askAgainAt, d.deadline, clock());
  const effectiveClosures =
    closures ??
    (d.draft !== undefined &&
    !isOwnerComposedMessage(d) &&
    (d.matter === undefined || d.matter === "") &&
    (d.subject === undefined || d.subject === "")
      ? versionClosuresOf(
          optionClosuresFor(
            {
              group: "agent question",
              hasDraft: true,
              matter: undefined,
              options: d.options,
              subject: undefined,
            },
            [],
            []
          )
        )
      : undefined);
  return cardVersionOf(
    {
      about: [],
      ...(askAgainAt === null ? {} : { askAgainAt }),
      draft: d.draft ?? null,
      goal: null,
      group: "agent question",
      options: d.options.map((o) => ({ ...o, takes: o.takes ?? null })),
      ref: d.id,
      // As his Send obeys it: a time that passed, or whose send failed, is no longer one. Once he approved it, it stays his.
      sendAt: d.schedule ? d.sendAt : sendAtAheadOf(d, clock()),
      subject: d.subject ?? null,
    },
    {
      ...(askAgainAt === null ? {} : { askAgainAt }),
      blockedBy: sendBlockOf(d),
      purchase: d.needs?.find((n) => n.kind === "purchase"),
      eventTarget,
      ...(effectiveClosures === undefined
        ? {}
        : { closures: effectiveClosures }),
      ...(doneSeen ? { doneSeen } : {}),
      ...(d.reviewFiles !== undefined && d.reviewFiles.length > 0
        ? { reviewFiles: d.reviewFiles }
        : {}),
    }
  );
};

/** An agent's card as he is asked it, open or answered (the thread's closed card is this card plus its state): its `riding`, the matters its step rides on. */
export const agentQuestionCheckOf = (
  d: Omit<SubmittedRequestForOwner, "state">,
  access: AccessStatuses,
  payWith: PayWith = [],
  riding: Iterable<MatterId> = [],
  closures?: readonly RequestVersionClosure[],
  eventTarget = eventTargetOf(d)
) => {
  const askAgainAt = effectiveAskAgainAtOf(d.askAgainAt, d.deadline, clock());
  return {
    ...NO_SAID,
    about: [],
    agent: d.agent ?? null,
    ...(askAgainAt === null ? {} : { askAgainAt }),
    asker: d.asker,
    at: d.at,
    blockedBy: blockedByOf(d),
    cardVersion: agentQuestionVersionOf(d, closures, eventTarget),
    clips: [],
    context: d.context || null,
    deadline: d.deadline,
    draft: d.draft ?? null,
    goal: null,
    group: "agent question" as const,
    // The gate's reading of what is at stake orders it (`requestOrderOf`): only high moves it.
    ...(d.delivered?.readings?.importance === "high"
      ? { importance: "high" as const }
      : {}),
    isPlan: d.plan !== undefined,
    kind: "agent question" as const,
    likelyPeople: [],
    links: d.links,
    ...sessionOf(d),
    onMatters: [],
    onSilence: d.onSilence,
    ...submittedRequestOf(d, access, payWith, eventTarget),
    question: d.question,
    ref: d.id,
    ridesOn: { ...ridingOf(riding), observations: 0, pages: 0 },
    subject: d.subject ?? null,
    title: d.title,
  };
};

/** His words the card `d` answered, when it `revises` the card he asked to change. */
const revisedWordsOf = (d: Pick<SubmittedRequestForOwner, "revises">) => {
  const r =
    typeof d.revises === "string" && d.revises !== ""
      ? readAll().get(d.revises)?.revision
      : undefined;
  return r ? { at: r.at, words: r.words } : null;
};

import { adminNeedOf, signInNeedOf } from "../asks/needs";
import type { StoredReviewFile } from "../asks/review-files";
import { isNonApprovalReviewOption } from "../owner-requests/owner-request-problems";
import { hasOptionMarkWhere } from "../owner-requests/request-submission";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "../owner-requests/submitted-request-events";
import type { Act } from "../owner-requests/submitted-request-state";
import {
  actOfOption,
  isPlainNoOf,
  isRevisingOf,
  OWNER_ANSWER_ACTS,
} from "../owner-requests/submitted-request-state";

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
  const isNonOwner = via === "standing" || via === "auto";
  const refusals: Record<Act, string | false> = {
    add: (!can.canAdd || isNonOwner) && `an event is added ${own}`,
    end: (!can.canEnd || isNonOwner) && `a step is closed ${own}`,
    look: (!can.canLook || isNonOwner) && `Life looks for a step done ${own}`,
    pay: isNonOwner && `a purchase needs phone approval`,
    run: (!can.canRun || isNonOwner) && `an admin command runs ${own}`,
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

/** An app too old for an option meets its refusal: where he updates it, the same in every app. */
const TO_UPDATE = "To update it: Settings > Computer > Updates.";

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
  if (d.asker === "life" && options.includes("open_encryption")) {
    return `Encrypt from the newest Life app. ${TO_UPDATE}`;
  }
  if (picked.some((o) => o.showsComputer)) {
    return `Open your computer's screen from the newest Life app on your phone. ${TO_UPDATE}`;
  }
  if (picked.some((o) => o.runsAdmin) !== isAdminApproved) {
    return `Approve this in the newest Life app on your phone. ${TO_UPDATE}`;
  }
  if (picked.some((o) => o.signsIn) !== isSignedIn) {
    return `Sign in from this card in the newest Life app. ${TO_UPDATE}`;
  }
  if (picked.some((o) => o.verifiesOwner)) {
    if (!isOwnerVerified) {
      return picked.some((o) => o.unlocksHost)
        ? `Confirm on your phone. ${TO_UPDATE}`
        : `Confirm on your phone or Mac. ${TO_UPDATE}`;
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
export function requiredReviewFilesFor(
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
export const brokenReviewFileMessage = (file: StoredReviewFile) =>
  `required proof "${file.name}" is unavailable or changed since this request was prepared; retry loading it or ask for a revised file.`;

/** What makes an answer to `d` refused, in words; false when nothing does. An act (`actOfOption`) is his own app's alone: a send `via` the connector, an end or a look only where host gives `end` or `look` (`canEnd`, `canLook`). */
export function answerProblemOf(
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
  const wordless =
    typeof note === "string" && note !== ""
      ? undefined
      : picked.find((o) => o.takes);
  const early = pickProblemOf(
    d,
    options,
    picked,
    note,
    isSignedIn,
    isOwnerVerified,
    isAdminApproved
  );
  if (early !== false) {
    return early;
  }
  if (options.length === 0 && (note === undefined || note === "")) {
    return "pick an option or give his words as `note`.";
  }
  if (d.multiSelect !== true && new Set(options).size > 1) {
    return "this card takes one pick.";
  }
  if (
    d.multiSelect === true &&
    options.length > 1 &&
    picked.some(isPlainNoOf)
  ) {
    return "its plain no is picked alone.";
  }
  return (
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
    (via === "auto" &&
      (!isSignedIn ||
        options.length !== 1 ||
        Boolean(note) ||
        picked.length !== 1 ||
        picked[0]?.signsIn !== true) &&
      "automatic sign-in may only answer a sign-in card with its `signsIn` option.") ||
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
    (() => {
      const actProblem = actProblemOf(acts, via, {
        canAdd,
        canEnd,
        canLook,
        canRun,
      });
      if (typeof actProblem === "string" && actProblem !== "") {
        return actProblem;
      }
      return wordless
        ? `${wordless.id} takes his words: give them as \`note\`.`
        : false;
    })()
  );
}

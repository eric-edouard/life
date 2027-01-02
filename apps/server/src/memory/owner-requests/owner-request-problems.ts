import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { isLifeActIcon } from "../../wire/answer-icon";
import type { StoredDraft } from "../asks/draft";
import { NEED_KINDS } from "../asks/needs";
import {
  effectOf,
  instructionsOn,
  readInstructionsAt,
} from "../matters/instructions";
import { sourceVersionsOfMatter } from "../matters/matter-delivery";
import { readMatterById, readMergedInto } from "../matters/matter-index-reads";
import type { MatterStepNow } from "../matters/matter-steps";
import { openStepsOf } from "../matters/matter-steps";
import { matterSubjectOf } from "../matters/matter-subject";
import { lifeRefsOf } from "../refs/refs";
import { draftPersonOf } from "./draft-ask-parts";
import {
  adminProblemOf,
  browserProblemOf,
  eventProblemOf,
  loadProblemOf,
  lookProblemOf,
  markCountOf,
  optionNeedProblemOf,
  planProblemOf,
  purchaseProblemOf,
  showsComputerProblemOf,
  signInReadyProblemOf,
  verifiesOwnerProblemOf,
} from "./owner-request-need-problems";
import type { Ask } from "./request-submission";
import {
  DROP_ICONS,
  hasOptionMarkWhere,
  isRedraftOf,
  Option,
} from "./request-submission";
import {
  isDiscardOf,
  isDiscardedOf,
  isDroppedOf,
  isPlainNoOf,
  RESERVED_LIFE_OPTION_IDS,
} from "./submitted-request-acts";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

// What breaks a card's rules beyond its shape (`submitOwnerRequest`), in words the asking agent can fix, each naming the
// ask page that explains it (`fetch("ask/<name>")`, `request-submission.ts`).

const WHITESPACE = /\s+/;
/** Parts whose rules are a page of their own, by the field that holds them. */
const PAGE_OF_FIELD: Record<string, string> = {
  doneSeenBy: "payment",
  draft: "draft",
  gathered: "plan",
  options: "options",
  plan: "plan",
  visual: "visual",
};

/** Where to read about the first field `error` refused: its ask page (`fetch("ask/<name>")`), a need's by its kind. */
export function pageHintOf(request: { needs?: unknown }, error: z.ZodError) {
  const [field, i] = error.issues[0]?.path ?? [];
  const item: unknown =
    field === "needs" && Array.isArray(request.needs)
      ? request.needs[Number(i)]
      : undefined;
  const kind =
    item !== null &&
    typeof item === "object" &&
    "kind" in item &&
    typeof item.kind === "string"
      ? item.kind
      : undefined;
  const page =
    kind !== undefined && NEED_KINDS.some((k) => k === kind)
      ? kind
      : PAGE_OF_FIELD[String(field)];
  return typeof page === "string" && page !== ""
    ? ` Read fetch("ask/${page}").`
    : "";
}

/** What breaks a card's draft rules: `edits` only with a `draft`. */
const draftRulesProblemOf = (ask: z.infer<typeof Ask>) =>
  ask.edits &&
  !ask.draft &&
  "`edits` go only with a `draft`: quick changes to its message";

/**
 * What breaks the one option that sends a card's draft, once Life resolved it (`resolveDraft`): a draft it can send
 * needs exactly one `outgoing` option; a draft it can't send now (`sendBlocked`) is his to copy, with none. False when
 * nothing does.
 */
export function outgoingProblemOf(
  options: readonly { outgoing?: true }[],
  draft: StoredDraft | undefined
) {
  const outgoing = options.filter((o) => o.outgoing).length;
  if (
    draft === undefined ||
    typeof draft.sendBlocked !== "string" ||
    draft.sendBlocked === ""
  ) {
    return (
      draft !== undefined &&
      outgoing !== 1 &&
      "a `draft` needs the one option that sends it marked `outgoing`"
    );
  }
  return (
    outgoing > 0 &&
    `Life can't send into ${draft.to} now (${draft.sendBlocked}): the draft is his to copy and send himself, so no option is \`outgoing\`; mark the one for when he sent it \`ends\``
  );
}

/** Why a card's `question` or `deadline` is refused, read from its raw fields so a refusal for its shape names them too: none when they pass or are absent. */
export const timeAndQuestionProblemsOf = (
  request: { deadline?: unknown; question?: unknown },
  now: Date
): string[] => {
  const ahead =
    typeof request.deadline === "string"
      ? Date.parse(request.deadline) - now.getTime()
      : Number.NaN;
  return [
    typeof request.question === "string" &&
      !request.question.trim().endsWith("?") &&
      "`question` must end in a ?",
    !(ahead > 0) && "the deadline must be in the future",
  ].filter((p): p is string => typeof p === "string");
};

/** His own words, the last answer of every agent's card (the phone's), which no option repeats. */
const TELL = /^tell the agent\b/i;
/** An option that names the agent's own controls: those are his agent sheet's, and a pick of it only says the word. ponytail: English words only; a label in another language gets through. */
const AGENT_CONTROL = /\b(stop|pause|restart|resume|kill)\b.*\bagent\b/i;
/** A label after the first shares its row with two others: a third of the phone's row at its size. */
const SHARED_ROW_CHARS = 14;

/** How many options a card may have, and a multi-select card. */
const MOST_OPTIONS = 3;
const MOST_MULTI_SELECT_OPTIONS = 4;

/** Why a card has more options than `most`, its limit: 2 or 3, 4 on a multi-select card. */
const tooManyOptionsWordsOf = (most: number): string =>
  `at most ${most} options: his own words, "Tell the agent…", are always the card's last answer (fetch("ask/options"))`;

/** What the option rules read of a card: its options, whether he may tick several, and the recommended one. */
type OptionsPart = Pick<
  z.infer<typeof Ask>,
  "multiSelect" | "options" | "recommended"
>;

/** The option rules that read nothing else of a card, for a card refused for its shape (`parseAsk`): ids or labels twice, too many, a label too long; none when they pass or its options are not readable. */
export const optionProblemsOf = (
  request: Record<string, unknown>
): string[] => {
  const parsed = z.array(Option).safeParse(request.options);
  if (!parsed.success) {
    return [];
  }
  const options = parsed.data;
  return optionRulesProblemsOf({
    multiSelect: request.multiSelect === true ? true : undefined,
    options,
    recommended:
      typeof request.recommended === "string" ? request.recommended : undefined,
  });
};

/** Every break of the rules that read only a card's options (`OptionsPart`): ids or labels twice, too many, his own words or the agent's controls as an option, a label too long, Life's icons; none when they pass. */
function optionRulesProblemsOf(part: OptionsPart): string[] {
  const { options } = part;
  const ids = options.map((o) => o.id);
  const labels = options.map((o) => o.label.trim().toLowerCase());
  const most = part.multiSelect ? MOST_MULTI_SELECT_OPTIONS : MOST_OPTIONS;
  const reservedIds = options
    .filter((o) => RESERVED_LIFE_OPTION_IDS.has(o.id))
    .map((o) => `\`${o.id}\``);
  const lifeIcons = options
    .filter((o) => o.icon !== undefined && isLifeActIcon(o.icon))
    .map((o) => `\`${o.icon}\` on \`${o.id}\``);
  const iconOnAct = options
    .filter(
      (o) =>
        o.icon !== undefined && hasOptionMarkWhere([o], (rule) => rule.iconFree)
    )
    .map((o) => `\`${o.id}\``);
  return [
    new Set(ids).size !== ids.length && "option ids repeat",
    reservedIds.length > 0 &&
      `remove reserved option id(s) ${reservedIds.join(", ")}: the option ids \`discard\`, \`take-over\`, \`handle-it\`, and \`no-reply\` are reserved for Life: Life adds "Discard" and "No reply needed" on draft cards itself (fetch("ask/options"))`,
    options.length > most && tooManyOptionsWordsOf(most),
    new Set(labels).size !== labels.length && "option labels repeat",
    options.some((o) => TELL.test(o.label.trim())) &&
      'no option is "Tell the agent…": his own words are always the card\'s last answer (fetch("ask/options"))',
    options.some((o) => AGENT_CONTROL.test(o.label.trim())) &&
      "no option controls the agent (stop, pause, restart): that is his agent sheet's, and a pick of it only says the word",
    labelLengthProblemOf(part),
    lifeIcons.length > 0 &&
      `omit \`icon\` (${lifeIcons.join(", ")}): the icons send, add_to_calendar, done and agent are Life's: it draws them on the options it acts on (fetch("ask/options"))`,
    options.some(
      (o) =>
        o.ends !== undefined &&
        o.icon !== undefined &&
        !DROP_ICONS.includes(o.icon)
    ) &&
      'an `ends` option closes the step or matter: no icon (Life draws done), or `drop` or `no` (fetch("ask/options"))',
    iconOnAct.length > 0 &&
      `omit \`icon\` on ${iconOnAct.join(", ")}: an \`outgoing\`, \`adds\`, \`looks\`, \`runsAdmin\`, \`showsComputer\` or \`verifiesOwner\` option has no \`icon\`: Life draws its own (fetch("ask/options"))`,
  ].filter((p): p is string => typeof p === "string" && p !== "");
}

/** Maximum horizon for `Ask.sendAt`: 365 days ahead. */
const SEND_AT_MAX_DAYS = 365;

/** What breaks a card's `sendAt` rules: only beside a draft, future, at most 365 days ahead, never with `replacesMessage` or `reviewFiles`. */
function sendAtProblemOf(ask: z.infer<typeof Ask>, now: Date) {
  if (ask.sendAt === undefined) {
    return false;
  }
  if (ask.draft === undefined) {
    return "`sendAt` goes only with a `draft`";
  }
  if (ask.draft.replacesMessage !== undefined) {
    return "`sendAt` cannot be used with `replacesMessage`";
  }
  if (ask.reviewFiles !== undefined && ask.reviewFiles.length > 0) {
    return "`sendAt` cannot be used with `reviewFiles`";
  }
  const ahead = Date.parse(ask.sendAt) - now.getTime();
  if (!(ahead > 0)) {
    return "`sendAt` must be in the future";
  }
  if (ahead > SEND_AT_MAX_DAYS * DAY) {
    return `\`sendAt\` can be at most ${SEND_AT_MAX_DAYS} days ahead`;
  }
  return false;
}

/** Every break of the card's rules beyond its shape, in words the agent can fix, all at once (one refusal, one retry); none when nothing breaks. */
export function requestSubmissionProblemsOf(
  ask: z.infer<typeof Ask>,
  now: Date
): string[] {
  const silence = ask.options.find((o) => o.id === ask.onSilence);
  return [
    draftRulesProblemOf(ask),
    sendAtProblemOf(ask, now),
    silenceProblemOf(ask, silence),
    lookProblemOf(ask, silence),
    optionNeedProblemOf(ask, silence, "adds", "event", "is added"),
    eventProblemOf(ask),
    signInReadyProblemOf(ask),
    browserProblemOf(ask, now),
    optionNeedProblemOf(ask, silence, "runsAdmin", "admin", "runs"),
    adminProblemOf(ask),
    optionNeedProblemOf(ask, silence, "pays", "purchase", "is paid"),
    purchaseProblemOf(ask),
    optionNeedProblemOf(ask, silence, "signsIn", "signin", "signs in"),
    verifiesOwnerProblemOf(ask, silence),
    showsComputerProblemOf(ask, silence),
    planProblemOf(ask),
    ...timeAndQuestionProblemsOf(ask, now),
    multiSelectProblemOf(ask),
    reviewFilesProblemOf(ask),
    ...optionRulesProblemsOf(ask),
    loadProblemOf(ask),
  ].filter((p): p is string => typeof p === "string" && p !== "");
}

/** Labels that fit their pill: the recommended one (each, on a multi-select card's rows) at most five words, the others short enough to share a row. */
function labelLengthProblemOf(ask: OptionsPart) {
  const wordCount = (o: { label: string }) =>
    o.label.trim().split(WHITESPACE).length;
  const isWordy = (o: { label: string }) => wordCount(o) > 5;
  if (ask.multiSelect) {
    const bad = ask.options.filter(isWordy);
    return (
      bad.length > 0 &&
      `shorten ${bad.map((o) => `"${o.label.trim()}" (${wordCount(o)} words)`).join(", ")}: each option's \`label\` is at most five words`
    );
  }
  const first = ask.options.find(
    (o) => o.id === (ask.recommended ?? ask.options[0]?.id)
  );
  if (first !== undefined && isWordy(first)) {
    return `shorten "${first.label.trim()}" (${wordCount(first)} words): the recommended option's \`label\` is at most five words`;
  }
  const tooLong = ask.options.filter(
    (o) => o !== first && o.label.trim().length > SHARED_ROW_CHARS
  );
  return (
    tooLong.length > 0 &&
    `shorten ${tooLong.map((o) => `"${o.label.trim()}" (${o.label.trim().length} chars)`).join(", ")}: an option other than the recommended one is at most ${SHARED_ROW_CHARS} characters: they share the row below it`
  );
}

/** A multi-select card is a choice among things: no draft, plan or option Life acts on (each is one pick's act). */
function multiSelectProblemOf(ask: z.infer<typeof Ask>) {
  return (
    ask.multiSelect &&
    (ask.options.some((o) => o.id === ask.recommended && isPlainNoOf(o)) ||
      ask.draft !== undefined ||
      ask.plan !== undefined ||
      ask.options.some((o) => markCountOf(o) > 0)) &&
    'a `multiSelect` card has no `draft`, no `plan` and no option mark, and its `recommended` is never its plain no: ask those on a card of their own (fetch("ask/options"))'
  );
}

/** What breaks `reviewFiles` rules: any `optionId` must name one of the card's options. */
function reviewFilesProblemOf(ask: z.infer<typeof Ask>) {
  if (ask.reviewFiles === undefined || ask.reviewFiles.length === 0) {
    return false;
  }
  const ids = new Set(ask.options.map((o) => o.id));
  const bad = ask.reviewFiles.find(
    (f) => f.optionId !== undefined && !ids.has(f.optionId)
  );
  return (
    bad !== undefined &&
    `reviewFiles optionId "${bad.optionId}" is not one of the card's options`
  );
}

/** Whether `o` is a non-approval option that never requires inspecting bound `reviewFiles`. */
export const isNonApprovalReviewOption = (o: {
  closesReply?: true;
  discards?: true;
  icon?: string;
  outgoing?: true;
  showsComputer?: true;
}) =>
  isPlainNoOf(o) ||
  isDiscardOf(o) ||
  o.showsComputer === true ||
  o.icon === "later";

/** Whether his pick of `option` needs its proof seen first: the mark his apps read. Never from an asker's id or label. */
export const requiresProofReviewOf = (
  option: Parameters<typeof isNonApprovalReviewOption>[0] & { id: string },
  reviewFiles: readonly { optionId?: string }[]
): boolean =>
  !isNonApprovalReviewOption(option) &&
  reviewFiles.some((f) => f.optionId === undefined || f.optionId === option.id);

/** What is wrong with the option `onSilence` names; false when nothing is. */
function silenceProblemOf(
  ask: z.infer<typeof Ask>,
  silence: z.infer<typeof Option> | undefined
) {
  if (ask.onSilence !== null && !silence) {
    return "`onSilence` must be an option id";
  }
  if (silence?.outgoing === true) {
    return "`onSilence` never takes an `outgoing` option: on silence nothing goes out";
  }
  if (
    silence !== undefined &&
    ask.reviewFiles !== undefined &&
    ask.reviewFiles.length > 0 &&
    ask.reviewFiles.some(
      (f) =>
        f.optionId === silence.id ||
        (f.optionId === undefined && !isNonApprovalReviewOption(silence))
    )
  ) {
    return "`onSilence` never takes a proof-bound approval option: on silence nothing approves attached `reviewFiles`";
  }
  return false;
}

export { rawContextProblemsOf } from "./owner-request-need-problems";

/** What breaks the rules of the fields every agent's card writes (`ask`, `push`, `recommended`; asked of a registered agent and of a paired one); false when nothing does. */
export function askFieldsProblemOf(ask: {
  ask?: string;
  options?: readonly { id: string }[];
  push?: string;
  recommended?: string;
}) {
  const missing = (["ask", "push", "recommended"] as const).filter(
    (k) => ask[k] === undefined
  );
  return (
    (missing.length > 0 &&
      `a card writes ${missing.map((k) => `\`${k}\``).join(", ")}: \`ask\` what he does in one short imperative line, \`push\` how to tell him (\`now\`, \`good_moment\` or \`none\`), \`recommended\` the id of the option you recommend`) ||
    (ask.options?.some((o) => o.id === ask.recommended) !== true &&
      "`recommended` is one of the options' ids")
  );
}

/** What a new card rides on: its matter, its draft's chat once resolved, and when he last gave its asker words of his own. */
interface AskedOn {
  askedAt?: string;
  chat?: string;
  matter?: string;
}

/**
 * What refuses a card on the subject of an earlier card he dropped (`isDroppedOf`, case drop-answer-refuses-reask) or
 * discarded (`isDiscardedOf`, a draft alone), whoever asked it (`earlier`): the same subject is asked again only on a real change. On a
 * matter (`sources`, its cited sources now), one of its sources changed since that card (`sourceVersionsOf` against the
 * card's stamp; a card before the stamp: a source newer than it), whatever the new card says; off a matter, the new card
 * says what `changed`. His own words to the asker since a Discard (`askedAt`) ask for a draft again. His silence or a withdrawal refuses nothing: the asker judges them from its context.
 * `matter`: the matter the new one rides on. False when nothing does.
 */
function repeatProblemOf(
  ask: Pick<z.infer<typeof Ask>, "changed" | "draft" | "subject">,
  earlier: readonly Pick<
    SubmittedRequestForOwner,
    | "answer"
    | "at"
    | "draft"
    | "matter"
    | "options"
    | "sourceVersions"
    | "subject"
  >[],
  { askedAt, chat, matter }: AskedOn,
  matterNow?: MatterNow
) {
  const isSame = (d: Pick<SubmittedRequestForOwner, "matter" | "subject">) =>
    (ask.subject !== undefined &&
      (d.subject === ask.subject || d.matter === ask.subject)) ||
    (matter !== undefined && d.matter === matter);
  const sources = matterNow && sourcesOfMatter(matterNow);
  const versions = matterNow && sourceVersionsOfMatter(matterNow);
  // After his Drop or Discard, his edit is no change: only what the agent says changed besides it.
  const isUnchanged = (
    d: Pick<SubmittedRequestForOwner, "at" | "sourceVersions">
  ) => {
    if (!sources) {
      return ask.changed?.some((c) => !isRedraftOf([c])) !== true;
    }
    return d.sourceVersions === undefined
      ? !sources.some((s) => Date.parse(s.at) > Date.parse(d.at))
      : d.sourceVersions === versions;
  };
  // Two drafts on no matter and no subject are the same one when they go into the same chat.
  const isSameChatAlone = (
    d: Pick<SubmittedRequestForOwner, "draft" | "matter" | "subject">
  ) =>
    chat !== undefined &&
    d.draft?.chat === chat &&
    [matter, ask.subject, d.matter, d.subject].every((x) => x === undefined);
  const isAskedSince = (d: Pick<SubmittedRequestForOwner, "answer" | "at">) =>
    [askedAt, matterNow?.handBack?.at].some(
      (at) =>
        at !== undefined && Date.parse(at) >= Date.parse(d.answer?.at ?? d.at)
    );
  if (
    ask.draft !== undefined &&
    earlier.some(
      (d) =>
        isDiscardedOf(d) &&
        (isSame(d) || isSameChatAlone(d)) &&
        !isAskedSince(d) &&
        isUnchanged(d)
    )
  ) {
    return sources
      ? "he discarded a draft on this matter and none of its sources changed since: the reply stays owed, but draft it again only once one does or he asks for a draft"
      : "he discarded this draft: the reply stays owed, but draft it again only when he asks for one or with `changed`, what really changed";
  }
  if (earlier.some((d) => isDroppedOf(d) && isSame(d) && isUnchanged(d))) {
    return sources
      ? "he dropped a card on this matter and none of its sources changed since: ask again only once one does (a new message, a new reading)"
      : "he dropped a card on this subject: ask again only with `changed`, what changed (a deadline, a condition, an option, the message)";
  }
  return false;
}

/**
 * What breaks the rules of an `ends` option, in words the agent can fix; false when nothing does. `matter`: the open
 * matter the subject is or rides on. A step's card closes its subject, which must be one of the matter's open steps
 * (`openStepsOf`); a matter's needs one open (nothing else closes a matter by his word).
 */
export function endsProblemOf(
  ask: z.infer<typeof Ask>,
  matter?: { id: string; steps: readonly MatterStepNow[] }
) {
  const ends = ask.options.filter((o) => o.ends);
  if (ends.length === 0) {
    return false;
  }
  return (
    (ends.some((o) => o.outgoing) &&
      "an option acts outside Life (`outgoing`) or closes in Life (`ends`), never both") ||
    (ends.some((o) => o.id === ask.onSilence) &&
      "`onSilence` never takes an `ends` option: only his pick closes anything") ||
    (!matter &&
      "`ends` needs a `subject` on an open matter (its id or a step's)") ||
    (ends.some((o) => o.ends === "step") &&
      (matter?.id === ask.subject ||
        openStepsOf(matter ?? { steps: [] }, ask.subject).length === 0) &&
      "`ends: \"step\"` needs `subject` to be one of the matter's open steps (a to-do, promise, wait or to-do item), not the matter's id") ||
    (openStepsOf(matter ?? { steps: [] }).length === 0 &&
      '`ends: "matter"` needs an open to-do, promise, wait or to-do item on the matter') ||
    unshownStepsProblemOf(ask, matter)
  );
}

/**
 * A done option that ends a whole matter closes every open step (`openStepsOf`), so the card must show each one with what
 * shows it done, item by item: every open step a `life:` link in its `context` (life#2087: a birthday's dinner payments
 * closed the rental he had promised). A drop (`DROP_ICONS`) says it won't be done and needs none. False when all are shown.
 */
function unshownStepsProblemOf(
  ask: z.infer<typeof Ask>,
  matter?: { steps: readonly MatterStepNow[] }
) {
  if (
    !ask.options.some(
      (o) => o.ends === "matter" && !DROP_ICONS.includes(o.icon ?? "")
    )
  ) {
    return false;
  }
  const shown = new Set(lifeRefsOf(ask.context));
  const unshown = openStepsOf(matter ?? { steps: [] }).filter(
    (s) => !shown.has(s.ref)
  );
  return (
    unshown.length > 0 &&
    `\`ends: "matter"\` closes every open step, and the card shows no evidence for ${unshown.map((s) => `"${s.text.slice(0, 80)}" (${s.ref})`).join(", ")}: link each one in \`context\` beside what shows it done, or close only the steps your evidence covers (\`ends: "step"\`) and ask about the rest`
  );
}

/** What refuses a card's draft where his instructions in force (`inForce`, `instructionsFor`) say Life drafts no replies (`no-drafts` over `drafts`, `effectOf`); false when nothing does. */
const draftsProblemOf = (
  ask: Pick<z.infer<typeof Ask>, "draft">,
  inForce: Parameters<typeof effectOf>[0]
) =>
  ask.draft !== undefined &&
  effectOf(inForce, "drafts", "no-drafts") === false &&
  "he asked Life to draft no replies here: ask what you need without a `draft`, or leave the reply to him";

/**
 * His instructions in force on a card at any instant, the one reader the card agent tool server, the gate and the push share: its matter as every
 * reader sees it (`subjectOfMatter`: its people, projects and channels), its draft's chat, channel and person, its
 * agent's project when known, and everything's.
 */
export function requestInstructionsAt(
  c: {
    /** Where a record that is no card and no matter comes from. */
    channels?: readonly string[];
    draft?: Partial<Pick<StoredDraft, "channel" | "chat" | "to">> | null;
    matter?: string | null;
    /** Who its draft goes to as Life resolved its chat (`draftPersonOf`): a stored draft's `to` is the chat's name. */
    people?: readonly string[];
    project?: string | null;
    projects?: readonly string[];
  },
  instructionsAt = readInstructionsAt()
) {
  const m =
    typeof c.matter === "string" && c.matter !== ""
      ? readMatterById(readMergedInto()(c.matter))
      : undefined;
  const of = m ? matterSubjectOf(m) : { matter: c.matter ?? undefined };
  const subject = {
    ...of,
    channels: [
      ...(of.channels ?? []),
      ...(c.channels ?? []),
      ...[c.draft?.channel, c.draft?.chat, c.draft?.to].filter(
        (x): x is string => Boolean(x)
      ),
    ],
    people: [
      ...(of.people ?? []),
      ...(c.draft?.to?.startsWith("person:") === true ? [c.draft.to] : []),
      ...(c.people ?? []),
    ],
    projects: [
      ...(of.projects ?? []),
      ...(c.projects ?? []),
      ...(typeof c.project === "string" && c.project !== "" ? [c.project] : []),
    ],
  };
  return (now: Date) => instructionsOn(instructionsAt(now), subject);
}

/** Card `c` as `requestInstructionsAt` takes it, with who its draft goes to: a chat's draft names its person nowhere else. */
export const withDraftPerson = <C extends { draft?: StoredDraft | null }>(
  people: Parameters<typeof draftPersonOf>[0],
  c: C
) => {
  const person = c.draft ? draftPersonOf(people, c.draft) : null;
  return { ...c, people: person === null || person === "" ? [] : [person] };
};

/** `requestInstructionsAt` now. */
export const requestInstructionsOf = (
  c: Parameters<typeof requestInstructionsAt>[0],
  now = clock()
) => requestInstructionsAt(c)(now);

/**
 * What refuses an agent's card at the agent tool server beyond `requestSubmissionProblemsOf`, and the ids of his instructions in force on it
 * (`instructionsFor`: its matter, its draft's channel, chat and person), kept on its line: a field
 * every agent's card writes missing, a draft he refused, a subject he dropped or a draft he discarded asked again with no real
 * change (`earlier`: any agent's cards he dropped or discarded), and the stamp of its matter's sources (`sourceVersions`) its line keeps.
 */
export function agentRequestOf(
  ask: Parameters<typeof askFieldsProblemOf>[0] &
    Pick<z.infer<typeof Ask>, "changed" | "draft" | "subject">,
  earlier: Parameters<typeof repeatProblemOf>[1],
  on: AskedOn
) {
  const matter =
    typeof on.matter === "string" && on.matter !== ""
      ? readMatterById(readMergedInto()(on.matter))
      : undefined;
  const inForce = requestInstructionsOf({
    draft: ask.draft && { ...ask.draft, chat: on.chat },
    matter: on.matter,
  });
  const fieldsProblem = askFieldsProblemOf(ask);
  const draftsProblem = draftsProblemOf(ask, inForce);
  return {
    instructions: inForce.map((i) => i.id),
    problem:
      (typeof fieldsProblem === "string" && fieldsProblem !== ""
        ? fieldsProblem
        : undefined) ??
      (typeof draftsProblem === "string" ? draftsProblem : undefined) ??
      repeatProblemOf(ask, earlier, on, matter ?? undefined),
    sourceVersions: matter ? sourceVersionsOfMatter(matter) : undefined,
  };
}

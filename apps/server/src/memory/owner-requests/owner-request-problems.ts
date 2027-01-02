import { z } from "zod";

import { clock, DAY, MIN } from "../../core/clock";
import { permissionsHelperPath } from "../../core/platform";
import { isScreenOnPhone } from "../../core/settings";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { isLifeActIcon } from "../../wire/answer-icon";
import { adminCommandProblemOf } from "../asks/admin-command";
import type { StoredDraft } from "../asks/draft";
import {
  adminNeedOf,
  BROWSER_TURN_MINUTES,
  accessOf,
  eventOf,
  NEED_KINDS,
  payeeNamesOf,
} from "../asks/needs";
import { isBankTextNeed } from "../asks/payment-text";
import { canSignInNow } from "../asks/sign-in-ready";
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
import { draftPersonOf } from "./draft-ask";
import { eventTargetOf } from "./owner-request-add";
import type { Ask } from "./request-submission";
import {
  DROP_ICONS,
  hasOptionMarkWhere,
  isRedraftOf,
  Option,
  optionMarksOf,
} from "./request-submission";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  isDiscardOf,
  isDiscardedOf,
  isDroppedOf,
  isPlainNoOf,
  RESERVED_LIFE_OPTION_IDS,
} from "./submitted-request-state";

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
  const kind =
    field === "needs" && Array.isArray(request.needs)
      ? request.needs[Number(i)]?.kind
      : undefined;
  const page = NEED_KINDS.includes(kind) ? kind : PAGE_OF_FIELD[String(field)];
  return page ? ` Read fetch("ask/${page}").` : "";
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
  if (!draft?.sendBlocked) {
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
    .filter((o) => o.icon && isLifeActIcon(o.icon))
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
    options.some((o) => o.ends && o.icon && !DROP_ICONS.includes(o.icon)) &&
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

/** A Markdown link's target, a quote line (someone else's words) and code: none of them his card's own words. */
const NOT_OWN_WORDS = [
  /\]\([^)]*\)/g,
  /^ {0,3}>.*$/gm,
  /```[\s\S]*?```/g,
  /`[^`\n]*`/g,
];
/** What he reads of a card's text, as it asks: its own words, less links' targets, quotes and code. */
const ownWordsOf = (text: string) =>
  NOT_OWN_WORDS.reduce((t, re) => t.replace(re, ""), text);
/** What he never reads on a card: a stored ref, or a name of Life's roles and plumbing (the technology disappears, his word of 22 Nov 2026). */
const INTERNAL =
  /\b((obs|unit|matter|dec|agt|asg|apt)_[0-9a-f]{6,}|personal agent|main session|submit_request_for_owner|life's connector)\b/i;
/** The most of `context` he reads, as `ownWordsOf` counts it (most cards hold under 1,100). */
const CONTEXT_CHARS = 1200;

/** Names an id or a role's name in what he reads; undefined when there is none. */
function internalProblemOf(read: string) {
  const internal = INTERNAL.exec(read);
  return internal === null
    ? undefined
    : `"${internal[0]}" is Life's inside: he reads no ids and no names of agents or roles; link Life's things as \`[words](life:<ref>)\``;
}

/** Whether `context`, as he reads it, holds more than he needs; undefined when it fits. */
function contextLengthProblemOf(context: string) {
  const { length } = ownWordsOf(context);
  return length > CONTEXT_CHARS
    ? `\`context\` holds ${length} characters as he reads them (${CONTEXT_CHARS} at most): keep only what he needs to decide`
    : undefined;
}

/** What code can see of the self-check (`CARD_SELF_CHECK`): a card that shows an id or a role's name, or holds more than he needs to read; false when nothing does. */
function loadProblemOf(ask: z.infer<typeof Ask>) {
  const read = [
    ask.title,
    ask.question,
    ownWordsOf(ask.context),
    ask.gathered?.text ?? "",
    ...ask.options.map((o) => o.label),
    ...(ask.plan ?? []).flatMap((p) => [p.text, p.when ?? ""]),
  ].join("\n");
  return (
    internalProblemOf(read) ?? contextLengthProblemOf(ask.context) ?? false
  );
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

/** What breaks the rules of an `event` need's times and his calendar; false when nothing does. */
function eventProblemOf(ask: z.infer<typeof Ask>) {
  const event = eventOf(ask.needs);
  if (!event) {
    return false;
  }
  if (
    !(
      Date.parse(event.end) > Date.parse(event.start) &&
      Date.parse(event.start) > Date.parse(ask.deadline)
    )
  ) {
    return 'an `event` starts after the card\'s `deadline` and ends after it starts (fetch("ask/event"))';
  }
  if (!eventTargetOf(ask)) {
    return "an `event` card needs his calendar set up: it is off in his settings";
  }
  return false;
}

/** How many action marks an option carries (`OPTION_MARKS`). */
const markCountOf = (o: z.infer<typeof Option>) => optionMarksOf(o).length;

/** What breaks the rules of a `verifiesOwner` option: at most one, never on silence, no other mark, no draft; `unlocksHost` only on it. */
function verifiesOwnerProblemOf(
  ask: z.infer<typeof Ask>,
  silence: z.infer<typeof Option> | undefined
) {
  if (
    ask.options.some((o) => o.unlocksHost === true && o.verifiesOwner !== true)
  ) {
    return "an `unlocksHost` option is also `verifiesOwner`";
  }
  const marked = ask.options.filter((o) => o.verifiesOwner);
  if (marked.length === 0) {
    return false;
  }
  if (marked.length > 1) {
    return "at most one `verifiesOwner` option";
  }
  if (silence?.verifiesOwner === true) {
    return "`onSilence` never takes a `verifiesOwner` option: silence never confirms his identity";
  }
  if (marked.some((o) => markCountOf(o) > 1)) {
    return "a `verifiesOwner` option has no other mark";
  }
  if (ask.draft !== undefined) {
    return "a `verifiesOwner` card has no `draft`";
  }
  return false;
}

/** What breaks the rules of a `showsComputer` option: it answers nothing, so there is one at most, alone in its mark, never what silence or a send picks, and only while his screen is on. */
function showsComputerProblemOf(
  ask: z.infer<typeof Ask>,
  silence: z.infer<typeof Option> | undefined
) {
  if (
    ask.options.some((o) => o.computerFocus !== undefined && !o.showsComputer)
  ) {
    return "`computerFocus` goes only on a `showsComputer` option";
  }
  const marked = ask.options.filter((o) => o.showsComputer);
  if (marked.length === 0) {
    return false;
  }
  return [
    !isScreenOnPhone() &&
      "his computer's screen on his phone is off: no `showsComputer` option",
    marked.length > 1 &&
      "one `showsComputer` option at most: it only opens his computer's screen, and another answers the card",
    silence?.showsComputer &&
      "`onSilence` never takes a `showsComputer` option: it answers nothing",
    marked.some((o) => markCountOf(o) > 1) &&
      "a `showsComputer` option has no other mark",
    ask.draft !== undefined && "a `showsComputer` card has no `draft`",
  ].find((problem) => typeof problem === "string");
}

/** Why an `admin` need's command may not be asked (`adminCommandProblemOf`); false when it may, or there is none. */
const adminProblemOf = (ask: z.infer<typeof Ask>) => {
  const need = adminNeedOf(ask.needs);
  return need !== undefined && adminCommandProblemOf(need.command);
};

/** Shared rule for a 1:1 option mark (`adds`/`runsAdmin`/`signsIn`) paired with one need (`event`/`admin`/`signin`). */
function optionNeedProblemOf(
  ask: z.infer<typeof Ask>,
  silence: z.infer<typeof Option> | undefined,
  mark: "adds" | "runsAdmin" | "signsIn",
  need: "admin" | "event" | "signin",
  onSilenceNothing: string
) {
  const a = mark === "adds" ? "an" : "a";
  const marked = ask.options.filter((o) => o[mark]);
  const needs = ask.needs?.filter((n) => n.kind === need) ?? [];
  if (marked.length !== (needs.length > 0 ? 1 : 0)) {
    return `one \`${need}\` need goes with exactly one \`${mark}\` option, and neither without the other (fetch("ask/${need}"))`;
  }
  if (needs.length > 1) {
    return `at most one \`${need}\` need`;
  }
  if (silence?.[mark] === true) {
    return `\`onSilence\` never takes ${a} \`${mark}\` option: on silence nothing ${onSilenceNothing}`;
  }
  if (marked.some((o) => markCountOf(o) > 1)) {
    return `${a} \`${mark}\` option has no other mark (fetch("ask/${need}"))`;
  }
  if (ask.draft !== undefined && marked.length > 0) {
    return `${a} \`${mark}\` card has no \`draft\``;
  }
  return false;
}

/** What asks a sign-in Life can't do on this computer yet; false when nothing does. */
const signInReadyProblemOf = (ask: z.infer<typeof Ask>) =>
  ask.needs?.some((n) => n.kind === "signin") === true &&
  !canSignInNow() &&
  "Life can't sign in to websites on this computer yet: ask him to do the step himself (an `app` or `link` need), or work from what you have";

/** What breaks a `browser` card's rules (`fetch("ask/browser")`): CAPTCHA cards alone may have one option; false when clear. */
const browserProblemOf = (ask: z.infer<typeof Ask>, now: Date) => {
  const asked = ask.needs?.filter((n) => n.kind === "browser") ?? [];
  if (asked.length === 0) {
    return ask.options.length < 2 && "a card has at least 2 `options`";
  }
  if (asked.length > 1) {
    return "at most one `browser` need per card";
  }
  const [need] = asked;
  if (need === undefined) {
    return false;
  }
  return (
    (need.mode === "captcha" &&
      ask.needs?.length !== 1 &&
      "a `browser` CAPTCHA need is its card's only one") ||
    (need.mode === "page" &&
      ask.options.length < 2 &&
      "a `browser` page card has at least 2 `options`") ||
    (ask.draft !== undefined && "a `browser` card has no `draft`") ||
    (Date.parse(ask.deadline) - now.getTime() > BROWSER_TURN_MINUTES * MIN &&
      `a \`browser\` card's \`deadline\` is at most ${BROWSER_TURN_MINUTES} minutes ahead: the page waits no longer`)
  );
};

/** What breaks the rules of a `looks` or `takes` option and of `doneSeenBy`, in words the agent can fix; false when nothing does. */
function lookProblemOf(
  ask: z.infer<typeof Ask>,
  silence?: z.infer<typeof Option>
) {
  const looks = ask.options.filter((o) => o.looks);
  if (silence?.looks === true || silence?.takes !== undefined) {
    return "`onSilence` never takes a `looks` or `takes` option: on silence he did nothing and said nothing";
  }
  if (
    ask.options.some(
      (o) => (o.looks === true || o.takes !== undefined) && markCountOf(o) > 1
    )
  ) {
    return 'an option that `looks` or `takes` his words has no other mark (fetch("ask/options"))';
  }
  if (looks.length > 1) {
    return "at most one option `looks`";
  }
  if (
    ask.options.some((o) => o.takes) &&
    ask.needs?.some((n) => n.kind === "signin") === true
  ) {
    return 'a `signin` card takes no `note`: he never types a password in words (fetch("ask/signin"))';
  }
  if (
    ask.options.some((o) => o.takes) &&
    adminNeedOf(ask.needs) !== undefined
  ) {
    return 'an `admin` card takes no `note`: he never types a password in words (fetch("ask/admin"))';
  }
  if (
    looks.length > 0 &&
    ask.doneSeenBy !== "payment" &&
    ask.doneSeenBy !== "access"
  ) {
    return 'a `looks` option needs `doneSeenBy: "payment"` (fetch("ask/payment")) or `"access"` (fetch("ask/access"))';
  }
  const accessProblem = accessProblemOf(ask, looks.length);
  if (accessProblem !== false) {
    return accessProblem;
  }
  return paymentProblemOf(ask);
}

/** What breaks a payment card's rules (`doneSeenBy: "payment"`, `fetch("ask/payment")`); false when nothing does. */
function paymentProblemOf(ask: z.infer<typeof Ask>) {
  const isPayment =
    ask.doneSeenBy === "payment" ||
    ask.needs?.some(
      (n) => n.kind === "amount" || n.kind === "account" || n.kind === "qr"
    ) === true;
  if (
    ask.doneSeenBy === "payment" &&
    ask.needs?.filter((n) => n.kind === "amount").length !== 1
  ) {
    return '`doneSeenBy: "payment"` needs one `amount` need (fetch("ask/payment"))';
  }
  if (
    ask.needs?.some(
      (n) =>
        n.kind === "account" &&
        n.holderLocalScript !== undefined &&
        n.holderLocalScript !== "" &&
        (n.holder === undefined || n.holder === "")
    ) === true
  ) {
    return 'an `account`\'s `holderLocalScript` goes with its `holder`, the name his card shows (fetch("ask/account"))';
  }
  if (
    ask.needs?.some(
      (n) => n.kind === "qr" && (n.ref === undefined || n.ref === "")
    ) === true
  ) {
    return 'every `qr` need must cite its source message or file in `ref` (fetch("ask/qr"))';
  }
  if (
    isPayment &&
    ask.needs?.some((n) => n.kind === "text" && isBankTextNeed(n)) === true
  ) {
    return 'bank or account details go in an `account` need, never `text` (fetch("ask/account"))';
  }
  if (ask.doneSeenBy === "payment" && payeeNamesOf(ask.needs).length === 0) {
    return '`doneSeenBy: "payment"` needs the payee\'s name as the bank shows it: the `account`\'s `holder` or the `link`\'s `vendor` (fetch("ask/payment"))';
  }
  return false;
}

/** What breaks an access card's rules (`doneSeenBy: "access"`, `fetch("ask/access")`); false when nothing does. */
function accessProblemOf(ask: z.infer<typeof Ask>, looks: number) {
  if ((ask.doneSeenBy === "access") !== (accessOf(ask.needs) !== undefined)) {
    return '`doneSeenBy: "access"` goes with one `access` need, and an `access` need with it (fetch("ask/access"))';
  }
  return (
    ask.doneSeenBy === "access" &&
    (((ask.needs?.filter((n) => n.kind === "access").length !== 1 ||
      looks !== 1) &&
      '`doneSeenBy: "access"` needs one `access` need and one `looks` option, "I\'m at my Mac" (fetch("ask/access"))') ||
      (!permissionsHelperPath() &&
        "Life can't check or ask anything on this Mac (no permissions helper: Life.app is not running Life)"))
  );
}

/** A Markdown numbered-list line, outside quotes and code: a plan's step written as text. */
const NUMBERED_LINE = /^ {0,3}\d{1,2}[.)]\s/;
const CODE_BLOCK = /```[\s\S]*?```/g;

/** Whether `context` writes steps as a numbered list (two lines or more, quotes and code aside): a plan as text, which drew a wall of text on his phone (22 Nov 2026). */
const isNumberedListOf = (context: string) =>
  context
    .replace(CODE_BLOCK, "")
    .split("\n")
    .filter((l) => NUMBERED_LINE.test(l)).length >= 2;

const numberedListProblemOf = (context: string) =>
  isNumberedListOf(context)
    ? 'a numbered list in `context` is a plan as text: give its steps as `plan` and keep `context` to what you found, as bullets (fetch("ask/plan")); a list that is not steps goes as bullets'
    : undefined;

/** Context problems read from raw fields, so a card refused for its shape names them in the same refusal too. */
export function rawContextProblemsOf(
  request: Record<string, unknown>
): string[] {
  const textOf = (v: unknown) => (typeof v === "string" ? v : "");
  const context = textOf(request.context);
  return [
    numberedListProblemOf(context),
    internalProblemOf(
      [
        textOf(request.title),
        textOf(request.question),
        ownWordsOf(context),
      ].join("\n")
    ),
    contextLengthProblemOf(context),
  ].filter((p): p is string => typeof p === "string");
}

/** What breaks the rules of a card's plan (`fetch("ask/plan")`): steps go in `plan`, never as a numbered list in `context` (his word of 22 Nov 2026), and `gathered` goes with `plan`; false when nothing does. */
const planProblemOf = (ask: z.infer<typeof Ask>) =>
  numberedListProblemOf(ask.context) ??
  (ask.gathered &&
    !ask.plan &&
    '`gathered` goes with `plan`, its steps (fetch("ask/plan"))');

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
    (!ask.options?.some((o) => o.id === ask.recommended) &&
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
      return !ask.changed?.some((c) => !isRedraftOf([c]));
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
  const m = c.matter ? readMatterById(readMergedInto()(c.matter)) : undefined;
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
      ...(c.draft?.to?.startsWith("person:") ? [c.draft.to] : []),
      ...(c.people ?? []),
    ],
    projects: [
      ...(of.projects ?? []),
      ...(c.projects ?? []),
      ...(c.project ? [c.project] : []),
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
  const matter = on.matter
    ? readMatterById(readMergedInto()(on.matter))
    : undefined;
  const inForce = requestInstructionsOf({
    draft: ask.draft && { ...ask.draft, chat: on.chat },
    matter: on.matter,
  });
  return {
    instructions: inForce.map((i) => i.id),
    problem:
      askFieldsProblemOf(ask) ||
      draftsProblemOf(ask, inForce) ||
      repeatProblemOf(ask, earlier, on, matter ?? undefined),
    sourceVersions: matter ? sourceVersionsOfMatter(matter) : undefined,
  };
}

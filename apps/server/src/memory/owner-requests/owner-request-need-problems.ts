import type { z } from "zod";

import { MIN } from "../../core/clock";
import { permissionsHelperPath } from "../../core/platform";
import { isScreenOnPhone } from "../../core/settings";
import { adminCommandProblemOf } from "../asks/admin-command";
import {
  accessOf,
  adminNeedOf,
  BROWSER_TURN_MINUTES,
  eventOf,
  payeeNamesOf,
} from "../asks/needs";
import { isBankTextNeed } from "../asks/payment-text";
import { canSignInNow } from "../asks/sign-in-ready";
import { eventTargetOf } from "./owner-request-add";
import type { Ask, Option } from "./request-submission";
import { optionMarksOf } from "./request-submission";

/** How many action marks an option carries (`OPTION_MARKS`). */
export const markCountOf = (o: z.infer<typeof Option>) =>
  optionMarksOf(o).length;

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
export function loadProblemOf(ask: z.infer<typeof Ask>) {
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

/** What breaks the rules of an `event` need's times and his calendar; false when nothing does. */
export function eventProblemOf(ask: z.infer<typeof Ask>) {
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

/** What breaks the rules of a `verifiesOwner` option: at most one, never on silence, no other mark, no draft; `unlocksHost` only on it. */
export function verifiesOwnerProblemOf(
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
export function showsComputerProblemOf(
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
export const adminProblemOf = (ask: z.infer<typeof Ask>) => {
  const need = adminNeedOf(ask.needs);
  return need !== undefined && adminCommandProblemOf(need.command);
};

/** Shared rule for a 1:1 option mark (`adds`/`runsAdmin`/`signsIn`/`pays`) paired with one need (`event`/`admin`/`signin`/`purchase`). */
export function purchaseProblemOf(ask: z.infer<typeof Ask>) {
  const reports = ask.options.filter((o) => o.purchaseReport);
  const pays = ask.options.find((o) => o.pays);
  if (!pays && !reports.length) return false;
  if (
    ask.multiSelect ||
    ask.onSilence !== null ||
    ask.needs?.some(
      (n) =>
        n.kind !== "purchase" && !(n.kind === "browser" && n.mode === "page")
    ) === true ||
    ask.draft ||
    ask.options.some((o) =>
      optionMarksOf(o).some(
        (mark) => !["pays", "purchaseReport", "showsComputer"].includes(mark)
      )
    )
  )
    return "A purchase takes one pick, no other action and onSilence: null.";
  if (pays)
    return (
      (pays.label !== "Pay" ||
        ask.needs?.length !== 1 ||
        ask.needs[0]?.kind !== "purchase" ||
        reports.length ||
        ask.options.some((o) => o.showsComputer)) &&
      "Use Pay alone for the purchase."
    );
  return (
    (reports.length !== 2 ||
      new Set(reports.map((o) => o.purchaseReport?.attempt)).size !== 1 ||
      new Set(reports.map((o) => o.purchaseReport?.outcome)).size !== 2 ||
      reports.some(
        (o) =>
          markCountOf(o) !== 1 ||
          o.label !==
            (o.purchaseReport?.outcome === "paid" ? "I paid" : "Didn't pay")
      )) &&
    "Ask I paid and Didn't pay for the same attempt."
  );
}
export function optionNeedProblemOf(
  ask: z.infer<typeof Ask>,
  silence: z.infer<typeof Option> | undefined,
  mark: "pays" | "adds" | "runsAdmin" | "signsIn",
  need: "purchase" | "admin" | "event" | "signin",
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
export const signInReadyProblemOf = (ask: z.infer<typeof Ask>) =>
  ask.needs?.some((n) => n.kind === "signin") === true &&
  !canSignInNow() &&
  "Life can't sign in to websites on this computer yet: ask him to do the step himself (an `app` or `link` need), or work from what you have";

/** What breaks a `browser` card's rules (`fetch("ask/browser")`): CAPTCHA cards alone may have one option; false when clear. */
export const browserProblemOf = (ask: z.infer<typeof Ask>, now: Date) => {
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
export function lookProblemOf(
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
      ((permissionsHelperPath() ?? "") === "" &&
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
export const planProblemOf = (ask: z.infer<typeof Ask>) =>
  numberedListProblemOf(ask.context) ??
  (ask.gathered &&
    !ask.plan &&
    '`gathered` goes with `plan`, its steps (fetch("ask/plan"))');

import type { RequestNeed } from "../asks/needs";
import { adminNeedOf, signInNeedOf } from "../asks/needs";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "./submitted-request-events";

// His decline of a sign-in, read from his cards, never stored apart (the Vault plan, 17 Dec 2026): a card with a
// `signin` need he answered with anything but its `signsIn` option (his Drop included) refuses every sign-in Life would
// do to that site for that task, whoever asks (another worker, a resumed or replacement turn), with any account, a code or
// a reset, until his Undo of that answer reopens it. A dismissed card, an unanswered one or a lapsed one refuses nothing
// and approves nothing.

/**
 * Two-label public suffixes a site sits under ("example.co.uk"): the site takes one more label. Any other suffix gives
 * two labels, so an unlisted public suffix only widens a decline within its task, never narrows it.
 */
const PUBLIC_SECOND_LEVELS: ReadonlySet<string> = new Set([
  "ac.jp",
  "ac.th",
  "ac.uk",
  "co.id",
  "co.il",
  "co.in",
  "co.jp",
  "co.kr",
  "co.nz",
  "co.th",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.hk",
  "com.mx",
  "com.my",
  "com.ph",
  "com.sg",
  "com.tr",
  "com.tw",
  "com.vn",
  "edu.au",
  "go.jp",
  "go.th",
  "gouv.fr",
  "gov.au",
  "gov.uk",
  "in.th",
  "ne.jp",
  "net.au",
  "or.jp",
  "or.kr",
  "or.th",
  "org.au",
  "org.nz",
  "org.uk",
]);
const IP_V4 = /^[\d.]+$/u;
const TRAILING_DOTS = /\.+$/u;
/** How many labels name a site: two, or three under a listed public second level. */
const SITE_LABELS = 2;
const SITE_LABELS_UNDER_SUFFIX = 3;

type Card = Pick<
  SubmittedRequestForOwner,
  "answer" | "assignment" | "id" | "matter" | "needs" | "options"
>;

/** One of his declines: the card he answered, the site, and the task it binds (its matter, else its assignment). */
interface SignInRefusal {
  assignment?: string;
  at: string;
  card: string;
  matter?: string;
  site: string;
}

/** The task a card or a sign-in is for: its matter, else the assignment that asked it. */
interface SignInTask {
  assignment?: string | undefined;
  matter?: string | undefined;
}

/**
 * The site a sign-in belongs to, for refusals: the host's last two labels, or three under a listed public second level
 * ("example.co.uk"); an IP address or a one-label host whole; trailing dots and empty labels dropped. It errs wide, so a
 * decline also covers a sibling subdomain's sign-in, reset or code page; filling stays bound to the exact origin.
 */
const signInSiteOf = (url: string): string => {
  const host = new URL(url).hostname.toLowerCase().replace(TRAILING_DOTS, "");
  if (IP_V4.test(host) || host.startsWith("[")) {
    return host;
  }
  const labels = host.split(".").filter((l: string): boolean => l !== "");
  const isUnderSuffix =
    labels.length > SITE_LABELS &&
    PUBLIC_SECOND_LEVELS.has(labels.slice(-SITE_LABELS).join("."));
  return labels
    .slice(-(isUnderSuffix ? SITE_LABELS_UNDER_SUFFIX : SITE_LABELS))
    .join(".");
};

/** Whether `answer` picked any of the card's `signsIn` options. */
const isSignedInBy = (answer: Answered, options: Card["options"]): boolean =>
  options.some((o) => o.signsIn === true && answer.options.includes(o.id));

/** His decline on card `d`, if it is one: a `signin` need, answered and not undone, with no `signsIn` option picked. */
const refusalOfCard = (
  d: Card,
  need: Extract<RequestNeed, { kind: "signin" }> | undefined
): SignInRefusal[] =>
  need && d.answer && !isSignedInBy(d.answer, d.options)
    ? [
        {
          ...(typeof d.assignment === "string" && d.assignment !== ""
            ? { assignment: d.assignment }
            : {}),
          at: d.answer.at,
          card: d.id,
          ...(typeof d.matter === "string" && d.matter !== ""
            ? { matter: d.matter }
            : {}),
          site: signInSiteOf(need.url),
        },
      ]
    : [];

/** His declines among `cards` (`refusalOfCard`). */
const signInRefusalsOf = (cards: readonly Card[]): SignInRefusal[] =>
  cards.flatMap((d) => refusalOfCard(d, signInNeedOf(d.needs)));

/** Whether decline `r` binds `task`: on a matter, the same matter; off one, both off and the same assignment. */
const isSameTask = (
  r: { assignment?: string | undefined; matter?: string | undefined },
  task: SignInTask
): boolean =>
  task.matter === undefined
    ? r.matter === undefined &&
      task.assignment !== undefined &&
      r.assignment === task.assignment
    : r.matter === task.matter;

/** His decline that refuses a sign-in to `url` for `task`, if any: same site, and the same matter, or, off a matter, the same assignment. */
const signInRefusalFor = (
  refusals: readonly SignInRefusal[],
  task: SignInTask,
  url: string
): SignInRefusal | undefined => {
  const site = signInSiteOf(url);
  return refusals.find(
    (r: SignInRefusal): boolean => r.site === site && isSameTask(r, task)
  );
};

/** What an asker reads when his decline refuses a sign-in: no route to that sign-in through Life, and how he reopens it. */
const signInRefusalWordsOf = (r: SignInRefusal): string =>
  `he declined signing in to ${r.site} for this task (${r.card}): Life refuses every sign-in to that site for it, with any account, a code or a reset. Finish from evidence you already have, or end; only his Undo of that answer reopens it`;

/** His decline that refuses `command` for `task`: the same command on a card of the same task he answered with anything but its "Run once", until his Undo. */
const adminRefusalFor = (
  cards: readonly Card[],
  task: SignInTask,
  command: readonly string[]
): Card | undefined =>
  cards.find((d) => {
    const need = adminNeedOf(d.needs);
    return (
      need !== undefined &&
      d.answer !== undefined &&
      !d.options.some(
        (o) => o.runsAdmin === true && d.answer?.options.includes(o.id) === true
      ) &&
      need.command.length === command.length &&
      need.command.every((a, i) => a === command[i]) &&
      isSameTask(d, task)
    );
  });

/** What an asker reads when his no refuses a command. */
const adminRefusalWordsOf = (card: string): string =>
  `he said no to this command for this task (${card}): Life refuses it until his Undo of that answer. Finish without it, or end`;

export type { SignInRefusal, SignInTask };
export {
  adminRefusalFor,
  adminRefusalWordsOf,
  isSignedInBy,
  signInRefusalFor,
  signInRefusalsOf,
  signInRefusalWordsOf,
  signInSiteOf,
};

import { clock, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { captchaNeedOf } from "../../memory/asks/needs";
import { recordDoneSeenIfOpen } from "../../memory/needs-owner/answer-owner-request";
import { withdrawRequestsByLife } from "../../memory/needs-owner/submit-owner-request";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { isPendingOrHeld } from "../../memory/owner-requests/submitted-request-state";
import {
  readAgentQuestionsAskedSince,
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import {
  captchaHoldOf,
  isBrowserOpen,
  lookAtHeldCaptcha,
  releaseCaptcha,
  runBrowserUse,
} from "../platform/browser-sessions";
import type { CaptchaPicture, CaptchaPress } from "../platform/captcha";

// A public page's CAPTCHA, solved by him on a worker's card (`captcha` need; his "Allow, on the card" of 31 Dec 2026).
// The worker's browser is held for him (`life browser captcha`) until the page shows no CAPTCHA, he answers the card
// another way, the browser closes or 30 minutes pass. Solved, Life records the card done, never an answer of his; held no
// more with the card still open, Life withdraws it with why. Either way its worker is woken and has its browser back.

const LOOK_MS = 5 * SECOND;
const BROWSER_CLOSED = "the browser that showed the CAPTCHA closed";
const TIME_IS_UP = "the CAPTCHA was not solved in time";

const openCardsOf = (browser: string): SubmittedRequestForOwner[] =>
  readOpenSubmittedRequestsWithClosure().all.filter(
    (d) => isPendingOrHeld(d) && captchaNeedOf(d.needs)?.browser === browser
  );

/** Brings browser `id`'s hold and its cards in line; false once there is nothing left to watch. */
const settle = async (id: string): Promise<boolean> => {
  const open = openCardsOf(id);
  const hold = captchaHoldOf(id);
  const now = clock().getTime();
  // Past its own deadline a card gives the browser back, though the hold may last longer.
  const late = open.filter(
    (d) => hold === undefined || Date.parse(d.deadline) <= now
  );
  if (late.length > 0) {
    await withdrawRequestsByLife(
      late.map((d) => d.id),
      isBrowserOpen(id) ? TIME_IS_UP : BROWSER_CLOSED
    );
  }
  if (hold === undefined) {
    return false;
  }
  // An earlier CAPTCHA of this browser has its own card, closed before this hold began.
  if (
    open.length === late.length &&
    readAgentQuestionsAskedSince(new Date(hold.since)).some(
      (d) =>
        captchaNeedOf(d.needs)?.browser === id && Date.parse(d.at) >= hold.since
    )
  ) {
    await releaseCaptcha(id);
    return false;
  }
  return true;
};

const watched = new Set<string>();
const watchHold = (id: string): void => {
  if (watched.has(id)) {
    return;
  }
  watched.add(id);
  const timer = setInterval((): void => {
    settle(id)
      .then((isOn) => {
        if (!isOn) {
          clearInterval(timer);
          watched.delete(id);
        }
      })
      .catch((error: unknown): void => {
        log("run.error", { ...errorOf(error), step: "page-captcha.settle" });
      });
  }, LOOK_MS);
  timer.unref();
};

/** `life browser`'s use of an open browser; one held for a CAPTCHA is his until its card closes. */
export const runPublicBrowserUse: typeof runBrowserUse = async (
  use,
  ...rest
) => {
  if (use.kind !== "start" && captchaHoldOf(use.id) !== undefined) {
    // His answer woke the worker: its browser is free at once, not at the next look.
    await settle(use.id);
  }
  const answer = await runBrowserUse(use, ...rest);
  if (use.kind === "captcha") {
    watchHold(use.id);
  }
  return answer;
};

/** Withdraws the open CAPTCHA cards a stopped Life left: their browsers went with it. */
export const closeLeftCaptchaCards = async (): Promise<void> => {
  const left = readOpenSubmittedRequestsWithClosure().all.filter((d) => {
    const need = captchaNeedOf(d.needs);
    return (
      need !== undefined && isPendingOrHeld(d) && !isBrowserOpen(need.browser)
    );
  });
  if (left.length > 0) {
    await withdrawRequestsByLife(
      left.map((d) => d.id),
      BROWSER_CLOSED
    );
  }
};

const isSolved = (card: SubmittedRequestForOwner | undefined): boolean =>
  card?.answer === undefined && card?.doneSeen?.state === "seen";

interface PageCaptchaLook {
  captcha?: CaptchaPicture;
  outcome: "captchaNeeded" | "solved";
  why: string;
}

/**
 * His look at the CAPTCHA card `ref` asks about, after his press on its last picture if he made one; undefined when the
 * card asks none (a sign-in's own). The browser is the stored card's, never the caller's.
 */
export const solvePageCaptcha = async ({
  cardVersion,
  press,
  ref,
}: {
  cardVersion: string;
  press?: CaptchaPress | undefined;
  ref: string;
}): Promise<PageCaptchaLook | undefined> => {
  const stored = readSubmittedRequestById(ref);
  const need = captchaNeedOf(stored?.needs);
  if (stored === undefined || need === undefined) {
    return undefined;
  }
  // Again after a dropped connection: the card closed as it was solved.
  if (isSolved(stored)) {
    return { outcome: "solved", why: "" };
  }
  const card = await readOpenRequestForOwner(ref);
  if (card.cardVersion !== cardVersion) {
    throw notDone("the card changed since you opened it: open it again.");
  }
  const hold = captchaHoldOf(need.browser);
  if (hold !== undefined && hold.site !== need.site) {
    throw notDone("this card names another site than the page it is for.");
  }
  const seen = await lookAtHeldCaptcha(need.browser, press);
  if (seen === "gone") {
    // His other device solved it while this one looked.
    if (isSolved(readSubmittedRequestById(ref))) {
      return { outcome: "solved", why: "" };
    }
    await settle(need.browser);
    throw notDone("the CAPTCHA timed out.");
  }
  if (seen === "busy") {
    return { outcome: "captchaNeeded", why: "" };
  }
  if (seen === "solved") {
    await recordDoneSeenIfOpen(ref, { state: "seen" }, clock());
    await releaseCaptcha(need.browser);
    return { outcome: "solved", why: "" };
  }
  return { captcha: seen, outcome: "captchaNeeded", why: "" };
};

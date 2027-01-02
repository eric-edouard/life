import { clock, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { captchaNeedOf } from "../../memory/asks/needs";
import {
  NO_LONGER_OPEN,
  recordDoneSeenIfOpen,
} from "../../memory/needs-owner/answer-owner-request";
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
  isBrowserOpen,
  lookAtOwnerBrowser,
  ownerHoldOf,
  releaseOwnerBrowser,
  runBrowserUse,
} from "../platform/browser-sessions";
import type { BrowserTurnAction, BrowserView } from "../platform/browser-view";
import type { SiteSignInApproval, SiteSignInOtp } from "./site-sign-in";

// One shared lifecycle for every moment the owner acts directly in a browser of Life's on a card: sign-in CAPTCHAs
// (`sign-in-by-his-word.ts`) and public page CAPTCHAs (`life browser captcha`). One per-card lock, one card-version
// guard, one open-card watcher, one startup sweep, and one `handleBrowserTurn` dispatcher (`POST /browser-turn`).
// Adding a new browser-turn kind registers a descriptor here rather than creating a second watcher, lock, or route.

const CARD_WATCH_MS = 5 * SECOND;
const BROWSER_CLOSED = "the browser that showed the CAPTCHA closed";
const TIME_IS_UP = "the CAPTCHA was not solved in time";

/** What a browser turn comes to on `POST /browser-turn`. */
export type BrowserTurnOutcome =
  | "approvalNeeded"
  | "codeNeeded"
  | "failed"
  | "signedIn"
  | "solved"
  | "unknown"
  | "waiting";

export interface BrowserTurnResult {
  approval?: SiteSignInApproval;
  onePasswordOtp?: SiteSignInOtp;
  outcome: BrowserTurnOutcome;
  view?: BrowserView;
  why: string;
}

/** One active browser turn registered by a host workflow (e.g. a sign-in waiting on its CAPTCHA). */
export interface RegisteredBrowserTurn {
  /** Exact card version the turn was opened under. */
  readonly cardVersion: string;
  /** Optional readiness check run before and after every step (e.g. 1Password connection generation). */
  checkReady?: () => string | undefined;
  /** Runs once when the card closes, changes, or is answered another way while the turn is open. */
  onCardClosed: () => Promise<void>;
  /** Handles a look or action under the shared per-card lock. */
  run: (action: BrowserTurnAction | undefined) => Promise<BrowserTurnResult>;
  /** Optional settled outcome returned immediately if a dropped reply retries after the turn moved on. */
  settledOutcome?: () => BrowserTurnOutcome | undefined;
}

/** Shared per-card lock across sign-in steps (`POST /sign-in`, `/sign-in/code`) and browser turns (`POST /browser-turn`). */
const cardLocks = new Set<string>();

/** Runs `task` under card `ref`'s shared lock, throwing `busyMessage` if another step is already running on `ref`. */
export const withCardTurnLock = async <T>(
  ref: string,
  busyMessage: string,
  task: () => Promise<T>
): Promise<T> => {
  if (cardLocks.has(ref)) {
    throw notDone(busyMessage);
  }
  cardLocks.add(ref);
  try {
    return await task();
  } finally {
    cardLocks.delete(ref);
  }
};

/** Whether card `ref` is still open at `cardVersion`. */
const isCardStillOpenAt = async (
  ref: string,
  cardVersion: string
): Promise<boolean> => {
  try {
    return (await readOpenRequestForOwner(ref)).cardVersion === cardVersion;
  } catch (error: unknown) {
    if (error instanceof Error && error.message === NO_LONGER_OPEN) {
      return false;
    }
    throw error;
  }
};

/**
 * Watches an open card every 5 s while `isStillActive()` holds, calling `onClosed()` once the card is no longer open
 * at `cardVersion` (and no step is currently running under `cardLocks`). Used by both registered browser turns and
 * `codeNeeded` sign-in sessions so only one card-watch loop exists.
 */
export const watchCardWhile = (
  ref: string,
  cardVersion: string,
  isStillActive: () => boolean,
  onClosed: () => Promise<void>,
  step = "browser-turn.card"
): (() => void) => {
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  const look = async (): Promise<void> => {
    if (stopped || !isStillActive()) {
      stop();
      return;
    }
    if (!cardLocks.has(ref) && !(await isCardStillOpenAt(ref, cardVersion))) {
      stop();
      await onClosed();
    }
  };
  const timer = setInterval((): void => {
    look().catch((error: unknown): void => {
      log("run.error", { ...errorOf(error), step });
    });
  }, CARD_WATCH_MS);
  timer.unref();
  return stop;
};

interface ActiveTurnEntry {
  stopWatch: () => void;
  turn: RegisteredBrowserTurn;
}

/** Active registered browser turns keyed by card `ref`. */
const turns = new Map<string, ActiveTurnEntry>();
/** Settled outcomes kept briefly for dropped-reply retries until `unregisterBrowserTurn` or a new turn clears `ref`. */
const settledTurns = new Map<
  string,
  { cardVersion: string; result: BrowserTurnResult }
>();

/** Registers `turn` for card `ref` and starts watching its card lifecycle. Replaces any prior turn on `ref`. */
export const registerBrowserTurn = (
  ref: string,
  turn: RegisteredBrowserTurn
): void => {
  unregisterBrowserTurn(ref);
  const stopWatch = watchCardWhile(
    ref,
    turn.cardVersion,
    () => turns.get(ref)?.turn === turn,
    async () => {
      if (turns.get(ref)?.turn === turn) {
        turns.delete(ref);
        await turn.onCardClosed();
      }
    }
  );
  turns.set(ref, { stopWatch, turn });
};

/** Unregisters card `ref`'s browser turn (if `only` is given, only when it is still that exact turn). */
export const unregisterBrowserTurn = (
  ref: string,
  only?: RegisteredBrowserTurn
): void => {
  if (only === undefined) {
    settledTurns.delete(ref);
  }
  const existing = turns.get(ref);
  if (
    existing === undefined ||
    (only !== undefined && existing.turn !== only)
  ) {
    return;
  }
  existing.stopWatch();
  turns.delete(ref);
};

// Public browser sessions (`life browser captcha <id>`) are bound to their card via `captchaNeedOf`.
const openCaptchaCardsOf = (browser: string): SubmittedRequestForOwner[] =>
  readOpenSubmittedRequestsWithClosure().all.filter(
    (d) => isPendingOrHeld(d) && captchaNeedOf(d.needs)?.browser === browser
  );

/** Brings browser `id`'s hold and its cards in line; false once there is nothing left to watch. */
const settlePublicHold = async (id: string): Promise<boolean> => {
  const open = openCaptchaCardsOf(id);
  const hold = ownerHoldOf(id);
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
    await releaseOwnerBrowser(id);
    return false;
  }
  return true;
};

const watchedBrowsers = new Set<string>();
const watchPublicHold = (id: string): void => {
  if (watchedBrowsers.has(id)) {
    return;
  }
  watchedBrowsers.add(id);
  const timer = setInterval((): void => {
    settlePublicHold(id)
      .then((isOn) => {
        if (!isOn) {
          clearInterval(timer);
          watchedBrowsers.delete(id);
        }
      })
      .catch((error: unknown): void => {
        log("run.error", { ...errorOf(error), step: "browser-turn.settle" });
      });
  }, CARD_WATCH_MS);
  timer.unref();
};

/** `life browser`'s use of an open browser; one held for the owner is his until its card closes. */
export const runPublicBrowserUse: typeof runBrowserUse = async (
  use,
  ...rest
) => {
  if (use.kind !== "start" && ownerHoldOf(use.id) !== undefined) {
    // His answer woke the worker: its browser is free at once, not at the next look.
    await settlePublicHold(use.id);
  }
  const answer = await runBrowserUse(use, ...rest);
  if (use.kind === "captcha") {
    watchPublicHold(use.id);
  }
  return answer;
};

/** Withdraws open CAPTCHA cards left behind by a stopped Life whose browsers died with it. */
export const closeLeftBrowserTurns = async (): Promise<void> => {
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

const isSolvedCard = (card: SubmittedRequestForOwner | undefined): boolean =>
  card?.answer === undefined && card?.doneSeen?.state === "seen";

/** Handles a look or action on a public page CAPTCHA card under the shared per-card lock. */
const handlePublicCaptchaTurn = async ({
  action,
  cardVersion,
  ref,
}: {
  action?: BrowserTurnAction | undefined;
  cardVersion: string;
  ref: string;
}): Promise<BrowserTurnResult | undefined> => {
  const stored = readSubmittedRequestById(ref);
  const need = captchaNeedOf(stored?.needs);
  if (stored === undefined || need === undefined) {
    return undefined;
  }
  // Retry after a dropped connection: the card already closed as solved.
  if (isSolvedCard(stored)) {
    return { outcome: "solved", why: "" };
  }
  if (cardLocks.has(ref)) {
    return { outcome: "waiting", why: "" };
  }
  return await withCardTurnLock(ref, "busy", async () => {
    const card = await readOpenRequestForOwner(ref);
    if (card.cardVersion !== cardVersion) {
      throw notDone("the card changed since you opened it: open it again.");
    }
    const hold = ownerHoldOf(need.browser);
    if (hold !== undefined && hold.site !== need.site) {
      throw notDone("this card names another site than the page it is for.");
    }
    const seen = await lookAtOwnerBrowser(need.browser, action);
    if (seen === "gone") {
      // Another device solved it while this one looked.
      if (isSolvedCard(readSubmittedRequestById(ref))) {
        return { outcome: "solved", why: "" };
      }
      await settlePublicHold(need.browser);
      throw notDone("the CAPTCHA timed out.");
    }
    if (seen === "busy") {
      return { outcome: "waiting", why: "" };
    }
    if (seen === "solved") {
      await recordDoneSeenIfOpen(ref, { state: "seen" }, clock());
      await releaseOwnerBrowser(need.browser);
      return { outcome: "solved", why: "" };
    }
    return { outcome: "waiting", view: seen, why: "" };
  });
};

/** Handles a look or action on a registered turn (e.g. a sign-in CAPTCHA) under the shared per-card lock. */
const handleRegisteredTurn = async ({
  action,
  cardVersion,
  ref,
}: {
  action?: BrowserTurnAction | undefined;
  cardVersion: string;
  ref: string;
}): Promise<BrowserTurnResult> => {
  const entry = turns.get(ref);
  if (entry === undefined) {
    const settled = settledTurns.get(ref);
    if (settled?.cardVersion === cardVersion) {
      return settled.result;
    }
    throw notDone("this CAPTCHA is closed: start the sign-in again.");
  }
  const { turn } = entry;
  if (turn.cardVersion === cardVersion) {
    if (cardLocks.has(ref)) {
      return { outcome: "waiting", why: "" };
    }
    const settled = turn.settledOutcome?.();
    if (settled !== undefined && settled !== "waiting") {
      return { outcome: settled, why: "" };
    }
  }
  return await withCardTurnLock(
    ref,
    "a sign-in for this card is already running.",
    async () => {
      if (turns.get(ref)?.turn !== turn) {
        const settled = settledTurns.get(ref);
        if (settled?.cardVersion === cardVersion) {
          return settled.result;
        }
        throw notDone("this CAPTCHA is closed: start the sign-in again.");
      }
      const notReady = turn.checkReady?.();
      if (notReady !== undefined) {
        unregisterBrowserTurn(ref, turn);
        await turn.onCardClosed();
        throw notDone(notReady);
      }
      const card = await readOpenRequestForOwner(ref).catch(
        async (error: unknown): Promise<never> => {
          unregisterBrowserTurn(ref, turn);
          await turn.onCardClosed();
          throw error;
        }
      );
      if (card.cardVersion !== turn.cardVersion) {
        unregisterBrowserTurn(ref, turn);
        await turn.onCardClosed();
        throw notDone(
          "the card changed since his form showed it: open it again."
        );
      }
      if (cardVersion !== turn.cardVersion) {
        throw notDone(
          "the card changed since his form showed it: open it again."
        );
      }
      const result = await turn.run(action);
      const notReadyAfter = turn.checkReady?.();
      if (notReadyAfter !== undefined) {
        unregisterBrowserTurn(ref, turn);
        await turn.onCardClosed();
        throw notDone(notReadyAfter);
      }
      if (result.outcome !== "waiting") {
        unregisterBrowserTurn(ref, turn);
        if (
          result.outcome === "signedIn" ||
          result.outcome === "codeNeeded" ||
          result.outcome === "approvalNeeded"
        ) {
          settledTurns.set(ref, {
            cardVersion: turn.cardVersion,
            result: { ...result, why: "" },
          });
        }
      }
      return result;
    }
  );
};

/**
 * Unified dispatcher for `POST /browser-turn`: handles every active owner browser turn (public page CAPTCHA or
 * registered sign-in CAPTCHA) through one card-version check, one per-card lock, and one response shape.
 */
export const handleBrowserTurn = async (input: {
  action?: BrowserTurnAction | undefined;
  cardVersion: string;
  ref: string;
}): Promise<BrowserTurnResult> =>
  (await handlePublicCaptchaTurn(input)) ?? (await handleRegisteredTurn(input));

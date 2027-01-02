import { clock, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { digitsOf } from "../../core/phone-digits";
import { notDone } from "../../core/refused";
import { browserNeedOf } from "../../memory/asks/needs";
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
import { recordOwnerChange } from "../health/owner-changes";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import type { OwnerBrowserHandoff } from "../platform/browser-sessions";
import {
  closeOwnerBrowser,
  exportOwnerBrowserHandoff,
  fillOwnerBrowserCard,
  isBrowserOpen,
  lookAtOwnerBrowser,
  openOwnerBrowserStream,
  ownerHoldOf,
  releaseOwnerBrowser,
  runBrowserUse,
} from "../platform/browser-sessions";
import { createEndedBrowserTurnStream } from "../platform/browser-turn-stream";
import type {
  BrowserTurnAction,
  BrowserTurnApplied,
  BrowserView,
  BrowserViewport,
} from "../platform/browser-view";
import { isCaptchaAction } from "../platform/browser-view";
import type { CardPart } from "../platform/card-field";
import type { SiteSignInApproval, SiteSignInOtp } from "./site-sign-in";

// One shared lifecycle for every moment the owner acts directly in a browser of Life's on a card: sign-in CAPTCHAs
// (`sign-in-by-his-word.ts`), public page CAPTCHAs (`life browser captcha`), and one-way full-page hand-overs
// (`life browser hand`: checkout, 3-D Secure bank checks, works while the computer is locked). One per-card lock and
// mutating queue, one card-version guard, one open-card watcher, one startup sweep, and one `handleBrowserTurn` /
// `fillBrowserTurnCard` dispatcher (`POST /browser-turn` and `POST /browser-turn/card`).

const CARD_WATCH_MS = 5 * SECOND;
const BROWSER_CLOSED = "the browser that showed the CAPTCHA closed";
const TIME_IS_UP = "the CAPTCHA was not solved in time";
const PAGE_CLOSED_WHY =
  "Checkout closed. If you pressed Pay, check your bank before trying again.";
const PAGE_TIMED_OUT_WHY =
  "Checkout timed out. If you pressed Pay, check your bank before trying again.";

/** What a browser turn comes to on `POST /browser-turn`. */
export type BrowserTurnOutcome =
  | "approvalNeeded"
  | "closed"
  | "codeNeeded"
  | "failed"
  | "signedIn"
  | "solved"
  | "timedOut"
  | "unknown"
  | "waiting";

export interface BrowserTurnResult {
  applied?: BrowserTurnApplied;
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

/** Shared per-card lock across sign-in steps (`POST /sign-in`, `/sign-in/code`) and browser turns. */
const cardLocks = new Set<string>();
/** FIFO tail per card so mutating actions and `POST /browser-turn/card` serialize cleanly instead of racing or bouncing. */
const cardQueues = new Map<string, Promise<void>>();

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

/**
 * Serializes mutating browser-turn actions (`press`, `drag`, `text`, `key`, `select`, `dialog`, `back`, `closeTab`)
 * and `POST /browser-turn/card` on card `ref` through one per-card FIFO queue under `cardLocks`, so `Fill card` waits
 * cleanly for a brief in-flight poll instead of failing with `busy` and no tap can steal focus mid-card-fill.
 */
const withCardTurnQueue = async <T>(
  ref: string,
  task: () => Promise<T>
): Promise<T> => {
  const prior = cardQueues.get(ref) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prior.then(() => mine);
  cardQueues.set(ref, tail);
  await prior;
  if (cardLocks.has(ref)) {
    release();
    if (cardQueues.get(ref) === tail) {
      cardQueues.delete(ref);
    }
    throw notDone("a sign-in for this card is already running.");
  }
  cardLocks.add(ref);
  try {
    return await task();
  } finally {
    cardLocks.delete(ref);
    release();
    if (cardQueues.get(ref) === tail) {
      cardQueues.delete(ref);
    }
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
  step = "browser-turn.card",
  mayGoOn?: () => boolean,
  isHandedPurchase = false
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
    if (mayGoOn?.() === false) {
      stop();
      await onClosed();
      return;
    }
    const stillValid = isHandedPurchase
      ? handedPurchaseOf(readSubmittedRequestById(ref))?.cardVersion ===
        cardVersion
      : await isCardStillOpenAt(ref, cardVersion);
    if (!cardLocks.has(ref) && !stillValid) {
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

// Public browser sessions (`life browser captcha <id>` and `life browser hand <id>`) bind to cards via `browserNeedOf`,
// and handed-over purchase cards bind via `answer.purchase` (`kind: "hand"`).
const openBrowserCardsOf = (browser: string): SubmittedRequestForOwner[] =>
  readOpenSubmittedRequestsWithClosure().all.filter(
    (d) => isPendingOrHeld(d) && browserNeedOf(d.needs)?.browser === browser
  );

const siteMatches = (
  holdSite: string,
  needSite: string,
  isHandedPurchase: boolean
): boolean => {
  if (holdSite === needSite) {
    return true;
  }
  if (!isHandedPurchase) {
    return false;
  }
  const normalized =
    URL.parse(`https://${holdSite}`)?.hostname.replace(/\.$/u, "") ?? holdSite;
  return normalized === needSite;
};

const handedPurchaseOf = (stored: SubmittedRequestForOwner | undefined) =>
  stored !== undefined &&
  stored.withdrawn === undefined &&
  stored.answer?.purchase?.kind === "hand"
    ? {
        browser: stored.answer.purchase.browser,
        cardVersion: stored.answer.cardVersion,
        mode: "page" as const,
        site: stored.answer.purchase.seller,
      }
    : undefined;

const auditLoggedBrowsers = new Set<string>();
const recordPageTurnOnce = (
  browser: string,
  ref: string,
  what: string
): void => {
  const key = `${browser}:${what}`;
  if (auditLoggedBrowsers.has(key)) {
    return;
  }
  auditLoggedBrowsers.add(key);
  recordOwnerChange({
    act: "host",
    allowedBy: "his tap in his app",
    from: "tap",
    ref,
    what,
  });
};

/** Brings browser `id`'s hold and its cards in line; false once there is nothing left to watch. */
const settlePublicHold = async (id: string): Promise<boolean> => {
  const open = openBrowserCardsOf(id);
  const hold = ownerHoldOf(id);
  const now = clock().getTime();

  // `mode: "page"` payment/checkout cards are NEVER withdrawn when their browser closes or times out so the owner can
  // still report whether they paid; conversely, as soon as the card closes, destroy the browser & profile immediately.
  if (hold?.mode === "page") {
    const hasCardSinceHold = readAgentQuestionsAskedSince(
      new Date(hold.since)
    ).some(
      (d) =>
        browserNeedOf(d.needs)?.browser === id && Date.parse(d.at) >= hold.since
    );
    if (open.length === 0 && hasCardSinceHold) {
      await closeOwnerBrowser(id);
      recordPageTurnOnce(id, id, "closed a handed-over browser page");
      return false;
    }
    return true;
  }

  // `mode: "captcha"` holds: withdraw only `mode: "captcha"` cards that are past deadline or whose browser died.
  const openCaptchas = open.filter(
    (d) => browserNeedOf(d.needs)?.mode === "captcha"
  );
  const late = openCaptchas.filter(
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
  if (
    openCaptchas.length === late.length &&
    readAgentQuestionsAskedSince(new Date(hold.since)).some(
      (d) =>
        browserNeedOf(d.needs)?.browser === id && Date.parse(d.at) >= hold.since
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
    await settlePublicHold(use.id);
  }
  const answer = await runBrowserUse(use, ...rest);
  if (use.kind === "captcha" || use.kind === "hand") {
    watchPublicHold(use.id);
  }
  return answer;
};

/**
 * Withdraws open `mode: "captcha"` cards left behind by a stopped Life whose browsers died with it.
 * Never withdraws `mode: "page"` checkout cards, which may already have been paid before restart.
 */
export const closeLeftBrowserTurns = async (): Promise<void> => {
  const left = readOpenSubmittedRequestsWithClosure().all.filter((d) => {
    const need = browserNeedOf(d.needs);
    return (
      need?.mode === "captcha" &&
      isPendingOrHeld(d) &&
      !isBrowserOpen(need.browser)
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

/** Scrubs every card secret (and digit-only variant) from any error string before it can leave the server. */
const scrubCardSecret = (
  message: string,
  parts: readonly CardPart[]
): string => {
  let out = message;
  for (const { value } of parts) {
    if (value.length > 0) {
      out = out.replaceAll(value, "[redacted]");
    }
    const digits = digitsOf(value);
    if (digits.length >= 3) {
      out = out.replaceAll(digits, "[redacted]");
    }
  }
  return out;
};

/** Handles a look or action on a public browser card (`mode: "captcha"` or `mode: "page"`). */
const handlePublicBrowserTurn = async ({
  action,
  canFillCard,
  cardVersion,
  ref,
  viewport,
}: {
  action?: BrowserTurnAction | undefined;
  canFillCard?: boolean | undefined;
  cardVersion: string;
  ref: string;
  viewport?: BrowserViewport | undefined;
}): Promise<BrowserTurnResult | undefined> => {
  const stored = readSubmittedRequestById(ref);
  const handed = handedPurchaseOf(stored);
  const need = browserNeedOf(stored?.needs) ?? handed;
  if (stored === undefined || need === undefined) {
    return undefined;
  }
  if (need.mode === "captcha") {
    if (action !== undefined && !isCaptchaAction(action)) {
      throw notDone("this action is not allowed on a CAPTCHA.");
    }
    if (isSolvedCard(stored)) {
      return { outcome: "solved", why: "" };
    }
  }
  // Read-only polls return immediately when a step is already running so polls never queue up; mutating actions wait
  // cleanly in the per-card queue so no tap or card-fill bounces needlessly.
  if (action === undefined && cardLocks.has(ref)) {
    return { outcome: "waiting", why: "" };
  }
  return await withCardTurnQueue(ref, async () => {
    if (handed !== undefined) {
      if (handed.cardVersion !== cardVersion) {
        throw notDone("the card changed since you opened it: open it again.");
      }
    } else {
      const card = await readOpenRequestForOwner(ref);
      if (card.cardVersion !== cardVersion) {
        throw notDone("the card changed since you opened it: open it again.");
      }
    }
    const hold = ownerHoldOf(need.browser);
    if (hold !== undefined) {
      if (hold.mode !== need.mode) {
        throw notDone("this card does not match the browser turn mode.");
      }
      if (!siteMatches(hold.site, need.site, handed !== undefined)) {
        throw notDone("this card names another site than the page it is for.");
      }
    }
    if (need.mode === "page") {
      watchPublicHold(need.browser);
      recordPageTurnOnce(
        need.browser,
        ref,
        "opened a handed-over browser page"
      );
      const seen = await lookAtOwnerBrowser(need.browser, action, {
        canFillCard,
        viewport,
      });
      if (seen === "timedOut") {
        return { outcome: "timedOut", why: PAGE_TIMED_OUT_WHY };
      }
      if (seen === "gone") {
        return { outcome: "closed", why: PAGE_CLOSED_WHY };
      }
      if (seen === "busy") {
        return { outcome: "waiting", why: "" };
      }
      if (seen === "solved") {
        return { outcome: "closed", why: PAGE_CLOSED_WHY };
      }
      return {
        ...(seen.applied === undefined ? {} : { applied: seen.applied }),
        outcome: "waiting",
        ...(seen.view === undefined ? {} : { view: seen.view }),
        why: "",
      };
    }

    const seen = await lookAtOwnerBrowser(need.browser, action);
    if (seen === "gone" || seen === "timedOut") {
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
      return {
        ...(action === undefined ? {} : { applied: "sent" }),
        outcome: "solved",
        why: "",
      };
    }
    return {
      ...(seen.applied === undefined ? {} : { applied: seen.applied }),
      outcome: "waiting",
      ...(seen.view === undefined ? {} : { view: seen.view }),
      why: "",
    };
  });
};

/** Handles a look or action on a registered turn (e.g. a sign-in CAPTCHA) under the shared per-card queue. */
const handleRegisteredTurn = async ({
  action,
  cardVersion,
  ref,
}: {
  action?: BrowserTurnAction | undefined;
  cardVersion: string;
  ref: string;
}): Promise<BrowserTurnResult> => {
  if (action !== undefined && !isCaptchaAction(action)) {
    throw notDone("this action is not allowed on a CAPTCHA.");
  }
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
    // Idle read-only polls bounce immediately if a step is already running; mutating taps queue cleanly behind any
    // in-flight cancelled poll so no tap is dropped.
    if (action === undefined && cardLocks.has(ref)) {
      return { outcome: "waiting", why: "" };
    }
    const settled = turn.settledOutcome?.();
    if (settled !== undefined && settled !== "waiting") {
      return { outcome: settled, why: "" };
    }
  }
  return await withCardTurnQueue(ref, async () => {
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
  });
};

/**
 * Unified dispatcher for `POST /browser-turn`: handles every active owner browser turn (sign-in CAPTCHA, public page
 * CAPTCHA, or one-way full-page hand-over) through one card-version check, one per-card lock/queue, and one response shape.
 */
export const handleBrowserTurn = async (input: {
  action?: BrowserTurnAction | undefined;
  canFillCard?: boolean | undefined;
  cardVersion: string;
  ref: string;
  viewport?: BrowserViewport | undefined;
}): Promise<BrowserTurnResult> => {
  const startedAt = performance.now();
  const mode =
    browserNeedOf(readSubmittedRequestById(input.ref)?.needs)?.mode ?? "signIn";
  const result =
    (await handlePublicBrowserTurn(input)) ??
    (await handleRegisteredTurn(input));
  // Strictly content-free telemetry: counts, enum outcomes, timings, and JPEG byte size alone (no coords/pictures/URLs).
  log("browser-turn.step", {
    action: input.action?.kind ?? "poll",
    ...(result.applied === undefined ? {} : { applied: result.applied }),
    mode,
    outcome: result.outcome,
    serverMs: Math.round(performance.now() - startedAt),
    shotBytes:
      result.view?.picture === undefined
        ? 0
        : Math.floor((result.view.picture.length * 3) / 4),
  });
  return result;
};

/**
 * Opens an adaptive binary CDP screencast stream for an open `mode: "page"` owner browser turn (`GET /browser-turn/stream`).
 * Verifies the same card-version, open-card, and site-ownership invariants as `POST /browser-turn` while keeping agents locked out.
 */
export const openBrowserTurnStream = async ({
  canFillCard,
  cardVersion,
  mayGoOn,
  ref,
  signal,
  viewport,
}: {
  canFillCard?: boolean | undefined;
  cardVersion: string;
  mayGoOn?: (() => boolean) | undefined;
  ref: string;
  signal?: AbortSignal | undefined;
  viewport?: BrowserViewport | undefined;
}): Promise<{ body: ReadableStream<Uint8Array>; close: () => void }> => {
  if (mayGoOn?.() === false) {
    throw notDone("this device is no longer authorized to stream.");
  }
  const stored = readSubmittedRequestById(ref);
  const handed = handedPurchaseOf(stored);
  const need = browserNeedOf(stored?.needs) ?? handed;
  if (stored === undefined || need?.mode !== "page") {
    throw notDone("this card has no open browser page to stream.");
  }
  if (handed !== undefined) {
    if (handed.cardVersion !== cardVersion) {
      throw notDone("the card changed since you opened it: open it again.");
    }
  } else {
    const card = await readOpenRequestForOwner(ref);
    if (card.cardVersion !== cardVersion) {
      throw notDone("the card changed since you opened it: open it again.");
    }
  }
  const hold = ownerHoldOf(need.browser);
  if (hold !== undefined) {
    if (hold.mode !== "page") {
      throw notDone("this card does not match the browser turn mode.");
    }
    if (!siteMatches(hold.site, need.site, handed !== undefined)) {
      throw notDone("this card names another site than the page it is for.");
    }
  }
  watchPublicHold(need.browser);
  recordPageTurnOnce(need.browser, ref, "opened a handed-over browser page");
  const opened = openOwnerBrowserStream(need.browser, {
    canFillCard: canFillCard === true,
    signal,
    viewport,
  });
  if (opened === "timedOut") {
    return createEndedBrowserTurnStream("timedOut", PAGE_TIMED_OUT_WHY);
  }
  if (opened === "gone") {
    return createEndedBrowserTurnStream("closed", PAGE_CLOSED_WHY);
  }
  let isOpen = true;
  const stopCardWatch = watchCardWhile(
    ref,
    cardVersion,
    () => isOpen,
    () => {
      const revoked = mayGoOn?.() === false;
      opened.close(
        "closed",
        revoked ? "" : "the card changed since you opened it: open it again."
      );
      return Promise.resolve();
    },
    "browser-turn-stream.card",
    mayGoOn,
    handed !== undefined
  );
  void opened.stopped.finally(() => {
    isOpen = false;
    stopCardWatch();
  });
  return {
    body: opened.body,
    close: () => opened.close("closed", ""),
  };
};

/**
 * Types the owner's payment card into the exact open `mode: "page"` browser for card `ref` (`POST /browser-turn/card`),
 * serialized on the same per-card queue as mutating `/browser-turn` actions and scrubbing card secrets from any error.
 */
export const fillBrowserTurnCard = async ({
  cardVersion,
  isTapped,
  mayGoOn,
  parts,
  ref,
}: {
  cardVersion: string;
  isTapped: boolean;
  mayGoOn: () => boolean;
  parts: CardPart[];
  ref: string;
}): Promise<CardPart["part"][]> => {
  const stored = readSubmittedRequestById(ref);
  const handed = handedPurchaseOf(stored);
  const need = browserNeedOf(stored?.needs) ?? handed;
  if (stored === undefined || need?.mode !== "page") {
    throw notDone("this card has no open checkout browser to fill a card in.");
  }
  return await withCardTurnQueue(ref, async () => {
    if (!mayGoOn()) {
      throw notDone("card fill was cancelled before it began.");
    }
    if (handed !== undefined) {
      if (handed.cardVersion !== cardVersion) {
        throw notDone("the card changed since you opened it: open it again.");
      }
    } else {
      const card = await readOpenRequestForOwner(ref);
      if (card.cardVersion !== cardVersion) {
        throw notDone("the card changed since you opened it: open it again.");
      }
    }
    const hold = ownerHoldOf(need.browser);
    if (
      hold?.mode !== "page" ||
      !siteMatches(hold.site, need.site, handed !== undefined)
    ) {
      throw notDone("this checkout browser is no longer open.");
    }
    try {
      const filled = await fillOwnerBrowserCard(
        need.browser,
        parts,
        isTapped,
        () => {
          const live = readSubmittedRequestById(ref);
          return (
            mayGoOn() &&
            ownerHoldOf(need.browser)?.mode === "page" &&
            live !== undefined &&
            live.withdrawn === undefined &&
            (handed !== undefined
              ? live.answer?.purchase?.kind === "hand"
              : live.answer === undefined)
          );
        }
      );
      if (filled.length > 0) {
        recordPageTurnOnce(
          need.browser,
          ref,
          "filled a payment card in a handed-over browser page"
        );
      }
      return filled;
    } catch (error: unknown) {
      const raw = error instanceof Error ? error.message : "card fill failed.";
      throw notDone(scrubCardSecret(raw, parts));
    }
  });
};

/**
 * Exports the current public `https:` URL and sanitized guest cookies of an open `mode: "page"` `inAppCheckout` card
 * (`POST /browser-turn/handoff`, phone over Mac link only) while keeping the computer browser held and locked out
 * from agents so "Open on computer instead" stays instant. Never logs URL or cookies.
 */
export const handoffBrowserTurn = async ({
  cardVersion,
  mayGoOn,
  ref,
}: {
  cardVersion: string;
  mayGoOn: () => boolean;
  ref: string;
}): Promise<OwnerBrowserHandoff> => {
  const startedAt = performance.now();
  if (!mayGoOn()) {
    throw notDone("this device is no longer authorized for checkout handoff.");
  }
  const stored = readSubmittedRequestById(ref);
  if (stored === undefined || handedPurchaseOf(stored) !== undefined) {
    throw notDone("this card cannot hand off an in-app checkout.");
  }
  const need = browserNeedOf(stored.needs);
  if (
    need?.mode !== "page" ||
    need.inAppCheckout !== true ||
    need.checkoutUrl !== undefined
  ) {
    throw notDone("this card does not offer an in-app checkout handoff.");
  }
  return await withCardTurnQueue(ref, async () => {
    if (!mayGoOn()) {
      throw notDone(
        "this device is no longer authorized for checkout handoff."
      );
    }
    const card = await readOpenRequestForOwner(ref);
    if (card.cardVersion !== cardVersion) {
      throw notDone("the card changed since you opened it: open it again.");
    }
    const hold = ownerHoldOf(need.browser);
    if (hold?.mode !== "page" || !siteMatches(hold.site, need.site, false)) {
      throw notDone("this checkout browser is no longer open.");
    }
    watchPublicHold(need.browser);
    const handoff = await exportOwnerBrowserHandoff(need.browser, () => {
      const live = readSubmittedRequestById(ref);
      return (
        mayGoOn() &&
        ownerHoldOf(need.browser)?.mode === "page" &&
        live !== undefined &&
        live.withdrawn === undefined &&
        live.answer === undefined
      );
    });
    recordPageTurnOnce(
      need.browser,
      ref,
      "handed off an isolated checkout to his phone"
    );
    log("browser-turn.step", {
      action: "handoff",
      mode: "page",
      outcome: "waiting",
      serverMs: Math.round(performance.now() - startedAt),
      shotBytes: 0,
    });
    return handoff;
  });
};

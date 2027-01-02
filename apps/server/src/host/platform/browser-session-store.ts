import { setTimeout as delay } from "node:timers/promises";

import { MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import type { IsolatedBrowserSession } from "./browser-broker";
import type { PageTurnState } from "./browser-page-view";
import type { KeptPage, PageTree } from "./browser-session-acts";
import type { BrowserTurnStream } from "./browser-turn-stream";
import type { BrowserViewPage } from "./browser-view";
import type { ShoppingPages } from "./shopping-pages";

// Encapsulated in-memory registry and lifecycle primitives for Life's isolated headless browser sessions.

export const IDLE_MS = 5 * MIN;
/** How long a checkout waits for him to approve its card, and so that card's longest deadline. */
export const APPROVAL_MS = 10 * MIN;
const MAX_OPEN_BROWSERS = 3;
/** How long the owner has a browser handed to him (`mode: "page"`). */
export const HIS_MS = 30 * MIN;
/** How long a page's CAPTCHA waits on him, before the browser is the agent's again. */
export const CAPTCHA_MS = 30 * MIN;
export const USE_LIMIT_MS = 60 * SECOND;
export const VERIFY_READ_LIMIT_MS = 10 * SECOND;
const MAX_ENDED_REASONS = 64;

/** What a session needs of the browser it keeps. */
export type KeptBrowser = Pick<
  IsolatedBrowserSession,
  | "answerDialog"
  | "close"
  | "listen"
  | "pendingDialog"
  | "send"
  | "takeDialogs"
  | "takeOverDialogs"
> &
  Partial<
    Pick<
      IsolatedBrowserSession,
      "guardCheckout" | "localShop" | "resumeDialogs"
    >
  > & {
    browser: {
      context: {
        activePage: () => Promise<KeptPage | undefined>;
        pages: () => Promise<KeptPage[]>;
      };
    };
  };

export type Launch = () => Promise<KeptBrowser>;

/** A page held for the owner to act on (`captcha` reversible or `page` one-way). */
export type BrowserOwnerHold =
  | (BrowserViewPage & {
      isLooking: boolean;
      mode: "captcha";
      /** When the hold began. */
      since: number;
      /** The site, as its card names it. */
      site: string;
    })
  | {
      activeStream?: BrowserTurnStream | undefined;
      cdpLock: Promise<void>;
      initialSite: string;
      isFillingCard: boolean;
      isLooking: boolean;
      mode: "page";
      pageState: PageTurnState;
      since: number;
    };

export interface OpenBrowser {
  assignment?: string;
  browser: KeptBrowser;
  earlierTotal?: string;
  idle: ReturnType<typeof setTimeout>;
  isBusy: boolean;
  /** Handed to the owner one-way: never an agent's again. */
  isHis: boolean;
  lastUsedAt: number;
  ownerHold?: BrowserOwnerHold | undefined;
  paying?: boolean;
  shopping?: ShoppingPages;
  /** What the agent last saw. */
  shown?: PageTree;
}

export const withHoldCdpLock = <T>(
  hold: Extract<BrowserOwnerHold, { mode: "page" }>,
  fn: () => Promise<T>
): Promise<T> => {
  const run = hold.cdpLock.then(fn, fn);
  hold.cdpLock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
};

/** Runs `task` under a short bounded timeout without closing its browser session on failure. */
export const withReadTimeout = async <T>(
  task: Promise<T>,
  limitMs: number,
  timeoutMessage: string
): Promise<T> => {
  const limit = new AbortController();
  try {
    return await Promise.race([
      task,
      delay(limitMs, undefined, { signal: limit.signal }).then(() => {
        throw notDone(timeoutMessage);
      }),
    ]);
  } finally {
    limit.abort();
  }
};

/** Runs `task`, or closes its browser when it takes too long: a stuck browser helps no one. */
export const withinLimit = async <T>(
  task: Promise<T>,
  closeIt: () => Promise<void>,
  limitMs = USE_LIMIT_MS
): Promise<T> => {
  const limit = new AbortController();
  try {
    return await Promise.race([
      task,
      delay(limitMs, undefined, { signal: limit.signal }).then(async () => {
        await closeIt();
        throw notDone(
          "the browser stopped answering, so Life closed it: start again."
        );
      }),
    ]);
  } finally {
    limit.abort();
  }
};

function createBrowserSessionStore() {
  const open = new Map<string, OpenBrowser>();
  let starting = 0;
  /** Recent reason why a `mode: "page"` browser ended so the phone distinguishes timeout from unexpected close. */
  const endedReasons = new Map<string, "closed" | "timedOut">();

  const oldestIdleSessionId = (): string | undefined =>
    [...open]
      .filter(([, s]) => !s.isBusy && !s.isHis && s.ownerHold === undefined)
      .sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt)[0]?.[0];

  const rememberEnded = (id: string, reason: "closed" | "timedOut"): void => {
    endedReasons.delete(id);
    endedReasons.set(id, reason);
    if (endedReasons.size > MAX_ENDED_REASONS) {
      const oldest = endedReasons.keys().next().value;
      if (oldest !== undefined) {
        endedReasons.delete(oldest);
      }
    }
  };

  const close = async (
    id: string,
    reason?: "closed" | "timedOut"
  ): Promise<void> => {
    const session = open.get(id);
    if (session?.ownerHold?.mode === "page") {
      if (reason !== undefined) {
        rememberEnded(id, reason);
      }
      const stream = session.ownerHold.activeStream;
      session.ownerHold.activeStream = undefined;
      const outcome = reason === "timedOut" ? "timedOut" : "closed";
      stream?.close(
        outcome,
        `Checkout ${outcome === "timedOut" ? "timed out" : "closed"}. If you pressed Pay, check your bank before trying again.`
      );
    }
    open.delete(id);
    clearTimeout(session?.idle);
    await session?.browser.close();
  };

  const idleTimer = (
    id: string,
    ms = IDLE_MS,
    reason?: "closed" | "timedOut"
  ): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(() => {
      close(id, reason).catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "browser-sessions.idle" });
      });
    }, ms);
    timer.unref();
    return timer;
  };

  const reserveSlot = async (): Promise<() => void> => {
    while (open.size + starting >= MAX_OPEN_BROWSERS) {
      const evictId = oldestIdleSessionId();
      if (evictId === undefined) {
        throw notDone(
          `at most ${MAX_OPEN_BROWSERS} browsers can stay open at once: close one first or wait for a busy one to finish.`
        );
      }
      await close(evictId);
    }
    let reserved = true;
    starting += 1;
    return () => {
      if (!reserved) {
        return;
      }
      reserved = false;
      starting -= 1;
    };
  };

  return {
    checkoutSession(id: string, assignment: string): OpenBrowser {
      const session = open.get(id);
      if (
        session?.assignment !== assignment ||
        session.isHis ||
        session.isBusy ||
        session.ownerHold !== undefined ||
        session.paying === true ||
        !session.browser.guardCheckout
      ) {
        throw notDone(
          "This checkout is closed, busy or belongs to another assignment."
        );
      }
      return session;
    },
    close,
    async closeAll(): Promise<void> {
      await Promise.all([...open.keys()].map((id) => close(id)));
      endedReasons.clear();
    },
    endedReason(id: string): "closed" | "timedOut" | undefined {
      return endedReasons.get(id);
    },
    get(id: string): OpenBrowser | undefined {
      return open.get(id);
    },
    has(id: string): boolean {
      return open.has(id);
    },
    idleTimer,
    reserveSlot,
    set(id: string, session: OpenBrowser): void {
      open.set(id, session);
    },
  };
}

export const browserSessionStore = createBrowserSessionStore();

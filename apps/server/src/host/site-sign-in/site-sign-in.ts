import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import type { SignInBrowser } from "../../core/chrome";
import {
  chromeEnvOf,
  findSignInBrowser,
  verifyChrome,
} from "../../core/chrome";
import { clock, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { attachToPage, pipeOf } from "../platform/browser-pipe";
import type { Listen, Send } from "../platform/browser-pipe";
import { hostPlatform } from "../platform/host-platform";
import type { SignedInPage } from "./signed-in-page";

// A card's site sign-in (the Vault plan, "Sign-in"; his rulings D1 and D2 of 17 Dec 2026): Chrome in a fresh profile of
// its own, driven over a pipe (`--remote-debugging-pipe`), never a port, so no other process on the Mac can attach. It
// opens the card's exact HTTPS origin and fills his account and password there alone: right before it types, the top
// frame must be on that origin and the focused element the field Life marked. The browser itself refuses, at the network
// and for every target (the page, a popup, a frame, a worker), any HTTP request but an https GET to another origin, and any
// page load of another origin for the browser's whole life (a form's `action`, a redirect, a downgrade to http, a frame,
// a popup), so a form's fields reach no other site and the task's pages stay on the card's site. A WebSocket is outside that guard: only the site's own scripts open one, and those
// could as well forward his login from the site's own server. Then it submits and reads what the
// page shows next: signed in, refused, a code asked, or unknown. The password crosses only the pipe: never a script's
// text, a log, an error or a record. Chrome gets none of Life's environment; it is stopped before its profile is deleted,
// on every path.
//
// Privacy: his account, password and one-use code go to the sign-in card's exact HTTPS origin alone, then the requests
// the browser makes there for the card's task (SECURITY.md, "What leaves the Mac"). Off: nothing goes unless he submits a
// card's sign-in form himself; he can answer any card with another option, and with no Chrome (`canSignInNow`) none is asked.

/** What a sign-in came to: what the page showed after it, never Life's guess of success. */
type SiteSignInOutcome = "codeNeeded" | "failed" | "signedIn" | "unknown";

interface SiteSignInResult {
  outcome: SiteSignInOutcome;
  /** Why, in words with no secret: what the page showed. */
  why: string;
}

/** A live sign-in: its browser, held for a code step and the task's work, closed by its owner or its deadline. */
interface SiteSession {
  close: () => Promise<void>;
  /** Types a one-use code into the page's code field and reads the outcome again. */
  enterCode: (code: string) => Promise<SiteSignInResult>;
  readonly origin: string;
  /** The page, for the task's reads once signed in (`signed-in-page.ts`). */
  readonly page: SignedInPage;
}

interface SiteSignIn {
  account?: string | undefined;
  /** Extra Chrome switches, for tests (a self-signed test site). */
  chromeArgs?: readonly string[];
  /** Explicit Chrome executable override (defaults to verified desktop Chrome, or Edge on Windows, via `findSignInBrowser`). */
  chromePath?: string | undefined;
  /** Browser discovery hook for tests (defaults to `findSignInBrowser`). */
  findBrowser?: (options: { windows: boolean }) => SignInBrowser | undefined;
  /** True only when `profileDir` is an already-active retained profile (never true for a brand-new profile). */
  isReusedProfile?: boolean | undefined;
  /** Keep `profileDir` on disk when the browser closes (opt-in retained session; default `false` deletes it). */
  keepProfile?: boolean | undefined;
  /** Called immediately after Chrome launches with its memoized `close` handle (for live revocation). */
  onBrowserLaunched?: (close: () => Promise<void>) => void;
  /** Called once when the browser closes, on any path: its deadline, a failure or `close`. */
  onClosed?: () => void;
  password: string;
  /** Existing profile directory leased from `BrowserProfileStore` (default creates a fresh temp dir). */
  profileDir?: string | undefined;
  /** How long the live browser task lease lasts before closing itself (defaults to 30 minutes for both modes). */
  sessionMs?: number;
  /** Checked right before spawning Chrome so a revoke during publisher verification never spawns a browser. */
  shouldAbort?: () => boolean;
  url: string;
  /** Publisher verification hook (defaults to `verifyChrome`). */
  verify?: (
    chromePath: string,
    name: "Chrome" | "Edge"
  ) => Promise<void> | void;
  /** Override platform check in tests (defaults to `hostPlatform.windows`). */
  windows?: boolean;
}

/** Where the browser stands on the card's origin: what it refused to send elsewhere, and the main page's last status. */
interface Guard {
  /** Since the last submit, the first host a form, a page or a redirect was refused on (a form's `action`, a navigation, a popup, a redirect); never a third-party frame. */
  blockedHost?: string;
  /** Since the last submit, the site sent a request of its own that isn't a GET. */
  hasOwnSubmit: boolean;
  /** Since the last submit, the first host a script's request that isn't a GET was refused on: the sign-in's own only when the site sent nothing of its own (`hasOwnSubmit`). */
  scriptBlockedHost?: string;
  /** The main page's last HTTP status, read after each submit. */
  status?: number;
  /** The frame ids of the browser's pages, the main one and any popup: a page load there is the page's own. */
  topFrames: Set<string>;
}

interface Browser {
  close: () => Promise<void>;
  guard: Guard;
  isClosed: () => boolean;
  send: Send;
  session: string;
}

const KILL_MS = 3000;
const PROFILE_CLEANUP_MS = 10 * SECOND;
const PROFILE_CLEANUP_RETRY_MS = 250;
const RETRYABLE_RM_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
const FIRST_ERROR_STATUS = 400;
const SETTLE_MS = 8000;
const POLL_MS = 400;
const SESSION_MS = 1_800_000;
const HTTPS = "https:";
const ENTER_KEY = 13;

/**
 * A one-use code field's name or id, in lower case with its camelCase split (`SNAKE_CASED_NAME`): `code` (or `code1`) alone, a
 * one-time, otp, totp, 2fa, mfa or verification word, or a code of a verification, sign-in, two-factor, sms, email or
 * pass; never `zipcode`, `postal_code` or `promo_code`.
 */
const CODE_FIELD =
  /^code([^a-z]|$)|one.?time|(^|[^a-z0-9])(otp|totp|2fa|mfa|tfa|verification)([^a-z0-9]|$)|(verif|auth|sms|email|login|sign.?in|security|two.?factor|tfa|pass)[a-z_-]*code/;
/** A camelCase boundary, split with `$1_$2`: one source for the server's test and the page's script. */
const CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g;
/** `n`'s words for `CODE_FIELD`, in the page's script. */
const SNAKE_CASED_NAME = `n.replace(${CAMEL_BOUNDARY}, "$1_$2").toLowerCase()`;

/** Whether a field named `name` (or with that id) asks a one-use code: `READ_PAGE`'s test, for tests. */
const isCodeFieldNameOf = (name: string): boolean =>
  CODE_FIELD.test(name.replace(CAMEL_BOUNDARY, "$1_$2").toLowerCase());

/** Where the page stands, read by a script that returns booleans and a url only: never a field's value. */
const READ_PAGE = `(() => {
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const inputs = [...document.querySelectorAll("input")].filter(shown);
  for (const e of document.querySelectorAll("[data-life-fill]")) e.removeAttribute("data-life-fill");
  const password = inputs.find((e) => e.type === "password");
  const code = inputs.find((e) => e.autocomplete === "one-time-code" || [e.name, e.id].some((n) => ${CODE_FIELD}.test(${SNAKE_CASED_NAME})) && e.type !== "password" && e.type !== "hidden");
  const user = inputs.find((e) => ["username", "email"].includes(e.autocomplete) || e.type === "email") ?? inputs.find((e) => (e.type === "text" || e.type === "tel") && e !== code && (!password || e.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING));
  if (password) password.setAttribute("data-life-fill", "password");
  if (code && !password) code.setAttribute("data-life-fill", "code");
  if (user && user !== code) user.setAttribute("data-life-fill", "user");
  return { code: Boolean(code) && !password, password: Boolean(password), ready: document.readyState === "complete", same: window.__lifeBefore === true, url: location.href, user: Boolean(user) && user !== code };
})()`;

/** Marks the document before a submit, so a read after it can tell the page that answered. */
const MARK_BEFORE = "window.__lifeBefore = true";

const PageState = z.object({
  code: z.boolean(),
  password: z.boolean(),
  ready: z.boolean(),
  /** Still the document Life marked before submitting (`MARK_BEFORE`). */
  same: z.boolean(),
  url: z.string(),
  user: z.boolean(),
});
type PageState = z.infer<typeof PageState>;

const Evaluated = z.object({ result: z.object({ value: PageState }) });
const NodeId = z.object({ nodeId: z.number() });
const DocumentRoot = z.object({ root: NodeId });
const Navigated = z.object({ errorText: z.string().optional() });
const Paused = z.object({
  frameId: z.string().optional(),
  redirectedRequestId: z.string().optional(),
  request: z.object({ method: z.string(), url: z.string() }),
  requestId: z.string(),
  resourceType: z.string(),
});
const UnreadPause = z.object({ requestId: z.string() });
const TargetCreated = z.object({
  targetInfo: z.object({ targetId: z.string(), type: z.string() }),
});
const Responded = z.object({
  frameId: z.string().optional(),
  response: z.object({ status: z.number() }),
  type: z.string(),
});
const Focused = z.object({ result: z.object({ value: z.boolean() }) });

type FieldName = "code" | "password" | "user";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });

/** The exact origin a url names, scheme, host and port. */
const originOf = (url: string): string => new URL(url).origin;

/** The page's state, its top frame's url included. */
const readPage = async (b: Browser): Promise<PageState> =>
  Evaluated.parse(
    await b.send(
      "Runtime.evaluate",
      { expression: READ_PAGE, returnByValue: true },
      b.session
    )
  ).result.value;

/** Whether a read after a submit shows the page's answer to that step: a new document, or the marked one changed as that step changes it. */
type Answered = (state: PageState) => boolean;
/** After his account alone: a password or code field shows. */
const afterAccount: Answered = (s: PageState): boolean =>
  !s.same || s.password || s.code;
/** After his password: a code field shows, or the password field is gone. */
const afterPassword: Answered = (s: PageState): boolean =>
  !s.same || s.code || !s.password;
/** After a code: the code field is gone. */
const afterCode: Answered = (s: PageState): boolean => !(s.same && s.code);

/**
 * The page's state once it loaded and reads the same twice (after a submit, once it shows that step's answer, `answered`),
 * or the last read at `until`; a read torn by a navigation is tried again.
 */
const readSettledPage = async (
  b: Browser,
  until: number,
  answered?: Answered,
  previous = ""
): Promise<PageState | undefined> => {
  await sleep(POLL_MS);
  const state = await readPage(b).catch((): undefined => undefined);
  const key = JSON.stringify(state ?? {});
  const isDone: boolean =
    state?.ready === true &&
    key === previous &&
    (answered === undefined || answered(state));
  if (isDone || clock().getTime() >= until || b.isClosed()) {
    return state;
  }
  return await readSettledPage(b, until, answered, key);
};

/** A script that empties and selects the focused element when it is field `which` on `origin`'s top frame, and says whether it was. */
const focusCheckOf = (which: FieldName, origin: string): string =>
  `(() => { const e = document.activeElement; const ok = location.origin === ${JSON.stringify(origin)} && e instanceof HTMLInputElement && e.getAttribute("data-life-fill") === ${JSON.stringify(which)}; if (ok) e.value = ""; return ok; })()`;

/** Types `text` into the field marked `which`, after checking the page is still on `origin`. */
const typeInto = async (
  b: Browser,
  origin: string,
  which: FieldName,
  text: string
): Promise<void> => {
  const state = await readPage(b);
  if (originOf(state.url) !== origin) {
    throw new Error("the page left the card's site before filling");
  }
  const { root } = DocumentRoot.parse(
    await b.send("DOM.getDocument", {}, b.session)
  );
  const { nodeId } = NodeId.parse(
    await b.send(
      "DOM.querySelector",
      { nodeId: root.nodeId, selector: `[data-life-fill="${which}"]` },
      b.session
    )
  );
  if (nodeId === 0) {
    throw new Error(`no ${which} field on the page`);
  }
  await b.send("DOM.focus", { nodeId }, b.session);
  const { result } = Focused.parse(
    await b.send(
      "Runtime.evaluate",
      { expression: focusCheckOf(which, origin), returnByValue: true },
      b.session
    )
  );
  if (!result.value) {
    throw new Error(`the ${which} field lost focus before filling`);
  }
  await b.send("Input.insertText", { text }, b.session);
};

/** Marks the document, then presses Enter in the focused field: the page submits its own form. */
const pressEnter = async (b: Browser): Promise<void> => {
  b.guard.status = undefined;
  b.guard.blockedHost = undefined;
  b.guard.scriptBlockedHost = undefined;
  b.guard.hasOwnSubmit = false;
  await b.send("Runtime.evaluate", { expression: MARK_BEFORE }, b.session);
  const key = {
    code: "Enter",
    key: "Enter",
    windowsVirtualKeyCode: ENTER_KEY,
  };
  await b.send(
    "Input.dispatchKeyEvent",
    { ...key, text: "\r", type: "keyDown" },
    b.session
  );
  await b.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" }, b.session);
};

/** What the page shows once it settles after a submit. */
const settleOutcome = async (
  b: Browser,
  origin: string,
  answered: Answered
): Promise<SiteSignInResult> => {
  const state = await readSettledPage(
    b,
    clock().getTime() + SETTLE_MS,
    answered
  );
  const refusedHost =
    b.guard.blockedHost ??
    (b.guard.hasOwnSubmit ? undefined : b.guard.scriptBlockedHost);
  if (refusedHost !== undefined) {
    return {
      outcome: "unknown",
      why: `the site's sign-in sends to ${refusedHost}, not the card's site: Life refused it`,
    };
  }
  if (b.guard.status !== undefined && b.guard.status >= FIRST_ERROR_STATUS) {
    return {
      outcome: "unknown",
      why: `the site answered with an error (${b.guard.status})`,
    };
  }
  if (state?.ready !== true) {
    return { outcome: "unknown", why: "the site did not finish loading" };
  }
  if (originOf(state.url) !== origin) {
    return {
      outcome: "unknown",
      why: `the page moved to ${new URL(state.url).host}`,
    };
  }
  if (state.code) {
    return { outcome: "codeNeeded", why: "the site asks for a one-use code" };
  }
  if (state.password) {
    return {
      outcome: "failed",
      why: "the site shows its password form again",
    };
  }
  return { outcome: "signedIn", why: "the site's sign-in form is gone" };
};

/** The exact origin of `url`, or undefined when it is no URL: a request Life can't read is refused. */
const originOrNoneOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

/** Whether the browser may send `request` from the card's `origin`: anything there; elsewhere an https GET that loads no page. */
const isAllowedOf = (
  request: z.infer<typeof Paused>,
  origin: string
): boolean => {
  if (
    request.request.url.startsWith("data:") ||
    request.request.url.startsWith("blob:")
  ) {
    return true;
  }
  const at = originOrNoneOf(request.request.url);
  if (at === origin) {
    return true;
  }
  const isGet = ["GET", "HEAD"].includes(request.request.method);
  return (
    at?.startsWith("https://") === true &&
    isGet &&
    request.resourceType !== "Document"
  );
};

/**
 * What a paused `request` says of the sign-in, given whether it was let through: a refused form, page or redirect is the
 * sign-in sent elsewhere (`blockedHost`); a refused script's request that isn't a GET, or a refused frame's page, may be
 * (`scriptBlockedHost`); a request of the site's own that isn't a GET is its own submit (`hasOwnSubmit`). A
 * refused beacon or third-party frame alongside the site's own submit fails nothing.
 */
const noteRequest = (
  guard: Guard,
  request: z.infer<typeof Paused>,
  isAllowed: boolean
): void => {
  const isGet = ["GET", "HEAD"].includes(request.request.method);
  const isTopPage =
    request.resourceType === "Document" &&
    request.frameId !== undefined &&
    guard.topFrames.has(request.frameId);
  if (isAllowed) {
    guard.hasOwnSubmit ||= !isGet;
    return;
  }
  const host = hostWordsOf(request.request.url);
  const isPageOrForm =
    request.resourceType === "Document" && (!isGet || isTopPage);
  if (isPageOrForm || (request.redirectedRequestId !== undefined && !isGet)) {
    guard.blockedHost ??= host;
  } else if (!isGet || request.resourceType === "Document") {
    guard.scriptBlockedHost ??= host;
  }
};

/** The host a refused request named, in words. */
const hostWordsOf = (url: string): string =>
  URL.canParse(url) && new URL(url).host !== ""
    ? new URL(url).host
    : "another site";

/** Turns on the origin guard and the main page's status for `b`'s page: every request is paused, checked, then let go or refused. */
const guardOrigin = async (
  b: Browser,
  listen: Listen,
  origin: string,
  frameId: string
): Promise<void> => {
  // On the browser, not the page: popups, frames and workers' requests are paused too.
  listen("Fetch.requestPaused", (params: unknown, sessionId?: string): void => {
    const paused = Paused.safeParse(params);
    if (!paused.success) {
      // A request Life can't read is refused, never left paused.
      const unread = UnreadPause.safeParse(params);
      if (unread.success) {
        b.send(
          "Fetch.failRequest",
          { errorReason: "BlockedByClient", requestId: unread.data.requestId },
          sessionId
        ).catch((): undefined => undefined);
      }
      return;
    }
    const { requestId } = paused.data;
    const isAllowed = isAllowedOf(paused.data, origin);
    noteRequest(b.guard, paused.data, isAllowed);
    b.send(
      isAllowed ? "Fetch.continueRequest" : "Fetch.failRequest",
      isAllowed ? { requestId } : { errorReason: "BlockedByClient", requestId },
      sessionId
    ).catch((): undefined => undefined);
  });
  listen("Network.responseReceived", (params: unknown): void => {
    const r = Responded.safeParse(params);
    if (r.success && r.data.type === "Document" && r.data.frameId === frameId) {
      b.guard.status = r.data.response.status;
    }
  });
  // A popup's main frame id is its target's: each page the browser opens is a top frame too.
  listen("Target.targetCreated", (params: unknown): void => {
    const created = TargetCreated.safeParse(params);
    if (created.success && created.data.targetInfo.type === "page") {
      b.guard.topFrames.add(created.data.targetInfo.targetId);
    }
  });
  b.guard.topFrames.add(frameId);
  await b.send("Target.setDiscoverTargets", { discover: true });
  await b.send("Network.enable", {}, b.session);
  await b.send("Fetch.enable", {
    patterns: [{ requestStage: "Request", urlPattern: "*" }],
  });
};

/** Whether `path` is there to run. */
const isThere = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** Resolves once `proc` exited, or false after `ms`. */
const hasExitedWithin = (exited: Promise<void>, ms: number): Promise<boolean> =>
  Promise.race([
    exited.then((): boolean => true),
    sleep(ms).then((): boolean => false),
  ]);

/** Chrome, headless on its pipe in `profile`, with none of Life's environment: only what Chrome needs to start. */
const spawnChrome = (
  chrome: string,
  profile: string,
  chromeArgs: readonly string[],
  windows: boolean
): ChildProcess =>
  spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      ...chromeArgs,
      "about:blank",
    ],
    {
      env: chromeEnvOf({ windows }),
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      windowsHide: true,
    }
  );

interface RemoveProfileOptions {
  remove?: (path: string) => Promise<void>;
  retryMs?: number;
  timeoutMs?: number;
  wait?: (ms: number) => Promise<void>;
}

const errorCodeOf = (error: unknown): string | undefined =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : undefined;

/**
 * Deletes a sign-in Chrome profile directory, retrying briefly on Windows file-lock errors
 * (`EBUSY`/`EPERM`/`ENOTEMPTY`) after Chrome exits. Logs on exhaustion or non-retryable failure and always
 * calls `onClosed`.
 */
const cleanupProfileAndNotify = async (
  profile: string,
  onClosed: () => void,
  options: RemoveProfileOptions = {}
): Promise<boolean> => {
  const remove =
    options.remove ??
    ((path: string): Promise<void> =>
      rm(path, { force: true, recursive: true }));
  const retryMs = options.retryMs ?? PROFILE_CLEANUP_RETRY_MS;
  const timeoutMs = options.timeoutMs ?? PROFILE_CLEANUP_MS;
  const wait = options.wait ?? sleep;
  const deadline = performance.now() + timeoutMs;
  try {
    for (;;) {
      try {
        await remove(profile);
        return true;
      } catch (error: unknown) {
        const code = errorCodeOf(error);
        const isRetryable = code !== undefined && RETRYABLE_RM_CODES.has(code);
        if (!isRetryable || performance.now() >= deadline) {
          log("run.error", {
            ...errorOf(error),
            step: "site-sign-in.profile",
          });
          return false;
        }
        await wait(retryMs);
      }
    }
  } finally {
    onClosed();
  }
};

/**
 * Starts Chrome in a fresh profile on the pipe, with none of Life's environment, attaches to its one page and guards its
 * origin. `close` stops Chrome (killed outright when it lingers), then deletes the profile, once.
 */
const launch = async (
  chromeArgs: readonly string[],
  origin: string,
  onClosed: () => void,
  options: {
    chromePath?: string | undefined;
    findBrowser: (opts: { windows: boolean }) => SignInBrowser | undefined;
    keepProfile?: boolean | undefined;
    profileDir?: string | undefined;
    shouldAbort?: (() => boolean) | undefined;
    verify: (path: string, name: "Chrome" | "Edge") => Promise<void> | void;
    windows: boolean;
  }
): Promise<Browser> => {
  const browser =
    options.chromePath !== undefined
      ? { name: "Chrome" as const, path: options.chromePath }
      : options.findBrowser({ windows: options.windows });
  if (browser === undefined || !(await isThere(browser.path))) {
    throw new Error(
      options.windows
        ? "Chrome or Edge is not installed on this computer"
        : "Chrome is not installed on this computer"
    );
  }
  await options.verify(browser.path, browser.name);
  if (options.shouldAbort?.() === true) {
    throw new Error("sign-in session was revoked");
  }
  const chrome = browser.path;
  const keepProfile = options.keepProfile === true;
  const profile =
    options.profileDir ?? (await mkdtemp(join(tmpdir(), "life-sign-in-")));
  let isGone = false;
  let closing: Promise<void> | undefined;
  let proc: ChildProcess | undefined;
  let exited: Promise<void> = Promise.resolve();
  const close = (): Promise<void> => {
    closing ??= (async (): Promise<void> => {
      isGone = true;
      try {
        proc?.kill();
        if (!(await hasExitedWithin(exited, KILL_MS))) {
          proc?.kill("SIGKILL");
          await hasExitedWithin(exited, KILL_MS);
        }
      } finally {
        if (keepProfile) {
          onClosed();
        } else {
          await cleanupProfileAndNotify(profile, onClosed);
        }
      }
    })();
    return closing;
  };
  try {
    proc = spawnChrome(chrome, profile, chromeArgs, options.windows);
    const started = proc;
    exited = new Promise<void>((resolve: () => void): void => {
      // Chrome gone on its own closes the session too: its profile deleted, its owner told.
      const gone = (): void => {
        isGone = true;
        resolve();
        close().catch((): undefined => undefined);
      };
      started.once("exit", gone);
      started.once("error", gone);
    });
    const { listen, send } = pipeOf(started, (): boolean => isGone);
    const { frameId, sessionId } = await attachToPage(send);
    const b: Browser = {
      close,
      guard: { hasOwnSubmit: false, topFrames: new Set() },
      isClosed: (): boolean => isGone,
      send,
      session: sessionId,
    };
    await guardOrigin(b, listen, origin, frameId);
    return b;
  } catch (error: unknown) {
    await close();
    throw error;
  }
};

/** Opens `url` and waits for its page to load. */
const open = async (b: Browser, url: string): Promise<void> => {
  const { errorText } = Navigated.parse(
    await b.send("Page.navigate", { url }, b.session)
  );
  if (errorText !== undefined) {
    throw new Error(`the site did not open: ${errorText}`);
  }
  await readSettledPage(b, clock().getTime() + SETTLE_MS);
};

/** Fills the account (its own step first when the site asks for it alone) and the password, then submits. */
const fillAndSubmit = async (
  b: Browser,
  origin: string,
  account: string | undefined,
  password: string
): Promise<SiteSignInResult | undefined> => {
  let state = await readPage(b);
  if (!state.password && state.user && account !== undefined) {
    await typeInto(b, origin, "user", account);
    await pressEnter(b);
    state =
      (await readSettledPage(b, clock().getTime() + SETTLE_MS, afterAccount)) ??
      state;
  }
  if (!state.password) {
    return { outcome: "unknown", why: "the site shows no password field" };
  }
  if (state.user && account !== undefined) {
    await typeInto(b, origin, "user", account);
  }
  await typeInto(b, origin, "password", password);
  await pressEnter(b);
  return undefined;
};

/** Words of an error, with the secret (his password or a code) never among them. */
const wordsOf = (error: unknown, secret: string): string => {
  const words = error instanceof Error ? error.message : "failed";
  return secret === "" ? words : words.replaceAll(secret, "[hidden]");
};

/**
 * Signs in to the card's site (`url`, exact HTTPS origin) with his account and password, and keeps the browser for a code
 * step and the task's work until `close` or its deadline. Every failure closes it; a returned reason never names a secret.
 */
const OriginCookies = z.object({
  cookies: z.array(z.object({ value: z.string() })),
});

const isActiveRetainedPage = async (
  b: Browser,
  initial: PageState,
  origin: string
): Promise<boolean> => {
  if (
    !initial.ready ||
    b.guard.status === undefined ||
    b.guard.status < 200 ||
    b.guard.status >= FIRST_ERROR_STATUS ||
    b.guard.blockedHost !== undefined ||
    initial.password ||
    initial.user ||
    initial.code
  ) {
    return false;
  }
  try {
    const { cookies } = OriginCookies.parse(
      await b.send("Network.getCookies", { urls: [origin] }, b.session)
    );
    return cookies.some((c) => c.value.length > 0);
  } catch {
    return false;
  }
};

const signInOnSite = async ({
  account,
  chromeArgs = [],
  chromePath,
  findBrowser = findSignInBrowser,
  isReusedProfile = false,
  keepProfile = false,
  onBrowserLaunched,
  onClosed = (): void => undefined,
  password,
  profileDir,
  sessionMs = SESSION_MS,
  shouldAbort,
  url,
  verify,
  windows = hostPlatform.windows,
}: SiteSignIn): Promise<SiteSignInResult & { session?: SiteSession }> => {
  const verifyBrowser =
    verify ??
    ((p: string, name: "Chrome" | "Edge"): Promise<void> =>
      verifyChrome(p, { name, windows }));
  if (new URL(url).protocol !== HTTPS) {
    throw new Error("a sign-in goes only to an https site");
  }
  const origin = originOf(url);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const b = await launch(
    chromeArgs,
    origin,
    (): void => {
      clearTimeout(deadline);
      onClosed();
    },
    {
      chromePath,
      findBrowser,
      keepProfile,
      profileDir,
      shouldAbort,
      verify: verifyBrowser,
      windows,
    }
  );
  onBrowserLaunched?.(b.close);
  // Every live browser task lease stays short (30 minutes at most); `keepProfile` preserves the folder on disk.
  deadline = setTimeout((): void => {
    b.close().catch((): undefined => undefined);
  }, sessionMs);
  try {
    await open(b, url);
    const initial = await readPage(b);
    if (originOf(initial.url) !== origin) {
      await b.close();
      return {
        outcome: "unknown",
        why: "the site sent the browser elsewhere before signing in",
      };
    }
    const alreadySignedIn =
      isReusedProfile && (await isActiveRetainedPage(b, initial, origin));
    const result = alreadySignedIn
      ? ({ outcome: "signedIn", why: "signed in" } as const)
      : ((await fillAndSubmit(b, origin, account, password)) ??
        (await settleOutcome(b, origin, afterPassword)));
    if (result.outcome === "failed" || result.outcome === "unknown") {
      await b.close();
      return result;
    }
    const enterCode = async (code: string): Promise<SiteSignInResult> => {
      if (b.isClosed()) {
        return { outcome: "unknown", why: "the sign-in browser closed" };
      }
      try {
        await typeInto(b, origin, "code", code);
        await pressEnter(b);
        return await settleOutcome(b, origin, afterCode);
      } catch (error: unknown) {
        await b.close();
        return { outcome: "unknown", why: wordsOf(error, code) };
      }
    };
    const page: SignedInPage = {
      isClosed: b.isClosed,
      origin,
      send: b.send,
      session: b.session,
    };
    return { ...result, session: { close: b.close, enterCode, origin, page } };
  } catch (error: unknown) {
    await b.close();
    return { outcome: "unknown", why: wordsOf(error, password) };
  }
};

export type { SiteSession, SiteSignInResult };
export { cleanupProfileAndNotify, isCodeFieldNameOf, signInOnSite };

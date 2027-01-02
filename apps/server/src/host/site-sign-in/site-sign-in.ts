import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type {
  BrowserTurnAction,
  BrowserTurnApplied,
  BrowserView,
} from "../platform/browser-view";
import {
  findCaptcha,
  lookAtCaptchaView,
  shapeForCaptcha,
  unshapeForCaptcha,
} from "../platform/browser-view";
import { readNow, type SignedInPage } from "./signed-in-page";
import type { SiteBrowser, SiteBrowserOptions } from "./site-browser";
import { launchSiteBrowser } from "./site-browser";

// A card's site sign-in (the Vault plan, "Sign-in"; his rulings D1 and D2 of 17 Dec 2026): Life's own browser, held to
// the card's exact HTTPS origin (`site-browser.ts`), opens the card's page and fills his account and password there
// alone: right before it types, the top frame must be on that origin and the focused element the field Life marked. Then
// it submits and reads what the page shows next: signed in, refused, a code asked, a CAPTCHA, or unknown. The password
// crosses only the pipe: never a script's text, a log, an error or a record.
//
// A CAPTCHA is his to solve, on the card (`Attempt.resume`). It may wait at four points: on the page as it opens, after the
// account's own step, beside the filled form, and after the submit. The browser is held there, and the password with it,
// in memory alone, until its one Enter: Life never presses Enter for a password twice, whatever the page shows.
//
// Privacy: his account, password and one-use code go to the sign-in card's exact HTTPS origin alone, then the requests
// the browser makes there for the card's task (SECURITY.md, "What leaves the Mac"). Off: nothing goes unless he submits a
// card's sign-in form himself; he can answer any card with another option, and without Life's browser (`canSignInNow`) none is asked.

/** What a sign-in came to: what the page showed after it, never Life's guess of success. */
type SiteSignInOutcome =
  | "approvalNeeded"
  | "captchaNeeded"
  | "codeNeeded"
  | "failed"
  | "signedIn"
  | "unknown";

/** Explicit one-attempt owner approval required before continuing. */
interface SiteSignInApproval {
  kind: "redirect" | "uncertainAccount";
  targetHost: string;
  targetOrigin: string;
}

/** Non-secret binding metadata enabling an owner-confirmed 1Password OTP on the active challenge. */
interface SiteSignInOtp {
  challengeOrigin: string;
  itemId: string;
  itemVersion: string;
  vaultId: string;
}

interface SiteSignInResult {
  approval?: SiteSignInApproval;
  onePasswordOtp?: SiteSignInOtp;
  outcome: SiteSignInOutcome;
  /** Why, in words with no secret: what the page showed. */
  why: string;
}

/** A live sign-in: its browser, held for a CAPTCHA, a code step, an explicit approval and the task's work, closed by its owner or its deadline. */
interface SiteSession {
  /** One-attempt top-level GET navigation to an owner-approved HTTPS origin; never sends credentials there. */
  confirmAccount: () => Promise<boolean>;
  approveRedirect: (targetOrigin: string) => Promise<SiteSignInResult>;
  close: () => Promise<void>;
  /** The live top-frame origin of the active page (never mutated from the card's credential origin). */
  currentOrigin: () => Promise<string>;
  /** Types a one-use code into the page's code field and reads the outcome again. */
  enterCode: (code: string) => Promise<SiteSignInResult>;
  /** The card's exact credential HTTPS origin (never changed by an approved redirect). */
  readonly origin: string;
  /** The page, for the task's reads once signed in (`signed-in-page.ts`). */
  readonly page: SignedInPage;
  /** Sends a hit-tested press or drag to the CAPTCHA the page shows and returns its next view; solved, goes on with the sign-in and says what it came to. */
  handleCaptcha: (
    action?: BrowserTurnAction
  ) => Promise<
    SiteSignInResult & { applied?: BrowserTurnApplied; view?: BrowserView }
  >;
}

interface SiteSignIn extends Omit<
  SiteBrowserOptions,
  "allowsCaptcha" | "onClosed"
> {
  account?: string | undefined;
  /** Called immediately after the browser starts with its `close` (for a sign-out meanwhile). */
  onBrowserLaunched?: (close: () => Promise<void>) => void;
  /** Called once when the browser closes, on any path: its deadline, a failure or `close`. */
  onClosed?: () => void;
  password: string;
  /** How long the signed-in browser stays open before closing itself (30 minutes unless said). */
  sessionMs?: number;
  url: string;
}

const FIRST_ERROR_STATUS = 400;
const SETTLE_MS = 8000;
const POLL_MS = 400;
/** How long a CAPTCHA may take to pass by itself before he is asked. */
const CAPTCHA_SELF_MS = 3000;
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
  const collectInputs = (root, out = []) => {
    for (const el of root.querySelectorAll("input")) out.push(el);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) collectInputs(el.shadowRoot, out);
    return out;
  };
  const shown = (e) => { if (e.closest?.('[aria-hidden="true"]')) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const inputs = collectInputs(document).filter(shown);
  for (const e of inputs) e.removeAttribute("data-life-fill");
  for (const e of document.querySelectorAll("[data-life-fill]")) e.removeAttribute("data-life-fill");
  const password = inputs.find((e) => e.type === "password" || e.autocomplete === "current-password");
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
const Focused = z.object({ result: z.object({ value: z.boolean() }) });

type FieldName = "code" | "password" | "user";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });

/** The exact origin a url names, scheme, host and port. */
const originOf = (url: string): string => new URL(url).origin;

/** The page's state, its top frame's url included. */
const readPage = async (b: SiteBrowser): Promise<PageState> =>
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
  b: SiteBrowser,
  until: number,
  answered?: Answered,
  previous = ""
): Promise<PageState | undefined> => {
  await sleep(POLL_MS);
  let state: PageState | undefined;
  try {
    state = await readPage(b);
  } catch (error) {
    // A read torn by a navigation is expected and retried until settled.
    if (b.isClosed()) {
      log("run.error", { ...errorOf(error), step: "site-sign-in.read-page" });
    }
  }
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
  b: SiteBrowser,
  origin: string,
  which: FieldName,
  text: string,
  check: () => void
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
  check();
  await b.send("Input.insertText", { text }, b.session);
};

/** Marks the document and forgets what the guard saw: what the page does from here answers the next step. */
const markBefore = async (b: SiteBrowser): Promise<void> => {
  b.guard.status = undefined;
  b.guard.blockedHost = undefined;
  b.guard.pendingRedirectOrigin = undefined;
  b.guard.approvedGetOrigin = undefined;
  b.guard.scriptBlockedHost = undefined;
  b.guard.hasOwnSubmit = false;
  await b.send("Runtime.evaluate", { expression: MARK_BEFORE }, b.session);
};

/** Marks the document, then presses Enter in the focused field: the page submits its own form. */
const pressEnter = async (b: SiteBrowser, check: () => void): Promise<void> => {
  await markBefore(b);
  check();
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

const CAPTCHA_NEEDED: SiteSignInResult = {
  outcome: "captchaNeeded",
  why: "the site shows a CAPTCHA",
};

/** Whether a CAPTCHA waits on the page: one that may pass by itself (Cloudflare's often does) is given `CAPTCHA_SELF_MS` first. */
const isCaptchaWaiting = async (
  b: SiteBrowser,
  isPuzzleOnly = false
): Promise<boolean> => {
  const until = clock().getTime() + CAPTCHA_SELF_MS;
  for (;;) {
    const captcha = await findCaptcha(b);
    if (captcha === undefined || (isPuzzleOnly && !captcha.isPuzzle)) {
      return false;
    }
    if (captcha.isPuzzle || clock().getTime() >= until) {
      return true;
    }
    await sleep(POLL_MS);
  }
};

/** Exact account token check after trimming outer punctuation only (never substring matching). */
export const isAccountTokenInText = (
  text: string,
  account: string
): boolean => {
  const name = account.trim().toLowerCase();
  if (name === "") {
    return true;
  }
  return text
    .toLowerCase()
    .split(/\s+/u)
    .some(
      (token): boolean =>
        token === name || token.replaceAll(/^[("“]+|[)"”!,.;]+$/gu, "") === name
    );
};

// A form disappearing is also how sites show lockouts. Require a visible session control
// and, when supplied, the exact account. Never use a URL change, cookie or page title alone.
export function confirmedSession(
  page: Pick<
    Awaited<ReturnType<typeof readNow>>,
    "ready" | "text" | "elements" | "links"
  >,
  account: string | undefined
): SiteSignInResult {
  const matches =
    account === undefined || isAccountTokenInText(page.text, account);
  const control =
    page.links.some(({ href }) =>
      /\/(?:log|sign)[_-]?out\/?$/iu.test(new URL(href).pathname)
    ) ||
    page.elements?.some(
      ({ tag, role, label, disabled }) =>
        disabled !== true &&
        (tag === "button" ||
          tag === "a" ||
          role === "button" ||
          role === "menuitem") &&
        /^(?:log ?out|sign ?out|déconnexion|se déconnecter)$/iu.test(label)
    );
  return page.ready && matches && control === true
    ? { outcome: "signedIn", why: "the site shows an active session" }
    : {
        outcome: "unknown",
        why: "The form was submitted, but Life couldn’t confirm the account. Check the site before trying again.",
      };
}

// A menu button can submit a form or run arbitrary site code. Never click it
// to prove a sign-in. Ask only when the page itself shows the expected account.
const confirmSessionOnOrigin = async (
  b: SiteBrowser,
  origin: string,
  account: string | undefined,
  expectedUrl: string
): Promise<SiteSignInResult> => {
  const shown = await readNow({ ...b, origin }, true);
  if (shown.url !== expectedUrl) {
    return {
      outcome: "unknown",
      why: "the page changed while checking the account",
    };
  }
  const direct = confirmedSession(shown, account);
  if (
    direct.outcome === "signedIn" ||
    !shown.ready ||
    account === undefined ||
    account.trim() === "" ||
    !isAccountTokenInText(shown.text, account) ||
    shown.elements?.some(
      (e) =>
        e.disabled !== true &&
        (e.tag === "button" || e.role === "button") &&
        /^(?:my account|account|account menu|profile|profile menu|mon compte|profil)$/iu.test(
          e.label.trim()
        )
    ) !== true
  )
    return direct;
  return {
    approval: {
      kind: "uncertainAccount",
      targetHost: new URL(origin).host,
      targetOrigin: origin,
    },
    outcome: "approvalNeeded",
    why: "The page shows the account and its menu. Confirm before sharing this session.",
  };
};

/** What the page shows once it settles after a submit. */
const settleOutcome = async (
  b: SiteBrowser,
  origin: string,
  answered: Answered,
  account: string | undefined
): Promise<SiteSignInResult> => {
  const state = await readSettledPage(
    b,
    clock().getTime() + SETTLE_MS,
    answered
  );
  // Read before what would hide it: a check page often answers with an error status. The form shown again with its checkbox
  // unticked is a refused sign-in, not a CAPTCHA to solve: only an open puzzle waits there.
  if (
    state?.ready === true &&
    originOf(state.url) === origin &&
    (await isCaptchaWaiting(b, state.password))
  ) {
    return CAPTCHA_NEEDED;
  }
  const pendingRedirect = b.guard.pendingRedirectOrigin;
  if (
    pendingRedirect !== undefined &&
    pendingRedirect.startsWith("https://") &&
    pendingRedirect !== origin &&
    b.guard.blockedHost === new URL(pendingRedirect).host
  ) {
    const targetHost = new URL(pendingRedirect).host;
    return {
      approval: {
        kind: "redirect",
        targetHost,
        targetOrigin: pendingRedirect,
      },
      outcome: "approvalNeeded",
      why: `The site tried to open ${targetHost}. Allow once to check whether you're signed in without sending your password there.`,
    };
  }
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
    const targetOrigin = originOf(state.url);
    if (targetOrigin.startsWith("https://")) {
      const targetHost = new URL(state.url).host;
      return {
        approval: {
          kind: "redirect",
          targetHost,
          targetOrigin,
        },
        outcome: "approvalNeeded",
        why: `The site moved to ${targetHost}. Allow once to check whether you're signed in without sending your password there.`,
      };
    }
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
  return await confirmSessionOnOrigin(b, origin, account, state.url);
};

/** Opens `url` and waits for its page to load. */
const open = async (b: SiteBrowser, url: string): Promise<void> => {
  const { errorText } = Navigated.parse(
    await b.send("Page.navigate", { url }, b.session)
  );
  if (errorText !== undefined) {
    throw new Error(`the site did not open: ${errorText}`);
  }
  await readSettledPage(b, clock().getTime() + SETTLE_MS);
};

/** Puts the cursor back in the filled password field, and says whether his password is still in it. */
const FOCUS_FILLED = `((origin) => { const e = document.querySelector('[data-life-fill="password"]'); if (location.origin !== origin || !(e instanceof HTMLInputElement) || e.value === "") return false; e.focus(); return document.activeElement === e; })`;

/** One sign-in on `origin`, gone on with after each CAPTCHA he solves; it alone holds the password, until its one Enter. */
const attemptOf = (
  b: SiteBrowser,
  origin: string,
  account: string | undefined,
  given: string,
  check: () => void
): {
  resume: () => Promise<SiteSignInResult>;
  start: () => Promise<SiteSignInResult>;
} => {
  let password: string | undefined = given;
  let step: "filled" | "sent" | "toFill" = "toFill";
  const submit = async (): Promise<SiteSignInResult> => {
    step = "sent";
    password = undefined;
    await pressEnter(b, check);
    return await settleOutcome(b, origin, afterPassword, account);
  };
  /** Fills the account (its own step first when the site asks for it alone) and the password, then submits. */
  const start = async (): Promise<SiteSignInResult> => {
    if (await isCaptchaWaiting(b)) {
      return CAPTCHA_NEEDED;
    }
    let state = await readPage(b);
    if (!state.password && state.user && account !== undefined) {
      await typeInto(b, origin, "user", account, check);
      await pressEnter(b, check);
      state =
        (await readSettledPage(
          b,
          clock().getTime() + SETTLE_MS,
          afterAccount
        )) ?? state;
      if (await isCaptchaWaiting(b)) {
        return CAPTCHA_NEEDED;
      }
    }
    if (!state.password || password === undefined) {
      return { outcome: "unknown", why: "the site shows no password field" };
    }
    if (state.user && account !== undefined) {
      await typeInto(b, origin, "user", account, check);
    }
    await typeInto(b, origin, "password", password, check);
    step = "filled";
    // Some sites show one only as the form is filled: it needs a moment to load.
    await sleep(POLL_MS);
    return (await isCaptchaWaiting(b)) ? CAPTCHA_NEEDED : await submit();
  };
  /** Goes on once a CAPTCHA passed. Many sites submit by themselves then, so the page settles before Life does anything. */
  const resume = async (): Promise<SiteSignInResult> => {
    if (step === "sent") {
      return await settleOutcome(b, origin, afterPassword, account);
    }
    const state = await readSettledPage(b, clock().getTime() + SETTLE_MS);
    if (state !== undefined && originOf(state.url) !== origin) {
      return {
        outcome: "unknown",
        why: `the page moved to ${new URL(state.url).host}`,
      };
    }
    if (step === "toFill") {
      return await start();
    }
    if (state?.same !== true || !state.password) {
      step = "sent";
      password = undefined;
      return await settleOutcome(b, origin, afterPassword, account);
    }
    if (b.guard.hasOwnSubmit) {
      return {
        outcome: "unknown",
        why: "the site may have sent the sign-in already, so Life did not send it twice",
      };
    }
    const { result } = Focused.parse(
      await b.send(
        "Runtime.evaluate",
        {
          expression: `${FOCUS_FILLED}(${JSON.stringify(origin)})`,
          returnByValue: true,
        },
        b.session
      )
    );
    return result.value
      ? await submit()
      : { outcome: "failed", why: "the site emptied its sign-in form" };
  };
  return { resume, start };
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
const signInOnSite = async ({
  account,
  onBrowserLaunched,
  onClosed = (): void => undefined,
  password,
  sessionMs = SESSION_MS,
  url,
  ...browser
}: SiteSignIn): Promise<SiteSignInResult & { session?: SiteSession }> => {
  if (new URL(url).protocol !== HTTPS) {
    throw new Error("a sign-in goes only to an https site");
  }
  const origin = originOf(url);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const b = await launchSiteBrowser(origin, {
    ...browser,
    allowsCaptcha: true,
    onClosed: (): void => {
      clearTimeout(deadline);
      onClosed();
    },
  });
  onBrowserLaunched?.(b.close);
  // An open signed-in browser is short-lived (30 minutes at most), its profile kept or not.
  deadline = setTimeout((): void => {
    b.close().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "site-sign-in.close" });
    });
  }, sessionMs);
  try {
    const check = (): void => {
      if (browser.shouldAbort?.() === true)
        throw new Error("sign-in cancelled");
    };
    check();
    await open(b, url);
    const landed = await readPage(b);
    if (originOf(landed.url) !== origin) {
      await b.close();
      return {
        outcome: "unknown",
        why: "the site sent the browser elsewhere before signing in",
      };
    }
    let isAfterCode = false;
    const attempt = attemptOf(b, origin, account, password, check);
    /**
     * Holds the page for him when a CAPTCHA waits: a phone's shape, and what it does from here is the CAPTCHA's answer.
     * Signed in, the browser is a worker's: the CAPTCHA companies' frames and posts are refused again, as his yes covers the sign-in alone.
     */
    const hold = async (
      result: SiteSignInResult
    ): Promise<SiteSignInResult> => {
      if (result.outcome === "captchaNeeded") {
        await shapeForCaptcha(b);
        await markBefore(b);
      } else if (
        result.outcome === "signedIn" ||
        result.outcome === "approvalNeeded"
      ) {
        b.guard.allowsCaptcha = false;
      }
      return result;
    };
    const result = await hold(await attempt.start());
    if (result.outcome === "failed" || result.outcome === "unknown") {
      await b.close();
      return result;
    }
    const handleCaptcha: SiteSession["handleCaptcha"] = async (action) => {
      if (b.isClosed()) {
        return { outcome: "unknown", why: "the sign-in browser closed" };
      }
      try {
        const { applied, view } = await lookAtCaptchaView(
          b,
          action,
          b.isClosed
        );
        if (view !== undefined) {
          return {
            ...CAPTCHA_NEEDED,
            ...(applied === undefined ? {} : { applied }),
            view,
          };
        }
        await unshapeForCaptcha(b);
        const settled = await hold(
          isAfterCode
            ? await settleOutcome(b, origin, afterCode, account)
            : await attempt.resume()
        );
        return {
          ...settled,
          ...(applied === undefined ? {} : { applied }),
        };
      } catch {
        // Its words could name what he typed, and nothing here holds it any more to hide it.
        await b.close();
        return {
          outcome: "unknown",
          why: "the sign-in could not go on after the CAPTCHA",
        };
      }
    };
    const enterCode = async (code: string): Promise<SiteSignInResult> => {
      if (b.isClosed()) {
        return { outcome: "unknown", why: "the sign-in browser closed" };
      }
      try {
        await typeInto(b, origin, "code", code, check);
        await pressEnter(b, check);
        isAfterCode = true;
        return await hold(await settleOutcome(b, origin, afterCode, account));
      } catch (error: unknown) {
        await b.close();
        return { outcome: "unknown", why: wordsOf(error, code) };
      }
    };
    let activeOrigin = origin;
    const page: SignedInPage = {
      isClosed: b.isClosed,
      get origin(): string {
        return activeOrigin;
      },
      send: b.send,
      session: b.session,
      watchRedirect: b.watchRedirect,
    };
    const currentOrigin = async (): Promise<string> => {
      if (b.isClosed()) {
        throw new Error("the sign-in browser closed");
      }
      return originOf((await readPage(b)).url);
    };
    const approveRedirect = async (
      targetOrigin: string
    ): Promise<SiteSignInResult> => {
      if (b.isClosed()) {
        return { outcome: "unknown", why: "the sign-in browser closed" };
      }
      if (
        !URL.canParse(targetOrigin) ||
        new URL(targetOrigin).protocol !== HTTPS ||
        originOf(targetOrigin) !== targetOrigin
      ) {
        await b.close();
        return {
          outcome: "unknown",
          why: "the approved origin is not a valid https origin",
        };
      }
      b.guard.approvedGetOrigin = targetOrigin;
      b.guard.pendingRedirectOrigin = undefined;
      b.guard.blockedHost = undefined;
      try {
        await open(b, targetOrigin);
        const landed = await readPage(b);
        if (originOf(landed.url) !== targetOrigin) {
          await b.close();
          return {
            outcome: "unknown",
            why: "the site left the approved origin",
          };
        }
        const checked = await confirmSessionOnOrigin(
          b,
          targetOrigin,
          account,
          landed.url
        );
        if (checked.outcome === "signedIn") {
          activeOrigin = targetOrigin;
          b.guard.allowsCaptcha = false;
          return checked;
        }
        await b.close();
        return {
          outcome: "unknown",
          why: "The approved site did not confirm the account.",
        };
      } catch (error: unknown) {
        await b.close();
        return { outcome: "unknown", why: wordsOf(error, "") };
      } finally {
        b.guard.approvedGetOrigin = undefined;
      }
    };
    return {
      ...result,
      session: {
        approveRedirect,
        confirmAccount: async () => {
          const state = await readPage(b);
          if (
            !state.ready ||
            state.password ||
            state.code ||
            originOf(state.url) !== origin
          )
            return false;
          const checked = await confirmSessionOnOrigin(
            b,
            origin,
            account,
            state.url
          );
          return (
            checked.outcome === "signedIn" ||
            checked.approval?.kind === "uncertainAccount"
          );
        },
        close: b.close,
        currentOrigin,
        enterCode,
        handleCaptcha,
        origin,
        page,
      },
    };
  } catch (error: unknown) {
    await b.close();
    return { outcome: "unknown", why: wordsOf(error, password) };
  }
};

export type {
  SiteSession,
  SiteSignInApproval,
  SiteSignInOtp,
  SiteSignInResult,
};
export { isCodeFieldNameOf, signInOnSite };

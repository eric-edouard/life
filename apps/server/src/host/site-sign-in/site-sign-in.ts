import { z } from "zod";

import { clock } from "../../core/clock";
import type { SignedInPage } from "./signed-in-page";
import type { SiteBrowser, SiteBrowserOptions } from "./site-browser";
import { launchSiteBrowser } from "./site-browser";

// A card's site sign-in (the Vault plan, "Sign-in"; his rulings D1 and D2 of 17 Dec 2026): Life's own browser, held to
// the card's exact HTTPS origin (`site-browser.ts`), opens the card's page and fills his account and password there
// alone: right before it types, the top frame must be on that origin and the focused element the field Life marked. Then
// it submits and reads what the page shows next: signed in, refused, a code asked, or unknown. The password crosses only
// the pipe: never a script's text, a log, an error or a record.
//
// Privacy: his account, password and one-use code go to the sign-in card's exact HTTPS origin alone, then the requests
// the browser makes there for the card's task (SECURITY.md, "What leaves the Mac"). Off: nothing goes unless he submits a
// card's sign-in form himself; he can answer any card with another option, and without Life's browser (`canSignInNow`) none is asked.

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

interface SiteSignIn extends Omit<SiteBrowserOptions, "onClosed"> {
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
  b: SiteBrowser,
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
const pressEnter = async (b: SiteBrowser): Promise<void> => {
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
  b: SiteBrowser,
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

/** Fills the account (its own step first when the site asks for it alone) and the password, then submits. */
const fillAndSubmit = async (
  b: SiteBrowser,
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
    onClosed: (): void => {
      clearTimeout(deadline);
      onClosed();
    },
  });
  onBrowserLaunched?.(b.close);
  // An open signed-in browser is short-lived (30 minutes at most), its profile kept or not.
  deadline = setTimeout((): void => {
    b.close().catch((): undefined => undefined);
  }, sessionMs);
  try {
    await open(b, url);
    const landed = await readPage(b);
    if (originOf(landed.url) !== origin) {
      await b.close();
      return {
        outcome: "unknown",
        why: "the site sent the browser elsewhere before signing in",
      };
    }
    const result =
      (await fillAndSubmit(b, origin, account, password)) ??
      (await settleOutcome(b, origin, afterPassword));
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
      watchRedirect: b.watchRedirect,
    };
    return { ...result, session: { close: b.close, enterCode, origin, page } };
  } catch (error: unknown) {
    await b.close();
    return { outcome: "unknown", why: wordsOf(error, password) };
  }
};

export type { SiteSession, SiteSignInResult };
export { isCodeFieldNameOf, signInOnSite };

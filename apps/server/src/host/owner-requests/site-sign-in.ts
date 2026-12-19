import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";

import { z } from "zod";

import { clock } from "../../core/clock";
import { CHROME } from "../../core/platform";
import type { Send, SignedInPage } from "./signed-in-page";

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
  /** Called once when the browser closes, on any path: its deadline, a failure or `close`. */
  onClosed?: () => void;
  password: string;
  /** How long the browser lives before it closes itself. */
  sessionMs?: number;
  url: string;
}

type Listen = (
  method: string,
  listener: (params: unknown, sessionId?: string) => void
) => void;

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

const CALL_MS = 15_000;
const KILL_MS = 3000;
const FIRST_ERROR_STATUS = 400;
const SETTLE_MS = 8000;
const POLL_MS = 400;
const SESSION_MS = 1_800_000;
const HTTPS = "https:";
const ENTER_KEY = 13;
const DEBUG_OUT_FD = 3;
const DEBUG_IN_FD = 4;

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

const Message = z.object({
  error: z.object({ message: z.string() }).optional(),
  id: z.number().optional(),
  result: z.unknown().optional(),
});
type Message = z.infer<typeof Message>;
const Evaluated = z.object({ result: z.object({ value: PageState }) });
const NodeId = z.object({ nodeId: z.number() });
const DocumentRoot = z.object({ root: NodeId });
const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
const Attached = z.object({ sessionId: z.string() });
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
const Event = z.object({
  method: z.string(),
  params: z.unknown(),
  sessionId: z.string().optional(),
});

type FieldName = "code" | "password" | "user";

/** Chrome's frames in `buffer`, cut at each NUL, and what is left after the last. */
const framesOf = (
  buffer: Buffer,
  frames: string[] = []
): { frames: string[]; rest: Buffer } => {
  const at = buffer.indexOf(0);
  if (at === -1) {
    return { frames, rest: buffer };
  }
  return framesOf(buffer.subarray(at + 1), [
    ...frames,
    buffer.subarray(0, at).toString("utf8"),
  ]);
};

/** A frame read as JSON, or undefined when it is not: a bad frame is dropped, never thrown in the pipe's handler. */
const parsedOf = (frame: string): unknown => {
  try {
    return JSON.parse(frame);
  } catch {
    return undefined;
  }
};

/** Calls over the pipe `out`, each answered through `waiting` or refused after `CALL_MS`, refused at once when Chrome is gone. */
const senderOf = (
  out: Writable,
  waiting: Map<number, (m: Message) => void>,
  isGone: () => boolean
): Send => {
  let next = 0;
  return (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      if (isGone()) {
        reject(new Error("Chrome closed"));
        return;
      }
      next += 1;
      const id = next;
      const timer = setTimeout((): void => {
        waiting.delete(id);
        reject(new Error(`${method} timed out`));
      }, CALL_MS);
      waiting.set(id, (m: Message): void => {
        clearTimeout(timer);
        if (m.error) {
          reject(new Error(`${method}: ${m.error.message}`));
        } else {
          resolve(m.result ?? {});
        }
      });
      const session = sessionId === undefined ? {} : { sessionId };
      out.write(`${JSON.stringify({ id, method, params, ...session })}\0`);
    });
};

/** One CDP connection over Chrome's pipe: calls (each bounded) and events, refused once Chrome is gone. */
const pipeOf = (
  proc: ChildProcess,
  isGone: () => boolean
): { listen: Listen; send: Send } => {
  const out = proc.stdio[DEBUG_OUT_FD];
  const inp = proc.stdio[DEBUG_IN_FD];
  if (!(out instanceof Writable && inp instanceof Readable)) {
    throw new Error("Chrome's pipe did not open");
  }
  let rest: Buffer = Buffer.alloc(0);
  const waiting = new Map<number, (m: Message) => void>();
  const listeners = new Map<
    string,
    (params: unknown, sessionId?: string) => void
  >();
  const closeAll = (): void => {
    for (const settle of waiting.values()) {
      settle({ error: { message: "Chrome closed" } });
    }
    waiting.clear();
  };
  const take = (frame: string): void => {
    const raw = parsedOf(frame);
    const event = Event.safeParse(raw);
    if (event.success) {
      try {
        listeners.get(event.data.method)?.(
          event.data.params,
          event.data.sessionId
        );
      } catch {
        // A listener never throws into the pipe's handler.
      }
      return;
    }
    const m = Message.safeParse(raw);
    const id = m.success ? m.data.id : undefined;
    if (m.success && id !== undefined) {
      waiting.get(id)?.(m.data);
      waiting.delete(id);
    }
  };
  inp.on("data", (chunk: Buffer): void => {
    const { frames, rest: left } = framesOf(Buffer.concat([rest, chunk]));
    rest = left;
    for (const frame of frames) {
      take(frame);
    }
  });
  inp.on("error", closeAll);
  out.on("error", closeAll);
  proc.on("exit", closeAll);
  proc.on("error", closeAll);
  const send = senderOf(out, waiting, isGone);
  const listen: Listen = (
    method: string,
    listener: (params: unknown, sessionId?: string) => void
  ): void => {
    listeners.set(method, listener);
  };
  return { listen, send };
};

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
  return readSettledPage(b, until, answered, key);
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

/** Attaches to Chrome's one page over its pipe: its session and its main frame's id. */
const attach = async (
  send: Send
): Promise<{ frameId: string; sessionId: string }> => {
  const { targetInfos } = Targets.parse(await send("Target.getTargets", {}));
  const page = targetInfos.find(
    (t: { type: string }): boolean => t.type === "page"
  );
  if (!page) {
    throw new Error("Chrome opened no page");
  }
  const { sessionId } = Attached.parse(
    await send("Target.attachToTarget", {
      flatten: true,
      targetId: page.targetId,
    })
  );
  await send("Page.enable", {}, sessionId);
  return { frameId: page.targetId, sessionId };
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
  chromeArgs: readonly string[]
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
      env: Object.fromEntries([
        ["HOME", homedir()],
        ["TMPDIR", tmpdir()],
      ]),
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    }
  );

/**
 * Starts Chrome in a fresh profile on the pipe, with none of Life's environment, attaches to its one page and guards its
 * origin. `close` stops Chrome (killed outright when it lingers), then deletes the profile, once.
 */
const launch = async (
  chromeArgs: readonly string[],
  origin: string,
  onClosed: () => void
): Promise<Browser> => {
  if (CHROME === undefined || !(await isThere(CHROME))) {
    throw new Error("Chrome is not on this Mac");
  }
  const profile = await mkdtemp(join(tmpdir(), "life-sign-in-"));
  let isGone = false;
  let closing: Promise<void> | undefined;
  let proc: ChildProcess | undefined;
  let exited: Promise<void> = Promise.resolve();
  const close = (): Promise<void> => {
    closing ??= (async (): Promise<void> => {
      isGone = true;
      proc?.kill();
      if (!(await hasExitedWithin(exited, KILL_MS))) {
        proc?.kill("SIGKILL");
        await hasExitedWithin(exited, KILL_MS);
      }
      await rm(profile, { force: true, recursive: true });
      onClosed();
    })();
    return closing;
  };
  try {
    proc = spawnChrome(CHROME, profile, chromeArgs);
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
    const { frameId, sessionId } = await attach(send);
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
const signInOnSite = async ({
  account,
  chromeArgs = [],
  onClosed = (): void => undefined,
  password,
  sessionMs = SESSION_MS,
  url,
}: SiteSignIn): Promise<SiteSignInResult & { session?: SiteSession }> => {
  if (new URL(url).protocol !== HTTPS) {
    throw new Error("a sign-in goes only to an https site");
  }
  const origin = originOf(url);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const b = await launch(chromeArgs, origin, (): void => {
    clearTimeout(deadline);
    onClosed();
  });
  deadline = setTimeout((): void => {
    b.close().catch((): undefined => undefined);
  }, sessionMs);
  try {
    await open(b, url);
    if (originOf((await readPage(b)).url) !== origin) {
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
    };
    return { ...result, session: { close: b.close, enterCode, origin, page } };
  } catch (error: unknown) {
    await b.close();
    return { outcome: "unknown", why: wordsOf(error, password) };
  }
};

export type { SiteSession, SiteSignInResult };
export { isCodeFieldNameOf, signInOnSite };

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { chromeEnvOf, findLifeBrowser } from "../../core/chrome";
import { clock, DAY, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { verifyLifeBrowser } from "../platform/browser-binary";
import type { Listen, Send } from "../platform/browser-pipe";
import { attachToPage, pipeOf } from "../platform/browser-pipe";
import { isCaptchaUrl } from "../platform/browser-view";
import { makeThrowawayProfile } from "../platform/throwaway-profile";

// The browser Life signs in with and reads his kept sign-ins in: Life's own, invisible, on a pipe
// (`--remote-debugging-pipe`), never a port, so no other process can attach, held to one exact HTTPS origin. The browser
// itself refuses, at the network and for every target (the page, a popup, a frame, a worker), any HTTP request but an
// https GET to another origin, and any page load of another origin for its whole life (a form's `action`, a redirect, a
// downgrade to http, a frame, a popup). One exception, on a card's sign-in alone (`allowsCaptcha`): the CAPTCHA companies
// Life knows (`browser-view.ts`) load their widget in a frame of the page and answer it. A WebSocket is outside that guard: only the site's own scripts open one, and
// those could as well forward his login from the site's own server. It gets none of Life's environment. A fresh profile
// is deleted once it stopped, on every path; a kept one (`BrowserProfileStore`) stays, its cookies written first.

/** Where the browser stands on the card's origin: what it refused to send elsewhere, and the main page's last status. */
interface Guard {
  mainFrame?: string;
  /** A CAPTCHA company's widget may load in a frame of the page and answer its own requests. */
  allowsCaptcha: boolean;
  /** The next page load is answered blank by Life (`answerNextPageBlank`). */
  answersBlank?: boolean;
  /** One-attempt owner-approved HTTPS origin for a top-level GET navigation only (never non-GET/credentials). */
  approvedGetOrigin?: string;
  /** Since the last submit, the first host a form, a page or a redirect was refused on (a form's `action`, a navigation, a popup, a redirect); never a third-party frame. */
  blockedHost?: string;
  /** Since the last submit, the site sent a request of its own that isn't a GET. */
  hasOwnSubmit: boolean;
  /** Since the last submit, a top-level HTTPS GET redirect to another origin was refused (candidate for explicit one-attempt approval). */
  pendingRedirectOrigin?: string;
  /** A file of the site being fetched: the requests its redirects made, and where one left the site. */
  saving?: { elsewhere?: string; requests: Set<string>; url: string };
  /** Since the last submit, the first host a script's request that isn't a GET was refused on: the sign-in's own only when the site sent nothing of its own (`hasOwnSubmit`). */
  scriptBlockedHost?: string;
  /** The main page's last HTTP status, read after each submit. */
  status?: number;
  /** The frame ids of the browser's pages, the main one and any popup: a page load there is the page's own. */
  topFrames: Set<string>;
}

export interface SiteBrowser {
  /** Answers the next page of the site with a blank one of Life's, the site never asked. */
  answerNextPageBlank: () => Promise<void>;
  close: () => Promise<void>;
  guard: Guard;
  isClosed: () => boolean;
  send: Send;
  session: string;
  /** Watches for `url` redirecting off the site: that hop is refused, and the answer names its address. */
  watchRedirect: (url: string) => () => string | undefined;
}

const KILL_MS = 3000;
/** How long the cookies of a kept profile may take to be written before its browser closes all the same. */
const DATE_COOKIES_MS = 4000;
/** Chrome's words for a paused request its page has since dropped. */
const REQUEST_GONE = "Invalid InterceptionId";
/** The longest a browser keeps any cookie. */
const KEPT_COOKIE_MS = 400 * DAY;
const PROFILE_CLEANUP_MS = 10 * SECOND;
const PROFILE_CLEANUP_RETRY_MS = 250;
const RETRYABLE_RM_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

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
/** What each cookie carries besides what Life reads or changes, handed back as it was. */
const Cookies = z.object({
  cookies: z.array(
    z.looseObject({
      domain: z.string(),
      expires: z.unknown(),
      path: z.string(),
      session: z.boolean(),
      size: z.unknown(),
    })
  ),
});

/** The exact origin of `url`, or undefined when it is no URL: a request Life can't read is refused. */
const originOrNoneOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

const isGetOf = (request: z.infer<typeof Paused>): boolean =>
  ["GET", "HEAD"].includes(request.request.method);

/**
 * Whether `request` is a CAPTCHA company's widget at work: its page by GET alone, so no form posts there, in a frame
 * Chrome names that is no page's top; any request of its own that loads no page.
 */
const isCaptchaOf = (
  request: z.infer<typeof Paused>,
  topFrames: ReadonlySet<string>
): boolean =>
  isCaptchaUrl(request.request.url) &&
  (request.resourceType !== "Document" ||
    (isGetOf(request) &&
      request.frameId !== undefined &&
      !topFrames.has(request.frameId)));

/** Whether the browser may send `request` from the card's `origin`: anything there; elsewhere an https GET that loads no page, a one-attempt owner-approved top-level https GET, or a CAPTCHA's own when the guard allows one. */
export const isAllowedOf = (
  request: z.infer<typeof Paused>,
  origin: string,
  guard: Pick<
    Guard,
    "allowsCaptcha" | "approvedGetOrigin" | "mainFrame" | "topFrames"
  >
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
  const isApprovedTopGet =
    guard.approvedGetOrigin !== undefined &&
    at === guard.approvedGetOrigin &&
    at.startsWith("https://") &&
    isGetOf(request) &&
    request.resourceType === "Document" &&
    request.frameId !== undefined &&
    request.frameId === guard.mainFrame &&
    request.request.url === `${at}/`;
  return (
    isApprovedTopGet ||
    (at?.startsWith("https://") === true &&
      isGetOf(request) &&
      request.resourceType !== "Document") ||
    (guard.allowsCaptcha && isCaptchaOf(request, guard.topFrames))
  );
};

/** Whether `request`, let through, may be the site's own submit: not a GET, a beacon, nor what Cloudflare sends from the site's own address. */
export const isOwnSubmitOf = (
  request: z.infer<typeof Paused>,
  origin: string
): boolean => {
  const { url } = request.request;
  return (
    !isGetOf(request) &&
    request.resourceType !== "Ping" &&
    originOrNoneOf(url) === origin &&
    !new URL(url).pathname.startsWith("/cdn-cgi/")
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
  isAllowed: boolean,
  origin: string
): void => {
  const isGet = isGetOf(request);
  const isTopPage =
    request.resourceType === "Document" &&
    request.frameId !== undefined &&
    guard.topFrames.has(request.frameId);
  if (isAllowed) {
    guard.hasOwnSubmit ||= isOwnSubmitOf(request, origin);
    return;
  }
  const host = hostWordsOf(request.request.url);
  const targetOrigin = originOrNoneOf(request.request.url);
  const isPageOrForm =
    request.resourceType === "Document" && (!isGet || isTopPage);
  if (isPageOrForm || (request.redirectedRequestId !== undefined && !isGet)) {
    if (
      isGet &&
      isTopPage &&
      request.frameId === guard.mainFrame &&
      request.redirectedRequestId !== undefined &&
      targetOrigin?.startsWith("https://") === true &&
      guard.blockedHost === undefined
    ) {
      guard.pendingRedirectOrigin ??= targetOrigin;
    } else if (!isGet) {
      guard.pendingRedirectOrigin = undefined;
    }
    guard.blockedHost ??= host;
  } else if (!isGet || request.resourceType === "Document") {
    guard.scriptBlockedHost ??= host;
  }
};

/** Whether `request` is the watched file leaving the site by a redirect: Life fetches it there itself, the browser never. */
const isFileLeaving = (
  { saving }: Guard,
  { redirectedRequestId, request, requestId }: z.infer<typeof Paused>,
  origin: string
): boolean => {
  if (
    saving === undefined ||
    !(redirectedRequestId === undefined
      ? request.url === saving.url
      : saving.requests.has(redirectedRequestId))
  ) {
    return false;
  }
  saving.requests.add(requestId);
  if (originOrNoneOf(request.url) === origin) {
    return false;
  }
  saving.elsewhere ??= request.url;
  return true;
};

/** The host a refused request named, in words. */
const hostWordsOf = (url: string): string =>
  URL.canParse(url) && new URL(url).host !== ""
    ? new URL(url).host
    : "another site";

/** Turns on the origin guard and the main page's status for `b`'s page: every request is paused, checked, then let go or refused. */
const guardOrigin = async (
  b: SiteBrowser,
  listen: Listen,
  origin: string,
  frameId: string
): Promise<void> => {
  /** A paused request Life could not answer would hang its page: logged, unless the browser closed or dropped it first. */
  const noteUnanswered = (error: unknown): void => {
    if (!b.isClosed() && !errorOf(error).error.includes(REQUEST_GONE)) {
      log("run.error", { ...errorOf(error), step: "site-browser.request" });
    }
  };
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
        ).catch(noteUnanswered);
      }
      return;
    }
    const { requestId } = paused.data;
    const isAllowed =
      !isFileLeaving(b.guard, paused.data, origin) &&
      isAllowedOf(paused.data, origin, b.guard);
    if (
      isAllowed &&
      paused.data.resourceType === "Document" &&
      paused.data.frameId === frameId
    ) {
      b.guard.approvedGetOrigin = undefined;
    }
    noteRequest(b.guard, paused.data, isAllowed, origin);
    if (
      isAllowed &&
      b.guard.answersBlank === true &&
      paused.data.resourceType === "Document" &&
      originOrNoneOf(paused.data.request.url) === origin
    ) {
      b.guard.answersBlank = false;
      b.send(
        "Fetch.fulfillRequest",
        {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "text/html" }],
        },
        sessionId
      ).catch(noteUnanswered);
      return;
    }
    b.send(
      isAllowed ? "Fetch.continueRequest" : "Fetch.failRequest",
      isAllowed ? { requestId } : { errorReason: "BlockedByClient", requestId },
      sessionId
    ).catch(noteUnanswered);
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
  b.guard.mainFrame = frameId;
  b.guard.topFrames.add(frameId);
  await b.send("Target.setDiscoverTargets", { discover: true });
  await b.send("Network.enable", {}, b.session);
  await b.send("Fetch.enable", {
    patterns: [{ requestStage: "Request", urlPattern: "*" }],
  });
};

/**
 * Gives the site's session cookies a date, so a kept sign-in survives its browser closing: most sites hold a sign-in in a
 * cookie the browser forgets at its end. A date the site set is never changed, and no other site's cookie is touched.
 */
const dateSessionCookies = async (
  send: Send,
  origin: string
): Promise<void> => {
  const { hostname } = new URL(origin);
  const { cookies } = Cookies.parse(await send("Storage.getCookies", {}));
  const expires = (clock().getTime() + KEPT_COOKIE_MS) / SECOND;
  for (const cookie of cookies) {
    const { domain, expires: _never, session, size: _size, ...kept } = cookie;
    const host = domain.replace(/^\./u, "");
    if (!session || (hostname !== host && !hostname.endsWith(`.${host}`))) {
      continue;
    }
    // A cookie of one host alone takes no `domain`: naming it would send it to the host's subdomains too.
    await send("Storage.setCookies", {
      cookies: [
        {
          ...kept,
          ...(domain.startsWith(".") ? { domain } : {}),
          expires,
          url: `https://${host}${cookie.path}`,
        },
      ],
    });
  }
};

/** Resolves once `done` did, or false after `ms`. */
const isDoneWithin = (done: Promise<void>, ms: number): Promise<boolean> =>
  Promise.race([
    done.then((): boolean => true),
    delay(ms, false, { ref: false }),
  ]);

/** Life's browser, headless on its pipe in `profile`, with none of Life's environment: only what it needs to start. */
const spawnBrowser = (
  path: string,
  profile: string,
  browserArgs: readonly string[]
): ChildProcess =>
  spawn(
    path,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      // macOS would stop at a Keychain prompt no one sees: the profile's folder is what keeps its cookies (`SECURITY.md`).
      "--use-mock-keychain",
      ...browserArgs,
      "about:blank",
    ],
    {
      env: chromeEnvOf(),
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
 * Deletes a fresh profile, retrying briefly on Windows file-lock errors (`EBUSY`/`EPERM`/`ENOTEMPTY`) after the browser
 * exits. Logs on exhaustion or non-retryable failure and always calls `onClosed`.
 */
export const cleanupProfileAndNotify = async (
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
  const wait =
    options.wait ?? ((ms: number): Promise<void> => delay(ms, undefined));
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

/** How a site browser starts. */
export interface SiteBrowserOptions {
  /** A card's sign-in alone: a CAPTCHA's widget may load (`Guard.allowsCaptcha`). */
  allowsCaptcha?: boolean | undefined;
  /** Extra switches, for tests (a self-signed test site). */
  browserArgs?: readonly string[] | undefined;
  /** Another browser than Life's installed one, for tests; its signature is checked all the same. */
  browserPath?: string | undefined;
  /** Called once when the browser closed, on any path. */
  onClosed?: (() => void) | undefined;
  /** A kept profile's folder, leased from `BrowserProfileStore`: its cookies are written and it stays. None: a fresh one, deleted after. */
  profileDir?: string | undefined;
  /** Checked right before the browser starts, so a sign-out during the signature's check never starts one. */
  shouldAbort?: (() => boolean) | undefined;
}

/** The browsers open now, closed before the gateway restarts so that a kept sign-in is written. */
const openBrowsers = new Set<SiteBrowser>();

/** Closes every open site browser. */
export const closeSiteBrowsers = async (): Promise<void> => {
  await Promise.all([...openBrowsers].map((b) => b.close()));
};

/**
 * Starts Life's browser on the pipe, attaches to its one page and guards `origin`. `close` stops it (killed outright when
 * it lingers), once: a kept profile's session cookies are dated first, a fresh profile is deleted after.
 */
export const launchSiteBrowser = async (
  origin: string,
  {
    allowsCaptcha = false,
    browserArgs = [],
    browserPath = findLifeBrowser(),
    onClosed = (): void => undefined,
    profileDir,
    shouldAbort,
  }: SiteBrowserOptions
): Promise<SiteBrowser> => {
  if (browserPath === undefined) {
    throw new Error("Life's browser is missing on this computer");
  }
  await verifyLifeBrowser(browserPath);
  if (shouldAbort?.() === true) {
    throw new Error("sign-in session was revoked");
  }
  const profile = profileDir ?? makeThrowawayProfile("signin");
  let isGone = false;
  let closing: Promise<void> | undefined;
  let proc: ChildProcess | undefined;
  let exited: Promise<void> = Promise.resolve();
  let opened: SiteBrowser | undefined;
  /** Writes a kept profile's sign-in and lets the browser end by itself; false when it must be stopped. */
  const hasEndedKept = async (send: Send): Promise<boolean> => {
    try {
      if (
        !(await isDoneWithin(dateSessionCookies(send, origin), DATE_COOKIES_MS))
      ) {
        throw new Error("the sign-in's cookies took too long to write");
      }
    } catch (error: unknown) {
      log("run.error", { ...errorOf(error), step: "site-browser.keep" });
    }
    // It may end before it answers: its exit is the answer.
    const [, hasEnded] = await Promise.allSettled([
      send("Browser.close", {}, undefined, KILL_MS),
      isDoneWithin(exited, KILL_MS),
    ]);
    return hasEnded.status === "fulfilled" && hasEnded.value;
  };
  const close = (): Promise<void> => {
    closing ??= (async (): Promise<void> => {
      try {
        if (
          profileDir === undefined ||
          opened === undefined ||
          isGone ||
          !(await hasEndedKept(opened.send))
        ) {
          isGone = true;
          proc?.kill();
          if (!(await isDoneWithin(exited, KILL_MS))) {
            proc?.kill("SIGKILL");
            await isDoneWithin(exited, KILL_MS);
          }
        }
      } finally {
        if (opened !== undefined) {
          openBrowsers.delete(opened);
        }
        if (profileDir === undefined) {
          await cleanupProfileAndNotify(profile, onClosed);
        } else {
          onClosed();
        }
      }
    })();
    return closing;
  };
  try {
    proc = spawnBrowser(browserPath, profile, browserArgs);
    const started = proc;
    exited = new Promise<void>((resolve: () => void): void => {
      // A browser gone on its own closes the session too: its fresh profile deleted, its owner told.
      const gone = (): void => {
        isGone = true;
        resolve();
        close().catch((error: unknown): void => {
          log("run.error", { ...errorOf(error), step: "site-browser.close" });
        });
      };
      started.once("exit", gone);
      started.once("error", gone);
    });
    const { listen, send } = pipeOf(started, (): boolean => isGone);
    const { frameId, sessionId } = await attachToPage(send);
    const b: SiteBrowser = {
      answerNextPageBlank: async (): Promise<void> => {
        // A service worker of the site would answer before Life does.
        await send(
          "Network.setBypassServiceWorker",
          { bypass: true },
          sessionId
        );
        b.guard.answersBlank = true;
      },
      close,
      guard: { allowsCaptcha, hasOwnSubmit: false, topFrames: new Set() },
      isClosed: (): boolean => isGone || closing !== undefined,
      send,
      session: sessionId,
      watchRedirect: (url): (() => string | undefined) => {
        const at = new URL(url);
        at.hash = "";
        const saving: NonNullable<Guard["saving"]> = {
          requests: new Set(),
          url: at.href,
        };
        b.guard.saving = saving;
        return (): string | undefined => {
          delete b.guard.saving;
          return saving.elsewhere;
        };
      },
    };
    await guardOrigin(b, listen, origin, frameId);
    opened = b;
    openBrowsers.add(b);
    return b;
  } catch (error: unknown) {
    await close();
    throw error;
  }
};

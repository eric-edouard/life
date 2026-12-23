import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  chromeEnvOf,
  findSignInBrowser,
  NO_SIGN_IN_BROWSER,
  verifyChrome,
} from "../../core/chrome";
import type { SignInBrowser } from "../../core/chrome";
import { SECOND } from "../../core/clock";
import { held } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { sleepAbortable, untilAnswers } from "../../core/proc";
import { thrownErrorOf } from "../../core/thrown-error";
import type { MatrixCookieStep as CookieStep } from "../../sources/matrix/matrix-service";
import { attachToPage, pipeOf } from "../platform/browser-pipe";

// A sign-in browser for a bridge's cookie step (`bun life bridge link`): verified desktop Google Chrome (Edge
// on a PC without it) in a fresh profile of its own, driven over its own pipe (`host/platform/browser-pipe.ts`), sent to
// the step's page as the browser the bridge claims to be (`openingCalls`). He signs in as usual; Life reads what each
// field names (a cookie, a header or body of the page's own requests, local storage, the step's `extract_js`) and,
// once every required field has a value and the page reached `wait_for_url_pattern`, closes the window. The
// browser is stopped and its profile deleted on every path, Ctrl-C and his quitting it included; what a Life that crashed
// left goes at the next sign-in or the gateway's next start (`forgetLeftSignIns`).

export const hasSignInBrowser = () => findSignInBrowser() !== undefined;

const LEADING_DOT = /^\./;
const SIGN_IN_WAIT_MS = 10 * 60_000;
const PROFILE = "life-signin-";
/** In a profile, the pid of the Life that made it, read as a lock (`held`). */
const MADE_BY = "life.pid";
const CLOSED = "The sign-in window was closed before the sign-in finished";

type Field = NonNullable<CookieStep["fields"]>[number];
type Source = NonNullable<Field["sources"]>[number];

interface Request {
  body?: string;
  headers: Map<string, string>;
  url: string;
}

interface Seen {
  cookies: { domain: string; name: string; value: string }[];
  extracted: Record<string, string>;
  requests: Request[];
  storage: Record<string, string>;
}

const lower = (headers: unknown) =>
  new Map(
    Object.entries((headers ?? {}) as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ])
  );

const onDomain = (cookie: string, domain: string) => {
  const d = cookie.replace(LEADING_DOT, "");
  return d === domain || d.endsWith(`.${domain}`);
};

/** A field's value from one of its sources, out of what the page did so far. */
function sourceValue(s: Source, seen: Seen): string | undefined {
  if (s.type === "cookie") {
    const domain = s.cookie_domain?.replace(LEADING_DOT, "");
    return seen.cookies.find(
      (c) => c.name === s.name && (!domain || onDomain(c.domain, domain))
    )?.value;
  }
  if (s.type === "local_storage") {
    return seen.storage[s.name];
  }
  if (s.type === "special") {
    return seen.extracted[s.name];
  }
  const pattern = s.request_url_regex
    ? new RegExp(s.request_url_regex)
    : undefined;
  for (const r of seen.requests.toReversed()) {
    if (pattern && !pattern.test(r.url)) {
      continue;
    }
    const value =
      s.type === "request_header"
        ? r.headers.get(s.name.toLowerCase())
        : bodyOf(r)[s.name];
    if (value) {
      return value;
    }
  }
  return undefined;
}

/** A request's JSON body, or nothing (none, not JSON, cut short). */
function bodyOf(r: Request): Record<string, string> {
  try {
    return JSON.parse(r.body?.startsWith("{") ? r.body : "{}");
  } catch {
    return {};
  }
}

/**
 * The page's first calls: as the browser the bridge claims to be (its user agent, and so no client hints to contradict
 * it: the site revokes cookies signed in by another browser), then to the step's page.
 */
export const openingCalls = (
  step: CookieStep
): [string, Record<string, unknown>][] => {
  const navigate: [string, Record<string, unknown>] = [
    "Page.navigate",
    { url: step.url ?? "about:blank" },
  ];
  return step.user_agent
    ? [
        ["Network.setUserAgentOverride", { userAgent: step.user_agent }],
        navigate,
      ]
    : [navigate];
};

/**
 * Deletes a profile whose browser was stopped. The browser's last processes let go of its files a moment after it, so it is
 * asked again for 10 s; what still can't go is logged and left to `forgetLeftSignIns`, never a sign-in's failure.
 */
async function deleteProfile(profile: string) {
  try {
    // First, so that a later look takes this profile for a left one.
    rmSync(join(profile, MADE_BY), { force: true });
    await untilAnswers(
      async () => {
        await rm(profile, { force: true, recursive: true });
        return true;
      },
      "The sign-in window's folder",
      10 * SECOND,
      250
    );
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "sign-in-browser.profile" });
  }
}

/** Deletes the profile of each sign-in whose Life is gone: its browser closed with Life's end of the pipe. Never throws. */
export async function forgetLeftSignIns(parent = tmpdir()): Promise<void> {
  try {
    const profiles = (await readdir(parent))
      .filter((name) => name.startsWith(PROFILE))
      .map((name) => join(parent, name))
      .filter((profile) => held(join(profile, MADE_BY)) === null);
    for (const profile of profiles) {
      await deleteProfile(profile);
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "sign-in-browser.left" });
  }
}

/** Stops the browser: asked first, killed when it is still there after 5 s. */
async function stop(browser: ChildProcess, exited: Promise<void>) {
  for (const how of ["SIGTERM", "SIGKILL"] as const) {
    browser.kill(how);
    const isGone = await Promise.race([
      exited.then(() => true),
      Bun.sleep(5 * SECOND).then(() => false),
    ]);
    if (isGone) {
      return;
    }
  }
}

/**
 * Opens `step.url` for him to sign in; resolves to each field's value once the required ones are there. His cancel, his
 * closing the window and 10 minutes each end it, whatever it waits for then.
 */
export async function signInWithChrome(
  step: CookieStep,
  signal: AbortSignal,
  options: {
    browser?: SignInBrowser;
    verify?: typeof verifyChrome;
    waitMs?: number;
  } = {}
): Promise<Map<string, string>> {
  const found = options.browser ?? findSignInBrowser();
  if (found === undefined) {
    throw new Error(NO_SIGN_IN_BROWSER);
  }
  // Beside the sign-in, never before it.
  void forgetLeftSignIns();
  await (options.verify ?? verifyChrome)(found.path, { name: found.name });
  signal.throwIfAborted();
  const over = new AbortController();
  const cancel = () => over.abort(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () => over.abort(new Error("not signed in within 10 minutes")),
    options.waitMs ?? SIGN_IN_WAIT_MS
  );
  const profile = mkdtempSync(join(tmpdir(), PROFILE));
  let browser: ChildProcess | undefined;
  let exited = Promise.resolve();
  try {
    writeFileSync(join(profile, MADE_BY), String(process.pid));
    const opened = spawn(
      found.path,
      [
        `--user-data-dir=${profile}`,
        "--remote-debugging-pipe",
        "--no-first-run",
        "--no-default-browser-check",
        // No browser account's sync in this profile.
        "--disable-sync",
        "--new-window",
        "about:blank",
      ],
      // None of Life's secrets: only what the browser needs to start. Never `windowsHide`: he must see this window.
      {
        env: chromeEnvOf(),
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      }
    );
    browser = opened;
    exited = new Promise((resolve) => {
      const gone = () => {
        over.abort(new Error(CLOSED));
        resolve();
      };
      opened.on("exit", gone);
      opened.on("error", gone);
    });
    return await Promise.race([
      new Promise<never>((_, reject) => {
        over.signal.addEventListener(
          "abort",
          () => reject(thrownErrorOf(over.signal.reason)),
          { once: true }
        );
      }),
      collect(step, opened, over),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    // Stopped first, then its profile deleted: a browser still closing writes its cookies back.
    if (browser) {
      await stop(browser, exited);
    }
    await deleteProfile(profile);
  }
}

/** What the window gives, polled every 2 s until the step is satisfied or the sign-in is `over`. */
async function collect(
  step: CookieStep,
  browser: ChildProcess,
  over: AbortController
) {
  const pipe = pipeOf(browser, () => over.signal.aborted);
  const { sessionId } = await untilAnswers(
    () => attachToPage(pipe.send),
    "The sign-in window",
    30 * SECOND,
    SECOND,
    over.signal
  );
  const send = async (
    method: string,
    params: Record<string, unknown> = {},
    callMs?: number
  ) =>
    (await pipe.send(method, params, sessionId, callMs)) as Record<
      string,
      unknown
    >;
  // His closing the window: the browser itself may run on.
  pipe.listen("Target.detachedFromTarget", () => {
    over.abort(new Error(CLOSED));
  });
  const requests = new Map<string, Request>();
  const extracted: Record<string, string> = {};
  const listen = (
    method: string,
    on: (id: string, p: Record<string, unknown>) => void
  ) => {
    pipe.listen(method, (params) => {
      const p = params as Record<string, unknown>;
      on(String(p.requestId), p);
    });
  };
  listen("Network.requestWillBeSent", (id, p) => {
    const r = p.request as {
      headers?: unknown;
      postData?: string;
      url: string;
    };
    // Its extra info (the headers really sent) may have come first: kept, over these.
    const known = requests.get(id)?.headers ?? new Map();
    requests.set(id, {
      body: r.postData,
      headers: new Map([...lower(r.headers), ...known]),
      url: r.url,
    });
  });
  listen("Network.requestWillBeSentExtraInfo", (id, p) => {
    // The headers the browser really sent, its cookies among them.
    const r = requests.get(id) ?? { headers: new Map(), url: "" };
    requests.set(id, {
      ...r,
      headers: new Map([...r.headers, ...lower(p.headers)]),
    });
  });
  await send("Network.enable");
  for (const [method, params] of openingCalls(step)) {
    // A slow site answers `Page.navigate` late: the sign-in's own limit holds.
    await send(method, params, SIGN_IN_WAIT_MS);
  }
  if (step.extract_js) {
    // It resolves once it finds its fields: in the background, while he signs in.
    send(
      "Runtime.evaluate",
      {
        awaitPromise: true,
        expression: step.extract_js,
        returnByValue: true,
      },
      SIGN_IN_WAIT_MS
    )
      .then((r) =>
        Object.assign(
          extracted,
          (r.result as { value?: Record<string, string> } | undefined)?.value ??
            {}
        )
      )
      .catch(() => undefined);
  }
  const fields = step.fields ?? [];
  const reached = step.wait_for_url_pattern
    ? new RegExp(step.wait_for_url_pattern)
    : undefined;
  for (;;) {
    const { cookies = [] } = (await send("Network.getAllCookies")) as {
      cookies?: Seen["cookies"];
    };
    // The page's address (a single-page site moves without navigating) and its local storage, read in it.
    const here = await send("Runtime.evaluate", {
      expression:
        "JSON.stringify({ storage: Object.assign({}, localStorage), url: location.href })",
      returnByValue: true,
    })
      .then((r) => {
        const raw = (r.result as { value?: unknown } | undefined)?.value;
        return JSON.parse(typeof raw === "string" ? raw : "{}") as {
          storage?: Record<string, string>;
          url?: string;
        };
      })
      .catch((): { storage?: Record<string, string>; url?: string } => ({}));
    const storage = here.storage ?? {};
    const url = here.url ?? "";
    const seen = {
      cookies,
      extracted,
      requests: [...requests.values()],
      storage,
    };
    const values = new Map(
      fields.flatMap((f) => {
        const v = (f.sources ?? [])
          .map((s) => sourceValue(s, seen))
          .find(Boolean);
        return v ? [[f.id, v] as const] : [];
      })
    );
    if (
      fields.every((f) => !f.required || values.has(f.id)) &&
      (!reached || reached.test(url))
    ) {
      return values;
    }
    await sleepAbortable(2000, over.signal);
  }
}

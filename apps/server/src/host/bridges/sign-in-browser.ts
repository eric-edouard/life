import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import type { MatrixCookieStep as CookieStep } from "../../sources/matrix/matrix-service";

// A sign-in browser for a bridge's cookie step (`bun life bridge link`): verified desktop Google Chrome (Edge
// on a PC without it) in a fresh profile of its own, its DevTools port picked by Chrome (`DevToolsActivePort`, so never another browser's), sent to
// the step's page as the browser the bridge claims to be (`openingCalls`). He signs in as usual; Life reads what each
// field names (a cookie, a header or body of the page's own requests, local storage, the step's `extract_js`) and,
// once every required field has a value and the page reached `wait_for_url_pattern`, closes the window. The
// browser is stopped and its profile deleted on every path, Ctrl-C and his quitting it included; what a Life that crashed
// left goes at the next sign-in or the gateway's next start (`forgetLeftSignIns`).

export const hasSignInBrowser = () => findSignInBrowser() !== undefined;

const LEADING_DOT = /^\./;
const SIGN_IN_WAIT_MS = 10 * 60_000;
const PROFILE = "life-signin-";
/** In a profile, the pid of the Life that made it and of its browser, each read as a lock (`held`). */
const MADE_BY = "life.pid";
const OPENED = "life-browser.pid";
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

/** A DevTools connection to one page: its calls (each refused once the page is gone), and the events it sends. */
function devtools(
  ws: WebSocket,
  on: (method: string, params: Record<string, unknown>) => void
) {
  let next = 0;
  const waiting = new Map<
    number,
    (r: { error?: { message: string }; result?: unknown }) => void
  >();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as {
      error?: { message: string };
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
    };
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method) {
      on(m.method, m.params ?? {});
    }
  });
  ws.addEventListener("close", () => {
    for (const settle of waiting.values()) {
      settle({ error: { message: CLOSED } });
    }
    waiting.clear();
  });
  return (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(CLOSED));
        return;
      }
      next += 1;
      waiting.set(next, (r) =>
        r.error
          ? reject(new Error(r.error.message))
          : resolve((r.result ?? {}) as Record<string, unknown>)
      );
      ws.send(JSON.stringify({ id: next, method, params }));
    });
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

/** Stops the browser and deletes the profile of each sign-in whose Life is gone. Never throws. */
export async function forgetLeftSignIns(parent = tmpdir()): Promise<void> {
  try {
    const profiles = (await readdir(parent))
      .filter((name) => name.startsWith(PROFILE))
      .map((name) => join(parent, name))
      .filter((profile) => held(join(profile, MADE_BY)) === null);
    for (const profile of profiles) {
      const browser = held(join(profile, OPENED));
      if (browser) {
        process.kill(Number(browser.pid), "SIGKILL");
      }
      await deleteProfile(profile);
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "sign-in-browser.left" });
  }
}

/** Stops the browser: asked first, killed when it is still there after 5 s. */
async function stop(browser: Bun.Subprocess) {
  for (const how of ["SIGTERM", "SIGKILL"] as const) {
    browser.kill(how);
    await Promise.race([browser.exited, Bun.sleep(5 * SECOND)]);
    if (browser.exitCode !== null || browser.signalCode !== null) {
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
  let browser: Bun.Subprocess | undefined;
  try {
    writeFileSync(join(profile, MADE_BY), String(process.pid));
    browser = Bun.spawn(
      [
        found.path,
        `--user-data-dir=${profile}`,
        "--remote-debugging-port=0",
        "--no-first-run",
        "--no-default-browser-check",
        // Edge may sign a new profile in to the PC's Microsoft account by itself.
        "--disable-sync",
        "--new-window",
        "about:blank",
      ],
      // None of Life's secrets: only what the browser needs to start.
      {
        env: chromeEnvOf(),
        onExit: () => over.abort(new Error(CLOSED)),
        stderr: "ignore",
        stdout: "ignore",
        windowsHide: true,
      }
    );
    writeFileSync(join(profile, OPENED), String(browser.pid));
    return await Promise.race([
      new Promise<never>((_, reject) => {
        over.signal.addEventListener(
          "abort",
          () =>
            reject(
              over.signal.reason instanceof Error
                ? over.signal.reason
                : new Error(String(over.signal.reason))
            ),
          { once: true }
        );
      }),
      collect(step, profile, over.signal),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    // Stopped first, then its profile deleted: a browser still closing writes its cookies back.
    if (browser) {
      await stop(browser);
    }
    await deleteProfile(profile);
  }
}

/** What the window gives, polled every 2 s until the step is satisfied or the sign-in is `over`. */
async function collect(step: CookieStep, profile: string, over: AbortSignal) {
  // The browser writes the port it picked, then its own path, once it listens.
  const port = await untilAnswers(
    // async: a file not there yet is a try that failed, not a throw.
    async () =>
      readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(
        "\n"
      )[0] || undefined,
    "The sign-in window",
    30 * SECOND,
    SECOND,
    over
  );
  const page = await untilAnswers(
    () =>
      fetch(`http://127.0.0.1:${port}/json/list`, { signal: over })
        .then(
          (r) =>
            r.json() as Promise<
              { type: string; webSocketDebuggerUrl?: string }[]
            >
        )
        .then(
          (list) => list.find((t) => t.type === "page")?.webSocketDebuggerUrl
        ),
    "The sign-in window's page",
    30 * SECOND,
    SECOND,
    over
  );
  const ws = new WebSocket(page);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error(CLOSED)));
  });
  const requests = new Map<string, Request>();
  const extracted: Record<string, string> = {};
  const send = devtools(ws, (method, p) => {
    const id = String(p.requestId ?? "");
    if (method === "Network.requestWillBeSent") {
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
    } else if (method === "Network.requestWillBeSentExtraInfo") {
      // The headers the browser really sent, its cookies among them.
      const r = requests.get(id) ?? { headers: new Map(), url: "" };
      requests.set(id, {
        ...r,
        headers: new Map([...r.headers, ...lower(p.headers)]),
      });
    }
  });
  await send("Network.enable");
  await send("Page.enable");
  for (const [method, params] of openingCalls(step)) {
    await send(method, params);
  }
  if (step.extract_js) {
    // It resolves once it finds its fields: in the background, while he signs in.
    send("Runtime.evaluate", {
      awaitPromise: true,
      expression: step.extract_js,
      returnByValue: true,
    })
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
      ws.close();
      return values;
    }
    await sleepAbortable(2000, over);
  }
}

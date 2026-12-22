import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromeEnvOf, findChrome, verifyChrome } from "../../core/chrome";
import { untilAnswers } from "../../core/proc";
import type { MatrixCookieStep as CookieStep } from "../../sources/matrix/matrix-service";

// A sign-in browser for a bridge's cookie step (`bun life bridge link`): verified desktop Google Chrome in a fresh
// profile of its own, its DevTools port picked by Chrome (`DevToolsActivePort`, so never another browser's), sent to
// the step's page as the browser the bridge claims to be (`openingCalls`). He signs in as usual; Life reads what each
// field names (a cookie, a header or body of the page's own requests, local storage, the step's `extract_js`) and,
// once every required field has a value and the page reached `wait_for_url_pattern`, closes the window. Chrome is
// stopped and its profile deleted on every path, Ctrl-C and his quitting Chrome included.

export const hasChrome = () => findChrome() !== undefined;

const LEADING_DOT = /^\./;
const SIGN_IN_WAIT_MS = 10 * 60_000;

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
      settle({ error: { message: "Chrome closed" } });
    }
    waiting.clear();
  });
  return (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Chrome closed"));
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

/** Opens `step.url` for him to sign in; resolves to each field's value once the required ones are there. */
export async function signInWithChrome(
  step: CookieStep,
  signal: AbortSignal,
  options: {
    chromePath?: string;
    verify?: (path: string) => Promise<void> | void;
  } = {}
): Promise<Map<string, string>> {
  const chromePath = options.chromePath ?? findChrome();
  if (chromePath === undefined) {
    throw new Error("Chrome is not installed on this computer");
  }
  await (options.verify ?? verifyChrome)(chromePath);
  signal.throwIfAborted();
  const profile = mkdtempSync(join(tmpdir(), "life-signin-"));
  const chrome = Bun.spawn(
    [
      chromePath,
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      "about:blank",
    ],
    // None of Life's secrets: only what Chrome needs to start.
    {
      env: chromeEnvOf(),
      stderr: "ignore",
      stdout: "ignore",
      windowsHide: true,
    }
  );
  // Chrome stopped first, then its profile deleted: a Chrome still closing writes its cookies back.
  const cleanUp = async () => {
    chrome.kill();
    await chrome.exited;
    rmSync(profile, { force: true, recursive: true });
  };
  const abort = () => chrome.kill();
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await collect(step, profile, () => chrome.exitCode !== null);
  } finally {
    signal.removeEventListener("abort", abort);
    await cleanUp();
  }
}

/** What the window gives, polled every 2 s until the step is satisfied, Chrome quits or 10 minutes pass. */
async function collect(step: CookieStep, profile: string, quit: () => boolean) {
  // Chrome writes the port it picked, then the browser's path, once it listens.
  const port = await untilAnswers(
    // async: a file not there yet is a try that failed, not a throw.
    async () =>
      readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(
        "\n"
      )[0] || undefined,
    "Chrome"
  );
  const page = await untilAnswers(
    () =>
      fetch(`http://127.0.0.1:${port}/json/list`)
        .then(
          (r) =>
            r.json() as Promise<
              { type: string; webSocketDebuggerUrl?: string }[]
            >
        )
        .then(
          (list) => list.find((t) => t.type === "page")?.webSocketDebuggerUrl
        ),
    "Chrome's page"
  );
  const ws = new WebSocket(page);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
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
  const start = performance.now();
  while (performance.now() - start < SIGN_IN_WAIT_MS) {
    if (quit()) {
      throw new Error("Chrome was closed before the sign-in finished");
    }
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
    await Bun.sleep(2000);
  }
  throw new Error("not signed in within 10 minutes");
}

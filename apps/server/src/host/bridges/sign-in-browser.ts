import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import {
  chromeEnvOf,
  findSignInBrowser,
  NO_SIGN_IN_BROWSER,
  verifyChrome,
} from "../../core/chrome";
import type { SignInBrowser } from "../../core/chrome";
import { SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { sleepAbortable, untilAnswers } from "../../core/proc";
import { thrownErrorOf } from "../../core/thrown-error";
import type { MatrixCookieStep as CookieStep } from "../../sources/matrix/matrix-service";
import { attachToPage, pipeOf } from "../platform/browser-pipe";
import {
  deleteThrowawayProfile,
  forgetLeftProfiles,
  makeThrowawayProfile,
  stopBrowser,
} from "../platform/throwaway-profile";

// A sign-in browser for a bridge's cookie step (`bun life bridge link`): verified desktop Google Chrome (Edge
// on a PC without it) in a fresh profile of its own, driven over its own pipe (`host/platform/browser-pipe.ts`), sent to
// the step's page as the browser the bridge claims to be (`openingCalls`). He signs in as usual; Life reads what each
// field names (a cookie, a header or body of the page's own requests, local storage, the step's `extract_js`) and,
// once every required field has a value and the page reached `wait_for_url_pattern`, closes the window. The
// browser is stopped and its profile deleted on every path, Ctrl-C and his quitting it included; what a Life that crashed
// left goes at the next sign-in or the gateway's next start (`forgetLeftProfiles`).

export const hasSignInBrowser = () => findSignInBrowser() !== undefined;

const LEADING_DOT = /^\./;
const SIGN_IN_WAIT_MS = 10 * 60_000;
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringRecordOf = (value: unknown): Record<string, string> => {
  if (!isRecord(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
};

const lower = (headers: unknown): Map<string, string> =>
  new Map(
    Object.entries(stringRecordOf(headers)).map(([k, v]) => [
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
      (c) =>
        c.name === s.name &&
        (domain === undefined || domain === "" || onDomain(c.domain, domain))
    )?.value;
  }
  if (s.type === "local_storage") {
    return seen.storage[s.name];
  }
  if (s.type === "special") {
    return seen.extracted[s.name];
  }
  const pattern =
    s.request_url_regex !== undefined && s.request_url_regex !== ""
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
    if (value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

/** A request's JSON body, or nothing (none, not JSON, cut short). */
function bodyOf(r: Request): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      r.body?.startsWith("{") === true ? r.body : "{}"
    );
    return stringRecordOf(parsed);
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
  return step.user_agent !== undefined && step.user_agent !== ""
    ? [
        ["Network.setUserAgentOverride", { userAgent: step.user_agent }],
        navigate,
      ]
    : [navigate];
};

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
  void forgetLeftProfiles();
  await (options.verify ?? verifyChrome)(found.path, { name: found.name });
  signal.throwIfAborted();
  const over = new AbortController();
  const cancel = () => over.abort(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () => over.abort(new Error("not signed in within 10 minutes")),
    options.waitMs ?? SIGN_IN_WAIT_MS
  );
  const profile = makeThrowawayProfile("signin");
  let browser: ChildProcess | undefined;
  let exited = Promise.resolve();
  try {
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
      await stopBrowser(browser, exited);
    }
    await deleteThrowawayProfile(profile);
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
  ): Promise<Record<string, unknown>> => {
    const response = await pipe.send(method, params, sessionId, callMs);
    return isRecord(response) ? response : {};
  };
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
      if (!isRecord(params)) {
        return;
      }
      on(String(params.requestId), params);
    });
  };
  listen("Network.requestWillBeSent", (id, p) => {
    const req = isRecord(p.request) ? p.request : undefined;
    if (req === undefined || typeof req.url !== "string") {
      return;
    }
    // Its extra info (the headers really sent) may have come first: kept, over these.
    const known = requests.get(id)?.headers ?? new Map<string, string>();
    requests.set(id, {
      body: typeof req.postData === "string" ? req.postData : undefined,
      headers: new Map<string, string>([...lower(req.headers), ...known]),
      url: req.url,
    });
  });
  listen("Network.requestWillBeSentExtraInfo", (id, p) => {
    // The headers the browser really sent, its cookies among them.
    const r = requests.get(id) ?? {
      headers: new Map<string, string>(),
      url: "",
    };
    requests.set(id, {
      ...r,
      headers: new Map<string, string>([...r.headers, ...lower(p.headers)]),
    });
  });
  await send("Network.enable");
  for (const [method, params] of openingCalls(step)) {
    // A slow site answers `Page.navigate` late: the sign-in's own limit holds.
    await send(method, params, SIGN_IN_WAIT_MS);
  }
  let isDone = false;
  if (step.extract_js !== undefined && step.extract_js !== "") {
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
      .then((r) => {
        const result = isRecord(r.result) ? r.result : undefined;
        Object.assign(extracted, stringRecordOf(result?.value));
      })
      .catch((error: unknown) => {
        if (!isDone && !over.signal.aborted) {
          log("run.error", {
            ...errorOf(error),
            step: "bridge.sign-in.extract",
          });
        }
      });
  }
  const fields = step.fields ?? [];
  const reached =
    step.wait_for_url_pattern !== undefined && step.wait_for_url_pattern !== ""
      ? new RegExp(step.wait_for_url_pattern)
      : undefined;
  try {
    for (;;) {
      const cookieResp = await send("Network.getAllCookies");
      const cookies: Seen["cookies"] = Array.isArray(cookieResp.cookies)
        ? cookieResp.cookies.flatMap((c: unknown) =>
            isRecord(c) &&
            typeof c.domain === "string" &&
            typeof c.name === "string" &&
            typeof c.value === "string"
              ? [{ domain: c.domain, name: c.name, value: c.value }]
              : []
          )
        : [];
      // The page's address (a single-page site moves without navigating) and its local storage, read in it.
      const here = await send("Runtime.evaluate", {
        expression:
          "JSON.stringify({ storage: Object.assign({}, localStorage), url: location.href })",
        returnByValue: true,
      })
        .then((r): { storage?: Record<string, string>; url?: string } => {
          const result = isRecord(r.result) ? r.result : undefined;
          const raw = result?.value;
          const parsed: unknown = JSON.parse(
            typeof raw === "string" ? raw : "{}"
          );
          if (!isRecord(parsed)) {
            return {};
          }
          return {
            storage: stringRecordOf(parsed.storage),
            url: typeof parsed.url === "string" ? parsed.url : undefined,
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
            .find(
              (candidate): candidate is string =>
                candidate !== undefined && candidate !== ""
            );
          return v !== undefined && v !== "" ? [[f.id, v] as const] : [];
        })
      );
      if (
        fields.every((f) => f.required !== true || values.has(f.id)) &&
        (!reached || reached.test(url))
      ) {
        return values;
      }
      await sleepAbortable(2000, over.signal);
    }
  } finally {
    isDone = true;
  }
}

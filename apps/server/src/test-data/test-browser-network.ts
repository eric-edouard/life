import "./only-in-tests";
import type { Send } from "../host/platform/browser-pipe";

export interface TestRequest {
  headers: () => Record<string, string>;
  method: () => string;
  postData: () => string | null;
  postDataJSON: () => unknown;
  url: () => string;
}

export interface TestResponse {
  finished: () => Promise<null>;
  headers: () => Record<string, string>;
  json: () => Promise<unknown>;
  ok: () => boolean;
  status: () => number;
  text: () => Promise<string>;
  url: () => string;
}

export interface TestRoute {
  abort: (errorCode?: string) => Promise<void>;
  continue: (overrides?: {
    headers?: Record<string, string>;
    method?: string;
    postData?: string;
    url?: string;
  }) => Promise<void>;
  fallback: () => Promise<void>;
  fetch: () => Promise<TestResponse>;
  fulfill: (options: {
    body?: Buffer | string;
    contentType?: string;
    headers?: Record<string, string>;
    json?: unknown;
    status?: number;
  }) => Promise<void>;
  request: () => TestRequest;
}

export type RouteHandler = (route: TestRoute) => Promise<unknown> | unknown;
export type UrlMatcher = RegExp | string | ((url: URL) => boolean);

export interface RouteEntry {
  handler: RouteHandler;
  matcher: UrlMatcher;
}

const globToRegExp = (pattern: string): RegExp => {
  const escaped = pattern
    .replaceAll(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replaceAll("**/", "\0GLOBSTAR_SLASH\0")
    .replaceAll("**", "\0GLOBSTAR\0")
    .replaceAll("*", "[^/]*")
    .replaceAll("\0GLOBSTAR_SLASH\0", "(?:.*/)?")
    .replaceAll("\0GLOBSTAR\0", ".*");
  return new RegExp(`^${escaped}$`, "u");
};

export const matchesUrl = (matcher: UrlMatcher, urlStr: string): boolean => {
  if (typeof matcher === "function") {
    try {
      return matcher(new URL(urlStr));
    } catch {
      return false;
    }
  }
  if (matcher instanceof RegExp) {
    return matcher.test(urlStr);
  }
  return globToRegExp(matcher).test(urlStr);
};

export const lowerHeaders = (
  headers?: Record<string, string>
): Record<string, string> => {
  const out: Record<string, string> = {};
  if (headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) {
      out[k.toLowerCase()] = v;
    }
  }
  return out;
};

export function buildNetworkResponse(opts: {
  defaultTimeoutMs: number;
  finishedRequests: ReadonlySet<string>;
  headers: Record<string, string>;
  reqId?: string;
  requestFinishWaiters: Map<string, (() => void)[]>;
  send: Send;
  sessionId: string;
  status: number;
  url: string;
}): TestResponse {
  const {
    defaultTimeoutMs,
    finishedRequests,
    headers,
    reqId,
    requestFinishWaiters,
    send,
    sessionId,
    status,
    url,
  } = opts;
  const waitFinished = async (): Promise<null> => {
    if (reqId === undefined || finishedRequests.has(reqId)) {
      return null;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, defaultTimeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const list = requestFinishWaiters.get(reqId) ?? [];
      list.push(done);
      requestFinishWaiters.set(reqId, list);
    });
    return null;
  };
  const testRes: TestResponse = {
    finished: waitFinished,
    headers: () => headers,
    json: async () => JSON.parse(await testRes.text()),
    ok: () => status >= 200 && status < 300,
    status: () => status,
    text: async () => {
      if (reqId === undefined) {
        return "";
      }
      await waitFinished();
      const res = (await send(
        "Network.getResponseBody",
        { requestId: reqId },
        sessionId
      )) as { base64Encoded?: boolean; body?: string };
      return res.base64Encoded === true
        ? Buffer.from(res.body ?? "", "base64").toString("utf8")
        : (res.body ?? "");
    },
    url: () => url,
  };
  return testRes;
}

export async function dispatchPausedRequest(
  send: Send,
  sessionId: string,
  routes: readonly RouteEntry[],
  params: {
    request: {
      headers?: Record<string, string>;
      method: string;
      postData?: string;
      url: string;
    };
    requestId: string;
  }
): Promise<void> {
  const { request, requestId } = params;
  const chain: RouteHandler[] = [];
  for (let i = routes.length - 1; i >= 0; i -= 1) {
    const entry = routes[i];
    if (entry !== undefined && matchesUrl(entry.matcher, request.url)) {
      chain.push(entry.handler);
    }
  }
  const continueDirect = async (): Promise<void> => {
    try {
      await send("Fetch.continueRequest", { requestId }, sessionId);
    } catch {
      // Request may already be cancelled when the page closes or navigates.
    }
  };
  if (chain.length === 0) {
    await continueDirect();
    return;
  }
  const testReq: TestRequest = {
    headers: () => lowerHeaders(request.headers),
    method: () => request.method,
    postData: () => request.postData ?? null,
    postDataJSON: () =>
      request.postData !== undefined ? JSON.parse(request.postData) : null,
    url: () => request.url,
  };
  const dispatchAt = async (index: number): Promise<void> => {
    const handler = chain[index];
    if (handler === undefined) {
      await continueDirect();
      return;
    }
    const route: TestRoute = {
      abort: async () => {
        await send(
          "Fetch.failRequest",
          { errorReason: "Failed", requestId },
          sessionId
        );
      },
      continue: async (overrides) => {
        await send(
          "Fetch.continueRequest",
          {
            requestId,
            ...(overrides?.url !== undefined ? { url: overrides.url } : {}),
            ...(overrides?.method !== undefined
              ? { method: overrides.method }
              : {}),
            ...(overrides?.postData !== undefined
              ? {
                  postData: Buffer.from(overrides.postData, "utf8").toString(
                    "base64"
                  ),
                }
              : {}),
            ...(overrides?.headers !== undefined
              ? {
                  headers: Object.entries(overrides.headers).map(
                    ([name, value]) => ({ name, value })
                  ),
                }
              : {}),
          },
          sessionId
        );
      },
      fallback: () => dispatchAt(index + 1),
      fetch: async () => {
        const res = await fetch(request.url, {
          ...(request.headers ? { headers: request.headers } : {}),
          method: request.method,
          ...(request.postData !== undefined ? { body: request.postData } : {}),
        });
        const bodyText = await res.text();
        const hdrs: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          hdrs[k] = v;
        });
        return {
          finished: () => Promise.resolve(null),
          headers: () => hdrs,
          json: () => Promise.resolve(JSON.parse(bodyText)),
          ok: () => res.ok,
          status: () => res.status,
          text: () => Promise.resolve(bodyText),
          url: () => res.url,
        };
      },
      fulfill: async (opts) => {
        const headers: Record<string, string> = { ...(opts.headers ?? {}) };
        let buf: Buffer;
        if (opts.json !== undefined) {
          buf = Buffer.from(JSON.stringify(opts.json), "utf8");
          headers["content-type"] ??= "application/json; charset=utf-8";
        } else if (Buffer.isBuffer(opts.body)) {
          buf = opts.body;
        } else {
          buf = Buffer.from(opts.body ?? "", "utf8");
        }
        if (opts.contentType !== undefined) {
          headers["content-type"] = opts.contentType;
        }
        await send(
          "Fetch.fulfillRequest",
          {
            body: buf.toString("base64"),
            requestId,
            responseCode: opts.status ?? 200,
            responseHeaders: Object.entries(headers).map(([name, value]) => ({
              name,
              value,
            })),
          },
          sessionId
        );
      },
      request: () => testReq,
    };
    try {
      await handler(route);
    } catch {
      try {
        await send(
          "Fetch.failRequest",
          { errorReason: "Failed", requestId },
          sessionId
        );
      } catch {
        // Page or session may already be closed.
      }
    }
  };
  await dispatchAt(0);
}

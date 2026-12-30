import "./only-in-tests";
import { z } from "zod";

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
  request: () => TestRequest;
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

export type RouteHandler = (route: TestRoute) => unknown;
export type UrlMatcher = RegExp | string | ((url: URL) => boolean);

export interface RouteEntry {
  handler: RouteHandler;
  matcher: UrlMatcher;
}

export const CdpExceptionEvent = z.object({
  exceptionDetails: z
    .object({
      exception: z.object({ description: z.string().optional() }).optional(),
      text: z.string().optional(),
    })
    .optional(),
});

export const CdpConsoleEvent = z.object({
  args: z
    .array(
      z.object({
        description: z.string().optional(),
        value: z.unknown().optional(),
      })
    )
    .optional(),
  type: z.string().optional(),
});

export const CdpFrameNavigated = z.object({
  frame: z
    .object({
      parentId: z.string().optional(),
      url: z.string().optional(),
      urlFragment: z.string().optional(),
    })
    .optional(),
});
export const CdpNavigatedWithinDocument = z.object({
  frameId: z.string(),
  url: z.string(),
});

export const CdpRequestWillBeSent = z.object({
  request: z
    .object({
      headers: z.record(z.string(), z.string()).optional(),
      method: z.string().optional(),
      postData: z.string().optional(),
      url: z.string().optional(),
    })
    .optional(),
  requestId: z.string().optional(),
});

export const CdpRequestIdEvent = z.object({
  requestId: z.string().optional(),
});

export const CdpResponseReceived = z.object({
  requestId: z.string().optional(),
  response: z
    .object({
      headers: z.record(z.string(), z.string()).optional(),
      status: z.number().optional(),
      url: z.string().optional(),
    })
    .optional(),
});

export const CdpFetchPaused = z.object({
  request: z.object({
    headers: z.record(z.string(), z.string()).optional(),
    method: z.string(),
    postData: z.string().optional(),
    url: z.string(),
  }),
  requestId: z.string(),
});

export const CdpResponseBody = z.object({
  base64Encoded: z.boolean().optional(),
  body: z.string().optional(),
});

export const CdpEvalResult = z.object({
  exceptionDetails: z
    .object({
      exception: z.object({ description: z.string().optional() }).optional(),
      text: z.string().optional(),
    })
    .optional(),
  result: z
    .object({
      objectId: z.string().optional(),
      value: z.unknown().optional(),
    })
    .optional(),
});

export const CdpScreenshotResult = z.object({ data: z.string() });
export const CdpContextResult = z.object({ browserContextId: z.string() });
export const CdpTargetCreated = z.object({
  targetInfo: z.object({
    browserContextId: z.string().optional(),
    targetId: z.string(),
    type: z.string(),
  }),
});

export const CdpTargetResult = z.object({ targetId: z.string() });
export const CdpSessionResult = z.object({ sessionId: z.string() });

export const parseJsonUnknown = (raw: string): unknown => JSON.parse(raw);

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
  request: TestRequest;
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
    request,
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
    json: async () => parseJsonUnknown(await testRes.text()),
    ok: () => status >= 200 && status < 300,
    request: () => request,
    status: () => status,
    text: async () => {
      if (reqId === undefined) {
        return "";
      }
      await waitFinished();
      const res = CdpResponseBody.parse(
        await send("Network.getResponseBody", { requestId: reqId }, sessionId)
      );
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
  params: z.infer<typeof CdpFetchPaused>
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
      request.postData !== undefined
        ? parseJsonUnknown(request.postData)
        : null,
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
        for (const [k, v] of res.headers.entries()) {
          hdrs[k] = v;
        }
        return {
          finished: () => Promise.resolve(null),
          headers: () => hdrs,
          json: () => Promise.resolve(parseJsonUnknown(bodyText)),
          ok: () => res.ok,
          request: () => testReq,
          status: () => res.status,
          text: () => Promise.resolve(bodyText),
          url: () => res.url,
        };
      },
      fulfill: async (opts) => {
        const headers: Record<string, string> = { ...opts.headers };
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

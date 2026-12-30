import "./only-in-tests";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import type { Send } from "../host/platform/browser-pipe";
import { createKeyboard, createMouse } from "./test-browser-input";
import type {
  TestElementHandle,
  TestFilePayload,
} from "./test-browser-locator";
import {
  isElementVisibleExpr,
  parseCssSteps,
  RESOLVE_STEPS_FN,
  sleep,
  TestLocator,
} from "./test-browser-locator";
import type {
  CdpTargetCreated,
  RouteEntry,
  RouteHandler,
  TestRequest,
  TestResponse,
  UrlMatcher,
} from "./test-browser-network";
import {
  buildNetworkResponse,
  CdpConsoleEvent,
  CdpEvalResult,
  CdpExceptionEvent,
  CdpFetchPaused,
  CdpFrameNavigated,
  CdpNavigatedWithinDocument,
  CdpRequestIdEvent,
  CdpRequestWillBeSent,
  CdpResponseReceived,
  CdpScreenshotResult,
  dispatchPausedRequest,
  lowerHeaders,
  matchesUrl,
  parseJsonUnknown,
} from "./test-browser-network";

const consoleArgText = (arg: {
  description?: string | undefined;
  value?: unknown;
}): string => {
  if (
    typeof arg.value === "string" ||
    typeof arg.value === "number" ||
    typeof arg.value === "boolean"
  ) {
    return String(arg.value);
  }
  return arg.description ?? "";
};

const emptyRequestOf = (url: string): TestRequest => ({
  headers: () => ({}),
  method: () => "GET",
  postData: () => null,
  postDataJSON: () => null,
  url: () => url,
});

export interface TestConsoleMessage {
  text: () => string;
  type: () => string;
}

export class TestPage {
  defaultTimeoutMs = 15_000;
  private readonly send: Send;
  private readonly sessionId: string;
  private readonly targetId: string;
  private readonly browserContextId: string;
  private readonly onCloseCallback: () => void;
  private readonly routes: RouteEntry[] = [];
  private readonly events = new EventEmitter();
  private readonly responseListeners: ((res: TestResponse) => unknown)[] = [];
  private readonly requestListeners: ((req: TestRequest) => unknown)[] = [];
  private readonly loadWaiters: (() => void)[] = [];
  private readonly requestsById = new Map<string, TestRequest>();
  private readonly finishedRequests = new Set<string>();
  private readonly requestFinishWaiters = new Map<string, (() => void)[]>();
  private closed = false;
  private currentUrl = "about:blank";
  readonly keyboard: ReturnType<typeof createKeyboard>;
  readonly mouse: ReturnType<typeof createMouse>;

  constructor(
    send: Send,
    sessionId: string,
    targetId: string,
    browserContextId: string,
    onCloseCallback: () => void
  ) {
    this.send = send;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.browserContextId = browserContextId;
    this.onCloseCallback = onCloseCallback;
    this.keyboard = createKeyboard(send, sessionId);
    this.mouse = createMouse(send, sessionId);
  }

  handleEvent(method: string, params: unknown): void {
    if (this.closed) {
      return;
    }
    if (method === "Page.loadEventFired") {
      for (const resolve of this.loadWaiters.splice(0)) {
        resolve();
      }
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      const parsed = CdpExceptionEvent.safeParse(params);
      const details = parsed.success ? parsed.data.exceptionDetails : undefined;
      const err = new Error(
        details?.exception?.description ?? details?.text ?? "Page exception"
      );
      this.events.emit("pageerror", err);
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const parsed = CdpConsoleEvent.safeParse(params);
      if (!parsed.success) {
        return;
      }
      const msgText = (parsed.data.args ?? []).map(consoleArgText).join(" ");
      const msgType = parsed.data.type ?? "log";
      this.events.emit("console", { text: () => msgText, type: () => msgType });
      return;
    }
    if (method === "Page.frameNavigated") {
      const parsed = CdpFrameNavigated.safeParse(params);
      const frame = parsed.success ? parsed.data.frame : undefined;
      if (frame?.parentId === undefined && frame?.url !== undefined) {
        this.currentUrl = frame.url + (frame.urlFragment ?? "");
      }
      return;
    }
    if (method === "Page.navigatedWithinDocument") {
      // The main frame's id is its target's.
      const parsed = CdpNavigatedWithinDocument.safeParse(params);
      if (parsed.success && parsed.data.frameId === this.targetId) {
        this.currentUrl = parsed.data.url;
      }
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const parsed = CdpRequestWillBeSent.safeParse(params);
      const req = parsed.success ? parsed.data.request : undefined;
      if (req?.url === undefined) {
        return;
      }
      const url = req.url;
      const testReq: TestRequest = {
        headers: () => lowerHeaders(req.headers),
        method: () => req.method ?? "GET",
        postData: () => req.postData ?? null,
        postDataJSON: () =>
          req.postData !== undefined ? parseJsonUnknown(req.postData) : null,
        url: () => url,
      };
      if (parsed.success && parsed.data.requestId !== undefined) {
        this.requestsById.set(parsed.data.requestId, testReq);
      }
      this.events.emit("request", testReq);
      for (const fn of this.requestListeners) {
        fn(testReq);
      }
      return;
    }
    if (
      method === "Network.loadingFinished" ||
      method === "Network.loadingFailed"
    ) {
      const parsed = CdpRequestIdEvent.safeParse(params);
      const reqId = parsed.success ? parsed.data.requestId : undefined;
      if (reqId !== undefined) {
        this.finishedRequests.add(reqId);
        const waiters = this.requestFinishWaiters.get(reqId);
        if (waiters !== undefined) {
          this.requestFinishWaiters.delete(reqId);
          for (const resolve of waiters) {
            resolve();
          }
        }
      }
      return;
    }
    if (method === "Network.responseReceived") {
      const parsed = CdpResponseReceived.safeParse(params);
      if (!parsed.success || parsed.data.response?.url === undefined) {
        return;
      }
      const reqId = parsed.data.requestId;
      const url = parsed.data.response.url;
      const request =
        (reqId !== undefined ? this.requestsById.get(reqId) : undefined) ??
        emptyRequestOf(url);
      const testRes = buildNetworkResponse({
        defaultTimeoutMs: this.defaultTimeoutMs,
        finishedRequests: this.finishedRequests,
        headers: parsed.data.response.headers ?? {},
        ...(reqId !== undefined ? { reqId } : {}),
        request,
        requestFinishWaiters: this.requestFinishWaiters,
        send: this.send,
        sessionId: this.sessionId,
        status: parsed.data.response.status ?? 0,
        url,
      });
      this.events.emit("response", testRes);
      for (const fn of this.responseListeners) {
        fn(testRes);
      }
      return;
    }
    if (method === "Fetch.requestPaused") {
      const parsed = CdpFetchPaused.safeParse(params);
      if (parsed.success) {
        void dispatchPausedRequest(
          this.send,
          this.sessionId,
          this.routes,
          parsed.data
        );
      }
    }
  }

  setDefaultTimeout(ms: number): void {
    this.defaultTimeoutMs = ms;
  }

  url(): string {
    return this.currentUrl;
  }

  async content(): Promise<string> {
    return await this.evalExpr<string>("document.documentElement.outerHTML");
  }

  /** Tells `context().on("page")` of a window this page's context opened. */
  handleTarget(opened: z.infer<typeof CdpTargetCreated>["targetInfo"]): void {
    if (
      opened.type === "page" &&
      opened.browserContextId === this.browserContextId &&
      opened.targetId !== this.targetId
    ) {
      this.events.emit("page");
    }
  }

  context(): {
    close: () => Promise<void>;
    on: (event: "page", fn: () => unknown) => void;
  } {
    return {
      close: () => this.close(),
      on: (event, fn) => {
        this.events.on(event, () => {
          fn();
        });
      },
    };
  }

  on(event: "pageerror", listener: (err: Error) => unknown): void;
  on(event: "console", listener: (msg: TestConsoleMessage) => unknown): void;
  on(event: "response", listener: (res: TestResponse) => unknown): void;
  on(event: "request", listener: (req: TestRequest) => unknown): void;
  on(
    event: "console" | "pageerror" | "request" | "response",
    listener: (...args: never[]) => unknown
  ): void {
    this.events.on(event, (...args: unknown[]) => {
      Reflect.apply(listener, undefined, args);
    });
  }

  async route(matcher: UrlMatcher, handler: RouteHandler): Promise<void> {
    this.routes.push({ handler, matcher });
    const stringMatchers: string[] = [];
    let allStrings = true;
    for (const r of this.routes) {
      if (typeof r.matcher === "string") {
        stringMatchers.push(r.matcher.replaceAll("**", "*"));
      } else {
        allStrings = false;
        break;
      }
    }
    const patterns = allStrings
      ? stringMatchers.map((urlPattern) => ({ urlPattern }))
      : [{ urlPattern: "*" }];
    await this.send("Fetch.enable", { patterns }, this.sessionId);
  }

  async addInitScript(
    fnOrScript: string | ((...args: never[]) => unknown),
    arg?: unknown
  ): Promise<void> {
    const source =
      typeof fnOrScript === "string"
        ? fnOrScript
        : `(${fnOrScript.toString()})(${arg !== undefined ? JSON.stringify(arg) : ""});`;
    await this.send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source },
      this.sessionId
    );
  }

  async setViewportSize(size: {
    height: number;
    width: number;
  }): Promise<void> {
    await this.send(
      "Emulation.setDeviceMetricsOverride",
      {
        deviceScaleFactor: 1,
        height: size.height,
        mobile: false,
        width: size.width,
      },
      this.sessionId
    );
  }

  async emulateMedia(options: {
    colorScheme?: "dark" | "light" | "no-preference" | null;
    reducedMotion?: "no-preference" | "reduce" | null;
  }): Promise<void> {
    const features: { name: string; value: string }[] = [];
    if (
      options.colorScheme !== undefined &&
      options.colorScheme !== null &&
      options.colorScheme !== "no-preference"
    ) {
      features.push({
        name: "prefers-color-scheme",
        value: options.colorScheme,
      });
    }
    if (options.reducedMotion !== undefined && options.reducedMotion !== null) {
      features.push({
        name: "prefers-reduced-motion",
        value: options.reducedMotion,
      });
    }
    await this.send("Emulation.setEmulatedMedia", { features }, this.sessionId);
  }

  private waitForLoad(timeout: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.loadWaiters.indexOf(done);
        if (idx !== -1) {
          this.loadWaiters.splice(idx, 1);
        }
        reject(new Error(`Page load timed out after ${timeout}ms`));
      }, timeout);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.loadWaiters.push(done);
    });
  }

  async goto(
    url: string,
    options?: { timeout?: number; waitUntil?: string }
  ): Promise<void> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const loadPromise =
      options?.waitUntil === "commit"
        ? Promise.resolve()
        : this.waitForLoad(timeout);
    await this.send("Page.navigate", { url }, this.sessionId);
    await loadPromise;
  }

  async reload(options?: {
    timeout?: number;
    waitUntil?: string;
  }): Promise<void> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const loadPromise = this.waitForLoad(timeout);
    await this.send("Page.reload", {}, this.sessionId);
    await loadPromise;
  }

  async evalExpr<T>(expression: string): Promise<T> {
    const res = CdpEvalResult.parse(
      await this.send(
        "Runtime.evaluate",
        { awaitPromise: true, expression, returnByValue: true },
        this.sessionId
      )
    );
    if (res.exceptionDetails !== undefined) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          "Runtime.evaluate failed"
      );
    }
    return z.custom<T>(() => true).parse(res.result?.value);
  }

  async evaluate<R, A = undefined>(
    fn: string | ((arg: A) => R | Promise<R>),
    arg?: A
  ): Promise<R> {
    if (typeof fn === "string") {
      return await this.evalExpr<R>(fn);
    }
    return await this.evalExpr<R>(
      `(${fn.toString()})(${arg !== undefined ? JSON.stringify(arg) : ""})`
    );
  }

  async waitForTimeout(ms: number): Promise<void> {
    await sleep(ms);
  }

  async waitForSelector(
    selector: string,
    options?: {
      state?: "attached" | "detached" | "hidden" | "visible";
      timeout?: number;
    }
  ): Promise<void> {
    const state =
      options?.state ??
      (selector.includes("[hidden]") ? "attached" : "visible");
    await this.locator(selector).waitFor({ ...options, state });
  }

  async waitForFunction<A = undefined>(
    fn: string | ((arg: A) => unknown),
    arg?: A,
    options?: { timeout?: number }
  ): Promise<void> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const deadline = performance.now() + timeout;
    for (;;) {
      let val: unknown = false;
      try {
        val = await this.evaluate(fn, arg);
      } catch {
        val = false;
      }
      if (
        val !== false &&
        val !== null &&
        val !== undefined &&
        val !== 0 &&
        val !== ""
      ) {
        return;
      }
      if (performance.now() >= deadline) {
        throw new Error(`waitForFunction timed out after ${timeout}ms`);
      }
      await sleep(25);
    }
  }

  async waitForURL(
    matcher: UrlMatcher,
    options?: { timeout?: number }
  ): Promise<void> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const deadline = performance.now() + timeout;
    for (;;) {
      let href = this.currentUrl;
      try {
        href = await this.evalExpr<string>("location.href");
      } catch {
        href = this.currentUrl;
      }
      this.currentUrl = href;
      if (matchesUrl(matcher, href)) {
        return;
      }
      if (performance.now() >= deadline) {
        throw new Error(`waitForURL timed out after ${timeout}ms (at ${href})`);
      }
      await sleep(25);
    }
  }

  waitForResponse(
    predicate: string | RegExp | ((res: TestResponse) => boolean),
    options?: { timeout?: number }
  ): Promise<TestResponse> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const check =
      typeof predicate === "function"
        ? predicate
        : (r: TestResponse) =>
            matchesUrl(predicate, r.url()) ||
            (typeof predicate === "string" && r.url().includes(predicate));
    return new Promise<TestResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.responseListeners.indexOf(onRes);
        if (idx !== -1) {
          this.responseListeners.splice(idx, 1);
        }
        reject(new Error(`waitForResponse timed out after ${timeout}ms`));
      }, timeout);
      const onRes = (res: TestResponse) => {
        if (check(res)) {
          clearTimeout(timer);
          const idx = this.responseListeners.indexOf(onRes);
          if (idx !== -1) {
            this.responseListeners.splice(idx, 1);
          }
          resolve(res);
        }
      };
      this.responseListeners.push(onRes);
    });
  }

  waitForRequest(
    predicate: string | RegExp | ((req: TestRequest) => boolean),
    options?: { timeout?: number }
  ): Promise<TestRequest> {
    const timeout = options?.timeout ?? this.defaultTimeoutMs;
    const check =
      typeof predicate === "function"
        ? predicate
        : (r: TestRequest) =>
            matchesUrl(predicate, r.url()) ||
            (typeof predicate === "string" && r.url().includes(predicate));
    return new Promise<TestRequest>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.requestListeners.indexOf(onReq);
        if (idx !== -1) {
          this.requestListeners.splice(idx, 1);
        }
        reject(new Error(`waitForRequest timed out after ${timeout}ms`));
      }, timeout);
      const onReq = (req: TestRequest) => {
        if (check(req)) {
          clearTimeout(timer);
          const idx = this.requestListeners.indexOf(onReq);
          if (idx !== -1) {
            this.requestListeners.splice(idx, 1);
          }
          resolve(req);
        }
      };
      this.requestListeners.push(onReq);
    });
  }

  async screenshot(options?: {
    fullPage?: boolean;
    path?: string;
  }): Promise<Buffer> {
    const res = CdpScreenshotResult.parse(
      await this.send(
        "Page.captureScreenshot",
        {
          ...(options?.fullPage === true
            ? { captureBeyondViewport: true }
            : {}),
          format: "png",
        },
        this.sessionId
      )
    );
    const buf = Buffer.from(res.data, "base64");
    if (options?.path !== undefined) {
      await writeFile(options.path, buf);
    }
    return buf;
  }

  async elementHandleForSteps(steps: unknown[]): Promise<TestElementHandle> {
    const evalRes = CdpEvalResult.parse(
      await this.send(
        "Runtime.evaluate",
        {
          expression: `(() => { const isVisible = ${isElementVisibleExpr}; const resolve = ${RESOLVE_STEPS_FN}; return resolve(${JSON.stringify(steps)})[0]; })()`,
          returnByValue: false,
        },
        this.sessionId
      )
    );
    const objectId = evalRes.result?.objectId;
    if (objectId === undefined) {
      throw new Error("elementHandle target element not found");
    }
    return {
      evaluate: async <R, A = undefined>(
        fn: (el: Element, arg: A) => R,
        arg?: A
      ): Promise<R> => {
        const callRes = CdpEvalResult.parse(
          await this.send(
            "Runtime.callFunctionOn",
            {
              arguments: arg !== undefined ? [{ value: arg }] : [],
              awaitPromise: true,
              functionDeclaration: `function(arg) { return (${fn.toString()})(this, arg); }`,
              objectId,
              returnByValue: true,
            },
            this.sessionId
          )
        );
        if (callRes.exceptionDetails !== undefined) {
          throw new Error(callRes.exceptionDetails.text ?? "evaluate failed");
        }
        return z.custom<R>(() => true).parse(callRes.result?.value);
      },
    };
  }

  async setInputFilesForSteps(
    steps: unknown[],
    files: (string | TestFilePayload)[]
  ): Promise<void> {
    const evalRes = CdpEvalResult.parse(
      await this.send(
        "Runtime.evaluate",
        {
          expression: `(() => { const isVisible = ${isElementVisibleExpr}; const resolve = ${RESOLVE_STEPS_FN}; return resolve(${JSON.stringify(steps)})[0]; })()`,
          returnByValue: false,
        },
        this.sessionId
      )
    );
    const objectId = evalRes.result?.objectId;
    if (objectId === undefined) {
      throw new Error("setInputFiles target element not found");
    }
    const paths: string[] = [];
    let uploadDir: string | undefined;
    for (const item of files) {
      if (typeof item === "string") {
        paths.push(item);
      } else {
        uploadDir ??= await mkdtemp(join(tmpdir(), "life-test-upload-"));
        const target = join(uploadDir, item.name.replaceAll(/[/\\]/gu, "_"));
        await writeFile(target, item.buffer);
        paths.push(target);
      }
    }
    await this.send(
      "DOM.setFileInputFiles",
      { files: paths, objectId },
      this.sessionId
    );
  }

  async click(
    selector: string,
    options?: { force?: boolean; timeout?: number }
  ): Promise<void> {
    await this.locator(selector).click(options);
  }

  async fill(
    selector: string,
    value: string,
    options?: { timeout?: number }
  ): Promise<void> {
    await this.locator(selector).fill(value, options);
  }

  locator(
    selector: string,
    options?: { hasNotText?: RegExp | string; hasText?: RegExp | string }
  ): TestLocator {
    return new TestLocator(this, parseCssSteps(selector, options));
  }

  getByText(text: RegExp | string, options?: { exact?: boolean }): TestLocator {
    return new TestLocator(this, [
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "text",
        text,
      },
    ]);
  }

  getByRole(
    role: string,
    options?: { exact?: boolean; name?: RegExp | string }
  ): TestLocator {
    return new TestLocator(this, [
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "role",
        ...(options?.name !== undefined ? { name: options.name } : {}),
        role,
      },
    ]);
  }

  getByLabel(
    text: RegExp | string,
    options?: { exact?: boolean }
  ): TestLocator {
    return new TestLocator(this, [
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "label",
        text,
      },
    ]);
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onCloseCallback();
    try {
      await this.send("Target.closeTarget", { targetId: this.targetId });
    } catch {
      // Target may already be gone when the browser closes.
    }
    try {
      await this.send("Target.disposeBrowserContext", {
        browserContextId: this.browserContextId,
      });
    } catch {
      // Browser context may already be disposed.
    }
  }
}

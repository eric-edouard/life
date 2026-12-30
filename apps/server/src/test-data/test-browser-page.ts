import "./only-in-tests";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Send } from "../host/platform/browser-pipe";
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
  RouteEntry,
  RouteHandler,
  TestRequest,
  TestResponse,
  UrlMatcher,
} from "./test-browser-network";
import {
  buildNetworkResponse,
  dispatchPausedRequest,
  lowerHeaders,
  matchesUrl,
} from "./test-browser-network";

const KEY_CODES: Record<
  string,
  { code: string; key: string; keyCode: number; text?: string }
> = {
  ArrowDown: { code: "ArrowDown", key: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", key: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", key: "ArrowRight", keyCode: 39 },
  ArrowUp: { code: "ArrowUp", key: "ArrowUp", keyCode: 38 },
  Backspace: { code: "Backspace", key: "Backspace", keyCode: 8 },
  End: { code: "End", key: "End", keyCode: 35 },
  Enter: { code: "Enter", key: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", key: "Escape", keyCode: 27 },
  Home: { code: "Home", key: "Home", keyCode: 36 },
  Space: { code: "Space", key: " ", keyCode: 32, text: " " },
  Tab: { code: "Tab", key: "Tab", keyCode: 9 },
};

const keyInfoOf = (key: string) =>
  KEY_CODES[key] ?? {
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    key,
    keyCode: key.length === 1 ? key.charCodeAt(0) : 0,
    ...(key.length === 1 ? { text: key } : {}),
  };

export class TestPage {
  defaultTimeoutMs = 15_000;
  private readonly routes: RouteEntry[] = [];
  private readonly pageErrorListeners: ((err: Error) => void)[] = [];
  private readonly consoleListeners: ((msg: {
    text: () => string;
    type: () => string;
  }) => void)[] = [];
  private readonly responseListeners: ((res: TestResponse) => void)[] = [];
  private readonly requestListeners: ((req: TestRequest) => void)[] = [];
  private readonly loadWaiters: (() => void)[] = [];
  private readonly finishedRequests = new Set<string>();
  private readonly requestFinishWaiters = new Map<string, (() => void)[]>();
  private closed = false;
  private currentUrl = "about:blank";

  readonly keyboard = {
    down: async (key: string): Promise<void> => {
      const k = keyInfoOf(key);
      await this.send(
        "Input.dispatchKeyEvent",
        {
          code: k.code,
          key: k.key,
          ...(k.text !== undefined ? { text: k.text } : {}),
          type: "keyDown",
          windowsVirtualKeyCode: k.keyCode,
        },
        this.sessionId
      );
    },
    press: async (key: string): Promise<void> => {
      await this.keyboard.down(key);
      await this.keyboard.up(key);
    },
    type: async (text: string): Promise<void> => {
      await this.send("Input.insertText", { text }, this.sessionId);
    },
    up: async (key: string): Promise<void> => {
      const k = keyInfoOf(key);
      await this.send(
        "Input.dispatchKeyEvent",
        {
          code: k.code,
          key: k.key,
          type: "keyUp",
          windowsVirtualKeyCode: k.keyCode,
        },
        this.sessionId
      );
    },
  };

  readonly mouse = {
    click: async (x: number, y: number): Promise<void> => {
      await this.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        this.sessionId
      );
      await this.send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 1,
          clickCount: 1,
          type: "mousePressed",
          x,
          y,
        },
        this.sessionId
      );
      await this.send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 0,
          clickCount: 1,
          type: "mouseReleased",
          x,
          y,
        },
        this.sessionId
      );
    },
    down: async (): Promise<void> => {
      await this.send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 1,
          clickCount: 1,
          type: "mousePressed",
          x: 0,
          y: 0,
        },
        this.sessionId
      );
    },
    move: async (x: number, y: number): Promise<void> => {
      await this.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        this.sessionId
      );
    },
    up: async (): Promise<void> => {
      await this.send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 0,
          clickCount: 1,
          type: "mouseReleased",
          x: 0,
          y: 0,
        },
        this.sessionId
      );
    },
  };

  constructor(
    private readonly send: Send,
    private readonly sessionId: string,
    private readonly targetId: string,
    private readonly browserContextId: string,
    private readonly onCloseCallback: () => void
  ) {}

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
      const details = (
        params as {
          exceptionDetails?: {
            exception?: { description?: string };
            text?: string;
          };
        }
      ).exceptionDetails;
      const err = new Error(
        details?.exception?.description ?? details?.text ?? "Page exception"
      );
      for (const fn of this.pageErrorListeners) {
        fn(err);
      }
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const p = params as {
        args?: { description?: string; value?: unknown }[];
        type?: string;
      };
      const msgText = (p.args ?? [])
        .map((a) => String(a.value ?? a.description ?? ""))
        .join(" ");
      const msgType = p.type ?? "log";
      for (const fn of this.consoleListeners) {
        fn({ text: () => msgText, type: () => msgType });
      }
      return;
    }
    if (method === "Page.frameNavigated") {
      const frame = (params as { frame?: { parentId?: string; url?: string } })
        .frame;
      if (frame?.parentId === undefined && typeof frame?.url === "string") {
        this.currentUrl = frame.url;
      }
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const req = (
        params as {
          request?: {
            headers?: Record<string, string>;
            method?: string;
            postData?: string;
            url?: string;
          };
        }
      ).request;
      if (req?.url === undefined) {
        return;
      }
      const testReq: TestRequest = {
        headers: () => lowerHeaders(req.headers),
        method: () => req.method ?? "GET",
        postData: () => req.postData ?? null,
        postDataJSON: () =>
          req.postData !== undefined ? JSON.parse(req.postData) : null,
        url: () => req.url ?? "",
      };
      for (const fn of this.requestListeners) {
        fn(testReq);
      }
      return;
    }
    if (
      method === "Network.loadingFinished" ||
      method === "Network.loadingFailed"
    ) {
      const reqId = (params as { requestId?: string }).requestId;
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
      const p = params as {
        requestId?: string;
        response?: {
          headers?: Record<string, string>;
          status?: number;
          url?: string;
        };
      };
      if (p.response?.url === undefined) {
        return;
      }
      const testRes = buildNetworkResponse({
        defaultTimeoutMs: this.defaultTimeoutMs,
        finishedRequests: this.finishedRequests,
        headers: p.response.headers ?? {},
        ...(p.requestId !== undefined ? { reqId: p.requestId } : {}),
        requestFinishWaiters: this.requestFinishWaiters,
        send: this.send,
        sessionId: this.sessionId,
        status: p.response.status ?? 0,
        url: p.response.url,
      });
      for (const fn of this.responseListeners) {
        fn(testRes);
      }
      return;
    }
    if (method === "Fetch.requestPaused") {
      void dispatchPausedRequest(
        this.send,
        this.sessionId,
        this.routes,
        params as {
          request: {
            headers?: Record<string, string>;
            method: string;
            postData?: string;
            url: string;
          };
          requestId: string;
        }
      );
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

  context(): {
    close: () => Promise<void>;
    on: (event: string, fn: () => void) => void;
  } {
    return {
      close: () => this.close(),
      on: () => undefined,
    };
  }

  on(
    event: "console" | "pageerror" | "request" | "response",
    listener: (...args: never[]) => void
  ): void {
    if (event === "pageerror") {
      this.pageErrorListeners.push(listener as (err: Error) => void);
    } else if (event === "console") {
      this.consoleListeners.push(
        listener as (msg: { text: () => string; type: () => string }) => void
      );
    } else if (event === "response") {
      this.responseListeners.push(listener as (res: TestResponse) => void);
    } else if (event === "request") {
      this.requestListeners.push(listener as (req: TestRequest) => void);
    }
  }

  async route(matcher: UrlMatcher, handler: RouteHandler): Promise<void> {
    this.routes.push({ handler, matcher });
    const patterns = this.routes.every((r) => typeof r.matcher === "string")
      ? this.routes.map((r) => ({
          urlPattern: (r.matcher as string).replaceAll("**", "*"),
        }))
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
        if (idx >= 0) {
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
    this.currentUrl = url;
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
    const res = (await this.send(
      "Runtime.evaluate",
      { awaitPromise: true, expression, returnByValue: true },
      this.sessionId
    )) as {
      exceptionDetails?: {
        exception?: { description?: string };
        text?: string;
      };
      result?: { value?: T };
    };
    if (res.exceptionDetails !== undefined) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          "Runtime.evaluate failed"
      );
    }
    return res.result?.value as T;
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
    await this.locator(selector).waitFor(options);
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
      if (Boolean(val)) {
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
        if (idx >= 0) {
          this.responseListeners.splice(idx, 1);
        }
        reject(new Error(`waitForResponse timed out after ${timeout}ms`));
      }, timeout);
      const onRes = (res: TestResponse) => {
        if (check(res)) {
          clearTimeout(timer);
          const idx = this.responseListeners.indexOf(onRes);
          if (idx >= 0) {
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
        if (idx >= 0) {
          this.requestListeners.splice(idx, 1);
        }
        reject(new Error(`waitForRequest timed out after ${timeout}ms`));
      }, timeout);
      const onReq = (req: TestRequest) => {
        if (check(req)) {
          clearTimeout(timer);
          const idx = this.requestListeners.indexOf(onReq);
          if (idx >= 0) {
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
    const res = (await this.send(
      "Page.captureScreenshot",
      {
        ...(options?.fullPage === true ? { captureBeyondViewport: true } : {}),
        format: "png",
      },
      this.sessionId
    )) as { data: string };
    const buf = Buffer.from(res.data, "base64");
    if (options?.path !== undefined) {
      await writeFile(options.path, buf);
    }
    return buf;
  }

  async elementHandleForSteps(steps: unknown[]): Promise<TestElementHandle> {
    const evalRes = (await this.send(
      "Runtime.evaluate",
      {
        expression: `(() => { const isVisible = ${isElementVisibleExpr}; const resolve = ${RESOLVE_STEPS_FN}; return resolve(${JSON.stringify(steps)})[0]; })()`,
        returnByValue: false,
      },
      this.sessionId
    )) as { result?: { objectId?: string } };
    const objectId = evalRes.result?.objectId;
    if (objectId === undefined) {
      throw new Error("elementHandle target element not found");
    }
    return {
      evaluate: async <R, A = undefined>(
        fn: (el: Element, arg: A) => R,
        arg?: A
      ): Promise<R> => {
        const callRes = (await this.send(
          "Runtime.callFunctionOn",
          {
            arguments: arg !== undefined ? [{ value: arg }] : [],
            awaitPromise: true,
            functionDeclaration: `function(arg) { return (${fn.toString()})(this, arg); }`,
            objectId,
            returnByValue: true,
          },
          this.sessionId
        )) as {
          exceptionDetails?: { text?: string };
          result?: { value?: R };
        };
        if (callRes.exceptionDetails !== undefined) {
          throw new Error(callRes.exceptionDetails.text ?? "evaluate failed");
        }
        return callRes.result?.value as R;
      },
    };
  }

  async setInputFilesForSteps(
    steps: unknown[],
    files: (string | TestFilePayload)[]
  ): Promise<void> {
    const evalRes = (await this.send(
      "Runtime.evaluate",
      {
        expression: `(() => { const isVisible = ${isElementVisibleExpr}; const resolve = ${RESOLVE_STEPS_FN}; return resolve(${JSON.stringify(steps)})[0]; })()`,
        returnByValue: false,
      },
      this.sessionId
    )) as { result?: { objectId?: string } };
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

  locator(
    selector: string,
    options?: { hasText?: RegExp | string }
  ): TestLocator {
    return new TestLocator(this, parseCssSteps(selector, options?.hasText));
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

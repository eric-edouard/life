import { expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import { cliEnv, MODEL_ENV } from "../../core/cli-env";
import { logEvents, logFileOf } from "../../core/log";
import { SECRETS } from "../../core/secret";
import { isObject } from "../../core/settings";
import { claudeEnvOf } from "../../models/runtime-auth";
import {
  claudeLoginProblemOf,
  windowsClaudePageOf,
} from "../platform/claude-login-windows";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import {
  authUrlOf,
  challengeOf,
  claudeSignInPageOf,
  codeOf,
  extractClaudeSignInUrl,
  parseClaudeLoginState,
  signInClaude,
  signInOpenRouter,
  waitForOpenRouterCredits,
} from "./provider-sign-in";

test("the challenge is the verifier's SHA-256, base64url without padding", (): void => {
  // RFC 7636's own example.
  expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});

test("the page carries the callback with its state, the challenge, the limit and the key's label", (): void => {
  const url = new URL(
    authUrlOf({ challenge: "a-b_c", port: 51_234, state: "s-t_u" })
  );
  expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
  expect(url.searchParams.get("callback_url")).toBe(
    "http://localhost:51234/life?state=s-t_u"
  );
  expect(url.searchParams.get("code_challenge")).toBe("a-b_c");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("limit")).toBe("20");
  expect(url.searchParams.get("usage_limit_type")).toBe("monthly");
  expect(url.searchParams.get("key_label")).toBe("Life");
});

test("a callback's code is taken only when its state matches; a wrong state is refused", (): void => {
  const right = new URL("http://localhost:1234/life?state=abc&code=the-code");
  expect(codeOf(right, "abc")).toBe("the-code");
  expect(codeOf(right, "wrong")).toBeUndefined();
  expect(
    codeOf(new URL("http://localhost:1234/other?state=abc&code=x"), "abc")
  ).toBeUndefined();
  expect(
    codeOf(new URL("http://localhost:1234/life?state=abc"), "abc")
  ).toBeUndefined();
});

test("a sign-in's wrong state writes no key; its own state's code earns one, kept as a sign-in key", async (): Promise<void> => {
  // The loopback answer is fetched for real; only the exchange to OpenRouter is answered here.
  const realFetch = globalThis.fetch;
  const asked: unknown[] = [];
  const exchange = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (_url: string | URL | Request, init?: RequestInit) => {
        asked.push(JSON.parse(String(init?.body)));
        return Promise.resolve(Response.json({ key: "sk-or-made-up" }));
      },
      // `fetch` also carries `preconnect`; this mock never opens a connection.
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  const printed: string[] = [];
  const said = spyOn(console, "log").mockImplementation((line: string) => {
    printed.push(line);
  });
  try {
    // Its page is printed before it waits, so it is there as the call returns.
    const signIn = signInOpenRouter((url) => console.log(`open: ${url}`));
    const opened = printed[0] ?? "";
    expect(opened.startsWith("open: ")).toBe(true);
    const page = new URL(opened.slice("open: ".length));
    const callback = new URL(page.searchParams.get("callback_url") ?? "");
    const { port } = callback;
    const state = callback.searchParams.get("state");
    // A state that isn't this sign-in's: the page answers, the code is never taken.
    const page1 = await realFetch(
      `http://127.0.0.1:${port}/life?state=not-ours&code=stray`
    );
    expect(page1.status).toBe(200);
    expect(asked).toStrictEqual([]);
    // Its own state, with a code: the exchange mints a key, kept under the name its engine gives.
    const page2 = await realFetch(
      `http://127.0.0.1:${port}/life?state=${state}&code=the-code`
    );
    expect(page2.status).toBe(200);
    expect(await page2.text()).toBe("Back to Life: you can close this tab.");
    expect(await signIn).toStrictEqual({ ok: true });
    expect(asked).toHaveLength(1);
    const exchangeBody = asked[0];
    expect(isObject(exchangeBody)).toBe(true);
    if (!isObject(exchangeBody)) {
      throw new Error("exchange body missing");
    }
    expect(exchangeBody).toMatchObject({
      code: "the-code",
      code_challenge_method: "S256",
    });
    expect(typeof exchangeBody.code_verifier).toBe("string");
    expect(
      JSON.parse(readFileSync(SECRETS.signInKeys, "utf8")) as unknown
    ).toStrictEqual({ OPENROUTER_API_KEY: "sk-or-made-up" });
  } finally {
    exchange.mockRestore();
    said.mockRestore();
    rmSync(SECRETS.signInKeys, { force: true });
  }
});

test("the page Claude Code opens is handed on; its paste-a-code page and anything else is not", (): void => {
  const pageBackTo = (callback: string): string => {
    const page = new URL("https://claude.com/cai/oauth/authorize");
    page.searchParams.set("redirect_uri", callback);
    return page.toString();
  };
  // The page Claude Code 2.1 opens (`BROWSER`): it comes back to the login on this computer.
  const opened = pageBackTo("http://localhost:5000/callback");
  expect(claudeSignInPageOf(`${opened}\n`)).toBe(opened);
  // The page it prints for a browser that didn't open ends on a code to paste, which Life can't take.
  expect(
    claudeSignInPageOf(pageBackTo("https://example.com/code/callback"))
  ).toBeUndefined();
  expect(
    claudeSignInPageOf(pageBackTo("http://127.0.0.1:5000/callback"))
  ).toBeDefined();
  expect(claudeSignInPageOf("https://[x")).toBeUndefined();
  expect(claudeSignInPageOf("file:///etc/passwd")).toBeUndefined();
  expect(claudeSignInPageOf("")).toBeUndefined();
});

test("windows-claude-link: only a Claude authorization URL can reach setup", () => {
  const code = "a".repeat(45);
  const url = `https://claude.ai/oauth/authorize?${code}`;
  expect(windowsClaudePageOf(`${url}\r`)).toBe(url);
  for (const bad of [
    `${url}&next=other`,
    url.replace("claude.ai", "claude.ai.example.test"),
    url.replace("https:", "http:"),
    `secret ${url}`,
    url.replace("/oauth/", "/other/"),
  ]) {
    expect(windowsClaudePageOf(bad)).toBeUndefined();
  }
});

test("a Claude shim cannot claim an installation or disclose its login output", () => {
  expect(parseClaudeLoginState("opening the editor")).toBeUndefined();
  expect(parseClaudeLoginState('{"loggedIn":"false"}')).toBeUndefined();
  expect(parseClaudeLoginState('{"loggedIn":false}')).toBe(false);
  expect(parseClaudeLoginState('{"loggedIn":true}')).toBe(true);
  expect(claudeLoginProblemOf("ETIMEDOUT private-data")).toContain("Anthropic");
  expect(claudeLoginProblemOf("ETIMEDOUT private-data")).not.toContain(
    "private-data"
  );
  expect(claudeLoginProblemOf("private-data")).toBeUndefined();
  expect(claudeLoginProblemOf("Git Bash missing: C:\\secret\\user")).toContain(
    "Git Bash"
  );
  expect(
    claudeLoginProblemOf("Git Bash missing: C:\\secret\\user")
  ).not.toContain("secret");
});

test("cliEnv and claudeEnvOf preserve CLAUDE_CODE_GIT_BASH_PATH with spaces for managed Claude children", () => {
  const prev = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const spaced =
    "C:\\Users\\Sam Example\\AppData\\Local\\LifeApp\\current\\tools\\git\\bin\\bash.exe";
  process.env.CLAUDE_CODE_GIT_BASH_PATH = spaced;
  try {
    expect(cliEnv().CLAUDE_CODE_GIT_BASH_PATH).toBe(spaced);
    expect(claudeEnvOf().CLAUDE_CODE_GIT_BASH_PATH).toBe(spaced);
  } finally {
    if (prev === undefined) {
      delete process.env.CLAUDE_CODE_GIT_BASH_PATH;
    } else {
      process.env.CLAUDE_CODE_GIT_BASH_PATH = prev;
    }
  }
});

test("MODEL_ENV includes GIT_TEMPLATE_DIR and cliEnv forwards empty GIT_TEMPLATE_DIR to silence bundled git warnings", () => {
  expect(MODEL_ENV).toContain("GIT_TEMPLATE_DIR");
  const prev = process.env.GIT_TEMPLATE_DIR;
  process.env.GIT_TEMPLATE_DIR = "";
  try {
    expect(cliEnv().GIT_TEMPLATE_DIR).toBe("");
  } finally {
    if (prev === undefined) {
      delete process.env.GIT_TEMPLATE_DIR;
    } else {
      process.env.GIT_TEMPLATE_DIR = prev;
    }
  }
});

test("signInClaude drains stdout before returning ok when login exits right after emitting the Windows auth URL", async (): Promise<void> => {
  const proc = await import("../../core/proc");
  const program = spyOn(proc, "readProgram").mockReturnValue("/stub/claude");
  let statusCalls = 0;
  const auth = spyOn(proc, "exec").mockImplementation(() => {
    statusCalls += 1;
    return Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout:
        statusCalls === 1
          ? '{"loggedIn":false}'
          : '{"loggedIn":true,"authMethod":"claude.ai"}',
      timedOut: false,
    });
  });
  const url = `https://claude.ai/oauth/authorize?${"a".repeat(48)}`;
  const realSpawn = Bun.spawn;
  const previous = hostPlatform.claudeSignIn;
  hostPlatform.claudeSignIn = hostPlatformFor(true).claudeSignIn;
  Reflect.set(Bun, "spawn", () => ({
    exitCode: 0,
    exited: Promise.resolve(0),
    kill: (): undefined => undefined,
    stderr: new Response("").body,
    stdout: new ReadableStream<Uint8Array>({
      async start(controller): Promise<void> {
        for (let i = 0; i < 4; i++) {
          await Promise.resolve();
        }
        controller.enqueue(new TextEncoder().encode(`${url}\r\n`));
        controller.close();
      },
    }),
  }));
  const opened: string[] = [];
  try {
    expect(
      await signInClaude(new AbortController().signal, (page): void => {
        opened.push(page);
      })
    ).toStrictEqual({ ok: true });
    expect(opened).toStrictEqual([url]);
  } finally {
    hostPlatform.claudeSignIn = previous;
    Reflect.set(Bun, "spawn", realSpawn);
    auth.mockRestore();
    program.mockRestore();
  }
});

test("signInClaude observes a stream failure from claude auth login", async (): Promise<void> => {
  const proc = await import("../../core/proc");
  const notKilled: Awaited<ReturnType<typeof proc.exec>>["killed"] =
    JSON.parse("null");
  const program = spyOn(proc, "readProgram").mockReturnValue("/stub/claude");
  const auth = spyOn(proc, "exec").mockResolvedValue({
    code: 1,
    killed: notKilled,
    stderr: "",
    stdout: '{"loggedIn":false}',
    timedOut: false,
  });
  const realSpawn = Bun.spawn;
  Reflect.set(Bun, "spawn", () => ({
    exitCode: 1,
    exited: Promise.resolve(1),
    kill: (): undefined => undefined,
    stderr: new Response("").body,
    stdout: new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.error(new Error("broken pipe"));
      },
    }),
  }));
  try {
    expect(await signInClaude(new AbortController().signal)).toStrictEqual({
      error:
        "Claude couldn’t open sign-in. Check your connection and try again.",
      ok: false,
    });
    expect(
      logEvents(logFileOf(new Date().toISOString()), "run.error").at(-1)
    ).toMatchObject({
      error: "broken pipe",
      step: "sign-in.claude",
    });
  } finally {
    Reflect.set(Bun, "spawn", realSpawn);
    auth.mockRestore();
    program.mockRestore();
  }
});

test("D4: signInClaude reuses verified signed-in session without spawning browser login and fires onReused", async (): Promise<void> => {
  const proc = await import("../../core/proc");
  const notKilled: Awaited<ReturnType<typeof proc.exec>>["killed"] =
    JSON.parse("null");
  const program = spyOn(proc, "readProgram").mockReturnValue("/stub/claude");
  const auth = spyOn(proc, "exec").mockResolvedValue({
    code: 0,
    killed: notKilled,
    stderr: "",
    stdout: '{"loggedIn":true}',
    timedOut: false,
  });
  let spawned = false;
  let reused = 0;
  const realSpawn = Bun.spawn;
  Reflect.set(Bun, "spawn", () => {
    spawned = true;
    throw new Error("should not spawn browser login when already signed in");
  });
  try {
    expect(
      await signInClaude(new AbortController().signal, undefined, () => {
        reused += 1;
      })
    ).toStrictEqual({ ok: true });
    expect(reused).toBe(1);
    expect(spawned).toBe(false);
  } finally {
    Reflect.set(Bun, "spawn", realSpawn);
    auth.mockRestore();
    program.mockRestore();
  }
});

test("D4: signInOpenRouter aborts during exchange without persisting credentials and cleans up on thrown open()", async (): Promise<void> => {
  rmSync(SECRETS.signInKeys, { force: true });
  const realFetch = globalThis.fetch;
  const controller = new AbortController();
  const exchange = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (_url: string | URL | Request, init?: RequestInit) => {
        // Abort while the exchange request is in flight: even if a response resolves, nothing may be written.
        expect(init?.signal).toBeDefined();
        controller.abort();
        return Promise.resolve(Response.json({ key: "sk-or-never-save" }));
      },
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  const opened: string[] = [];
  try {
    const promise = signInOpenRouter((url) => {
      opened.push(url);
    }, controller.signal);
    const page = new URL(opened[0] ?? "");
    const callback = new URL(page.searchParams.get("callback_url") ?? "");
    const reply = await realFetch(
      `http://127.0.0.1:${callback.port}/life?state=${callback.searchParams.get("state")}&code=late-code`
    );
    expect(reply.status).toBe(200);
    expect(await promise).toStrictEqual({ ok: false });
    expect(existsSync(SECRETS.signInKeys)).toBe(false);

    // Thrown open() cleans up server/timer/listener without hanging.
    await expect(
      signInOpenRouter(() => {
        throw new Error("browser launch failed");
      }, new AbortController().signal)
    ).rejects.toThrow("browser launch failed");
    expect(existsSync(SECRETS.signInKeys)).toBe(false);
  } finally {
    exchange.mockRestore();
    rmSync(SECRETS.signInKeys, { force: true });
  }
});

test("OpenRouter's credits are waited for until some are in; none, an unread balance or a cancel is never done", async (): Promise<void> => {
  const balances = [null, 0, 9.5];
  const read = () => Promise.resolve(balances.shift() ?? null);
  const { signal } = new AbortController();
  expect(await waitForOpenRouterCredits(signal, { everyMs: 1, read })).toEqual({
    ok: true,
  });
  expect(balances).toHaveLength(0);
  expect(
    await waitForOpenRouterCredits(signal, { everyMs: 1, read, tries: 3 })
  ).toEqual({ ok: false });

  const cancelled = new AbortController();
  const waiting = waitForOpenRouterCredits(cancelled.signal, { read });
  await Bun.sleep(1);
  cancelled.abort();
  expect(await waiting).toEqual({ ok: false });
});

test("extractClaudeSignInUrl strips ANSI codes, rejoins wrapped lines, and rejects untrusted or paste-code URLs", (): void => {
  const full =
    "https://claude.com/cai/oauth/authorize?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback&state=xyz_123";
  // ANSI color + OSC 8 wrapper + terminal 80-column line wrap.
  const wrapped = [
    "Browser didn't open? Use the url below to sign in:",
    "\u001b[36mhttps://claude.com/cai/oauth/authorize?client_id=abc&redirect_uri=\u001b[0m",
    "\u001b[36mhttp%3A%2F%2Flocalhost%3A51234%2Fcallback&state=xyz_123\u001b[0m",
    "",
    "Waiting for authentication...",
  ].join("\n");
  expect(extractClaudeSignInUrl(wrapped)).toBe(full);

  // Paste-a-code callback and spoofed hosts are rejected.
  expect(
    extractClaudeSignInUrl(
      "https://claude.com/cai/oauth/authorize?redirect_uri=https%3A%2F%2Fexample.com%2Fcode"
    )
  ).toBeUndefined();
  expect(
    extractClaudeSignInUrl(
      "https://claude.ai.example.test/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback"
    )
  ).toBeUndefined();
  expect(
    extractClaudeSignInUrl(
      "http://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback"
    )
  ).toBeUndefined();
});

test("signInClaude extracts ANSI-wrapped chunked OAuth URL from stderr on macOS without waiting for BROWSER", async (): Promise<void> => {
  const proc = await import("../../core/proc");
  const program = spyOn(proc, "readProgram").mockReturnValue("/stub/claude");
  let statusCalls = 0;
  const auth = spyOn(proc, "exec").mockImplementation(() => {
    statusCalls += 1;
    return Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout:
        statusCalls === 1
          ? '{"loggedIn":false}'
          : '{"loggedIn":true,"authMethod":"claude.ai"}',
      timedOut: false,
    });
  });
  const expected =
    "https://claude.ai/oauth/authorize?client_id=cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2Fcallback&state=state_42";
  const realSpawn = Bun.spawn;
  const previous = hostPlatform.claudeSignIn;
  hostPlatform.claudeSignIn = hostPlatformFor(false).claudeSignIn;
  const exited = Promise.withResolvers<number>();
  let exitCode: number | null = null;
  Reflect.set(Bun, "spawn", () => ({
    get exitCode() {
      return exitCode;
    },
    exited: exited.promise,
    kill: (): undefined => {
      exitCode = 0;
      exited.resolve(0);
      return undefined;
    },
    stdout: new ReadableStream<Uint8Array>({
      start(): void {
        // Stays open like a live CLI listening on loopback.
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      async start(controller): Promise<void> {
        const enc = new TextEncoder();
        controller.enqueue(
          enc.encode(
            "Open this URL:\n\u001b[34mhttps://claude.ai/oauth/authorize?client_id=cli&redirect_uri=\u001b[0m\n"
          )
        );
        await Bun.sleep(10);
        controller.enqueue(
          enc.encode(
            "\u001b[34mhttp%3A%2F%2F127.0.0.1%3A43210%2Fcallback&state=state_42\u001b[0m"
          )
        );
        // Never closes stderr until killed, simulating a live loopback listener without trailing newline.
      },
    }),
  }));
  const opened: string[] = [];
  try {
    const result = await signInClaude(
      new AbortController().signal,
      (page): void => {
        opened.push(page);
      }
    );
    expect(result).toStrictEqual({ ok: true });
    expect(opened).toStrictEqual([expected]);
  } finally {
    hostPlatform.claudeSignIn = previous;
    Reflect.set(Bun, "spawn", realSpawn);
    auth.mockRestore();
    program.mockRestore();
  }
});

test("a failed PKCE exchange cannot persist a key from the error body", async () => {
  const realFetch = globalThis.fetch;
  const exchange = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ key: "sk-or-synthetic" }, { status: 403 })
  );
  try {
    const opened: string[] = [];
    const pending = signInOpenRouter((url) => {
      opened.push(url);
    });
    const callback = new URL(
      new URL(opened[0] ?? "").searchParams.get("callback_url") ?? ""
    );
    callback.searchParams.set("code", "synthetic");
    await realFetch(callback);
    expect(await pending).toMatchObject({ ok: false });
    expect(exchange.mock.calls[0]?.[1]?.redirect).toBe("error");
    expect(existsSync(SECRETS.signInKeys)).toBe(false);
  } finally {
    exchange.mockRestore();
  }
});

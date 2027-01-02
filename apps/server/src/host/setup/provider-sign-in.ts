import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cliEnv } from "../../core/cli-env";
import { MIN } from "../../core/clock";
import { sha256Hasher } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { syncPiOpenRouterAuth } from "../../core/pi-login";
import { exec, isAbortError, sleepAbortable } from "../../core/proc";
import { readOpenRouterKey, writeSignInKey } from "../../core/secret";
import { engineKeys } from "../../models/llm";
import {
  claudeEnvOf,
  claudeInstalled,
  claudeProgram,
  creditsNow,
  readClaudeAuthStatus,
  readClaudeLoginDir,
} from "../../models/runtime-auth";
import { hostPlatform } from "../platform/host-platform";

// The sign-in command: a key or an account made in his own browser, which the setup window runs and reads line by line.
// `open: <url>` is a page it opens in the default browser (the command never opens one), `installing` means Claude Code
// is being installed. Exit 0 is done; anything else failed, with a short reason on stderr.
// Privacy: the OpenRouter code goes to openrouter.ai once, for the key (`/api/v1/auth/keys`); Claude Code's installer is
// downloaded from claude.ai, and its sign-in is its own, in his browser. What they make stays on this Mac
// (`SECRETS.signInKeys`). Turn it off by picking another engine in setup (SECURITY.md, "What leaves the Mac").

const OPENROUTER_AUTH = "https://openrouter.ai/auth";
const OPENROUTER_KEYS = "https://openrouter.ai/api/v1/auth/keys";
const CALLBACK_PATH = "/life";
/** How long he has to allow Life in his browser. */
const WAIT = 10 * MIN;
const PAGE = "Back to Life: you can close this tab.";
/** How often the Claude sign-in looks for its page and its status: often enough that the page opens at once. */
const WAIT_STEP = 500;
/** How often it asks Claude Code whether he is in. */
const STATUS_STEP = 2000;
/** How often it asks OpenRouter whether his credits are in. */
const CREDITS_STEP = 3000;
const AN_HTTPS_PAGE = /^https:\/\/\S+$/u;
const A_LOCAL_CALLBACK = /^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/callback$/u;
const CLAUDE_AUTH_HOSTS = new Set(["claude.ai", "claude.com"]);
const CLAUDE_AUTH_PATHS = new Set(["/oauth/authorize", "/cai/oauth/authorize"]);
const WINDOWS_SINGLE_USE_QUERY = /^\?[A-Za-z0-9_-]{32,160}$/u;
// Strips ANSI CSI (`ESC[...m`) and OSC (`ESC]...BEL|ST`) sequences that CLIs wrap around printed URLs.
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_ESCAPE = new RegExp(
  `${ESC}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\))`,
  "gu"
);
const URL_CONTINUATION = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/u;
const CLAUDE_URL_MATCH = /https:\/\/claude\.(?:ai|com)\/[^\s"'<>]+/gu;
const URL_TRAILING_PUNCTUATION = /[.,;:)>\]'"]+$/u;
/** Bounded per-stream tail buffer so URL extraction never grows unbounded on noisy CLI output. */
const MAX_URL_BUFFER = 8192;
/** Short quiet window before flushing a non-newline-terminated or wrapped URL from a live CLI stream. */
const URL_FLUSH_MS = 60;

/** The verifier's challenge: its SHA-256, base64url without padding. */
export const challengeOf = (verifier: string) =>
  sha256Hasher().update(verifier).digest("base64url");

/** The page he allows Life on: the loopback callback carrying the state, the challenge and the key's label and limit. */
export const authUrlOf = (parts: {
  challenge: string;
  port: number;
  state: string;
}) => {
  const url = new URL(OPENROUTER_AUTH);
  url.searchParams.set(
    "callback_url",
    `http://localhost:${parts.port}${CALLBACK_PATH}?state=${parts.state}`
  );
  url.searchParams.set("code_challenge", parts.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("limit", "20");
  url.searchParams.set("usage_limit_type", "monthly");
  url.searchParams.set("key_label", "Life");
  return url.toString();
};

/** The code a callback carries, only when its state is this sign-in's: a wrong state's code is refused. */
export const codeOf = (url: URL, state: string) =>
  url.pathname === CALLBACK_PATH && url.searchParams.get("state") === state
    ? (url.searchParams.get("code") ?? undefined)
    : undefined;

/** The name OpenRouter's key is stored under: its engine's own key, else the usual one. */
export const openRouterKeyName = () =>
  engineKeys().openrouter?.[0] ?? "OPENROUTER_API_KEY";

/** Avoids TypeScript narrowing `signal.aborted` across awaits while still reading live abort state. */
const isAborted = (signal?: AbortSignal): boolean => signal?.aborted === true;

/** The key the code mints, or none when OpenRouter refused the exchange. */
async function exchangeSignInCode(
  code: string,
  verifier: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (isAborted(signal)) {
    return undefined;
  }
  try {
    const timeout = AbortSignal.timeout(MIN);
    const answered = await fetch(OPENROUTER_KEYS, {
      body: JSON.stringify({
        code,
        code_challenge_method: "S256",
        code_verifier: verifier,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!answered.ok || isAborted(signal)) {
      return undefined;
    }
    const body: unknown = await answered.json();
    const key =
      typeof body === "object" && body !== null && "key" in body
        ? body.key
        : undefined;
    return typeof key === "string" && key !== "" ? key : undefined;
  } catch {
    // A refused, cancelled, or timed-out exchange mints no key; the caller prints the failure.
  }
  return undefined;
}

/** OpenRouter's PKCE sign-in: a loopback server waits for his browser's answer, then the key it mints is kept. */
export async function signInOpenRouter(
  open: (url: string) => void,
  signal?: AbortSignal
): Promise<SignInResult> {
  if (isAborted(signal)) {
    return { ok: false };
  }
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  let code: string | undefined;
  const answer = Promise.withResolvers<void>();
  const timer = setTimeout(() => answer.resolve(), WAIT);
  const onAbort = () => {
    clearTimeout(timer);
    answer.resolve();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const server = Bun.serve({
    fetch: (request) => {
      const found = codeOf(new URL(request.url), state);
      if (found !== undefined && found !== "") {
        code = found;
        clearTimeout(timer);
        answer.resolve();
      }
      return new Response(PAGE, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    const { port } = server;
    if (port === undefined) {
      return {
        error: "OpenRouter: the loopback server didn't listen.",
        ok: false,
      };
    }
    open(authUrlOf({ challenge: challengeOf(verifier), port, state }));
    await answer.promise;
  } finally {
    void server.stop();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  if (isAborted(signal)) {
    return { ok: false };
  }
  if (code === undefined || code === "") {
    return {
      error: "OpenRouter didn’t confirm your sign-in in 10 minutes. Try again.",
      ok: false,
    };
  }
  const key = await exchangeSignInCode(code, verifier, signal);
  if (isAborted(signal)) {
    return { ok: false };
  }
  if (key === undefined || key === "") {
    return { error: "OpenRouter refused the key's exchange.", ok: false };
  }
  writeSignInKey(openRouterKeyName(), key);
  syncPiOpenRouterAuth(undefined, key);
  return { ok: true };
}

const OPENROUTER_KEY_SHAPE = /^sk-or-[A-Za-z0-9_-]{8,512}$/;

/** Saves a manually pasted OpenRouter API key (fallback when browser OAuth hits Cloudflare/Clerk verification). */
export function saveManualOpenRouterKey(rawKey: string): SignInResult {
  const key = rawKey.trim();
  if (!OPENROUTER_KEY_SHAPE.test(key)) {
    return {
      error: "Enter a valid OpenRouter API key starting with sk-or-.",
      ok: false,
    };
  }
  writeSignInKey(openRouterKeyName(), key);
  syncPiOpenRouterAuth(undefined, key);
  return { ok: true };
}

/** Waits until his OpenRouter account holds credits, before Life saves OpenRouter as its AI: the key alone goes there. */
export async function waitForOpenRouterCredits(
  signal: AbortSignal,
  {
    everyMs = CREDITS_STEP,
    read = () => creditsNow(readOpenRouterKey()),
    tries = WAIT / CREDITS_STEP,
  } = {}
): Promise<SignInResult> {
  for (let asked = 0; asked < tries && !signal.aborted; asked += 1) {
    if (((await read()) ?? 0) > 0) {
      return { ok: !signal.aborted };
    }
    try {
      await sleepAbortable(everyMs, signal);
    } catch (error) {
      if (!isAbortError(error)) {
        throw error;
      }
    }
  }
  return { ok: false };
}

/** An npm shim or a desktop app alias cannot complete Claude Code’s browser login. */
async function hasClaudeCode() {
  const program = claudeProgram();
  if (!claudeInstalled(program)) {
    return false;
  }
  if (!hostPlatform.claudeSignIn.checksProgram) {
    return true;
  }
  const status = await exec([program, "auth", "status", "--json"], {
    env: claudeEnvOf(readClaudeLoginDir()),
    timeout: 15_000,
  });
  return typeof parseClaudeLoginState(status.stdout) === "boolean";
}

export function parseClaudeLoginState(stdout: string): boolean | undefined {
  try {
    const status: unknown = JSON.parse(stdout);
    return typeof status === "object" &&
      status !== null &&
      "loggedIn" in status &&
      typeof status.loggedIn === "boolean"
      ? status.loggedIn
      : undefined;
  } catch {
    return undefined;
  }
}

/** Install Claude Code when its native login is unavailable. */
export async function installClaude(
  installing: () => void
): Promise<SignInResult> {
  if (await hasClaudeCode()) {
    return { ok: true };
  }
  installing();
  const installed = await exec(hostPlatform.claudeSignIn.installArgs, {
    env: cliEnv(),
    timeout: WAIT,
  });
  return installed.code === 0 &&
    (!hostPlatform.claudeSignIn.checksProgram || (await hasClaudeCode()))
    ? { ok: true }
    : {
        error: "Claude Code's installer failed.",
        exitCode: installed.code || 1,
        ok: false,
      };
}

/** The page Claude Code's login opens, when it is its own sign-in: one that comes back to the login on this computer
 * (`redirect_uri=http://localhost:<port>/callback`), never the page that ends on a code to paste. Pure. */
export const claudeSignInPageOf = (opened: string): string | undefined => {
  const page = opened.trim();
  if (!(AN_HTTPS_PAGE.test(page) && URL.canParse(page))) {
    return undefined;
  }
  const back = new URL(page).searchParams.get("redirect_uri") ?? "";
  return A_LOCAL_CALLBACK.test(back) ? page : undefined;
};

/** Validates a single candidate URL as an allowed Claude OAuth sign-in page (loopback callback or Windows single-use link). */
function trustedClaudeAuthUrl(raw: string): string | undefined {
  const page = raw.trim().replace(URL_TRAILING_PUNCTUATION, "");
  if (!(AN_HTTPS_PAGE.test(page) && URL.canParse(page))) {
    return undefined;
  }
  const parsed = new URL(page);
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !CLAUDE_AUTH_HOSTS.has(parsed.hostname) ||
    !CLAUDE_AUTH_PATHS.has(parsed.pathname)
  ) {
    return undefined;
  }
  const back = parsed.searchParams.get("redirect_uri") ?? "";
  if (A_LOCAL_CALLBACK.test(back)) {
    return page;
  }
  if (
    parsed.hostname === "claude.ai" &&
    parsed.pathname === "/oauth/authorize" &&
    WINDOWS_SINGLE_USE_QUERY.test(parsed.search)
  ) {
    return page;
  }
  return undefined;
}

/**
 * Extracts a trusted Claude OAuth sign-in URL from raw CLI stdout/stderr text, stripping ANSI escape codes and
 * rejoining URLs wrapped across terminal lines. Pure.
 */
export function extractClaudeSignInUrl(raw: string): string | undefined {
  const clean = raw.replace(ANSI_ESCAPE, "").replaceAll("\r", "");
  const lines = clean.split("\n");
  const joined: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const prev = joined.at(-1);
    if (
      prev !== undefined &&
      trimmed !== "" &&
      /https:\/\/claude\.(?:ai|com)\/[^\s"'<>]+$/u.test(prev) &&
      URL_CONTINUATION.test(trimmed) &&
      !/\.{2,}$/u.test(trimmed) &&
      !trimmed.startsWith("http://") &&
      !trimmed.startsWith("https://")
    ) {
      joined[joined.length - 1] = `${prev}${trimmed}`;
    } else {
      joined.push(line.trimEnd());
    }
  }
  const normalized = joined.join("\n");
  for (const match of normalized.matchAll(CLAUDE_URL_MATCH)) {
    const candidate = trustedClaudeAuthUrl(match[0]);
    if (candidate !== undefined) {
      return candidate;
    }
  }
  return undefined;
}

/** A browser for Claude Code's login that only writes down the page it is given (`BROWSER`, which it honours): Life
 * then opens that page itself and can open it again. macOS only; elsewhere the login opens its own page. */
const pageCatcherOf = (folder: string) => {
  const page = join(folder, "page");
  const browser = join(folder, "browser.sh");
  writeFileSync(
    browser,
    `#!/bin/sh\nprintf '%s' "$1" > '${page}.part' && mv '${page}.part' '${page}'\n`,
    {
      mode: 0o700,
    }
  );
  return { browser, page };
};

/** Claude Code's sign-in in his browser: its own login runs, the page it opens is handed on (Life opens it, and again
 * on his tap), and its status says when he is in. */
export async function signInClaude(
  signal: AbortSignal,
  open?: (url: string) => void,
  onReused?: () => void
): Promise<SignInResult> {
  const program = claudeProgram();
  if (!claudeInstalled(program)) {
    return {
      ok: false,
      error: "Life couldn’t find Claude Code. Reopen Life and try again.",
    };
  }
  const host = hostPlatform.claudeSignIn;
  const loginDir = host.isLoginDirNamed ? readClaudeLoginDir() : undefined;
  if ((await readClaudeAuthStatus(program, loginDir)).loggedIn) {
    onReused?.();
    return { ok: true };
  }
  const folder =
    open && host.isPageCaught
      ? mkdtempSync(join(tmpdir(), "life-claude-sign-in-"))
      : undefined;
  const catcher =
    folder !== undefined && folder !== "" ? pageCatcherOf(folder) : undefined;
  const pageState = { isHandedOn: false };
  const emitPage = (page: string | undefined) => {
    if (
      page !== undefined &&
      open &&
      !pageState.isHandedOn &&
      !signal.aborted
    ) {
      pageState.isHandedOn = true;
      open(page);
    }
  };
  const handOn = () => {
    if (
      pageState.isHandedOn ||
      !(catcher && open && existsSync(catcher.page))
    ) {
      return;
    }
    emitPage(claudeSignInPageOf(readFileSync(catcher.page, "utf8")));
  };
  const login = Bun.spawn([program, "auth", "login", ...host.loginArgs], {
    env: catcher
      ? { ...cliEnv(), BROWSER: catcher.browser }
      : claudeEnvOf(loginDir),
    stderr: "pipe",
    stdin: host.stdin,
    stdout: "pipe",
    windowsHide: true,
  });
  let problem: string | undefined;
  const consume = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    let lineRest = "";
    let urlBuffer = "";
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushUrl = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!pageState.isHandedOn && urlBuffer !== "") {
        emitPage(extractClaudeSignInUrl(urlBuffer));
      }
    };
    const scheduleFlush = () => {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flushUrl, URL_FLUSH_MS);
    };
    const takeLine = (line: string) => {
      const said = host.readLine?.(line);
      problem ??= said?.problem;
      emitPage(said?.page);
    };
    try {
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true });
        urlBuffer = (urlBuffer + text).slice(-MAX_URL_BUFFER);
        const lines = (lineRest + text).split("\n");
        lineRest = lines.pop() ?? "";
        for (const line of lines) {
          takeLine(line);
          // A blank or non-URL line after an earlier URL line signals any terminal line-wrap has finished.
          const trimmed = line.replace(ANSI_ESCAPE, "").trim();
          if (
            !pageState.isHandedOn &&
            urlBuffer.includes("https://claude.") &&
            !trimmed.includes("https://claude.") &&
            (trimmed === "" || !URL_CONTINUATION.test(trimmed))
          ) {
            flushUrl();
          }
        }
        if (!pageState.isHandedOn && urlBuffer.includes("https://claude.")) {
          scheduleFlush();
        }
      }
      const tail = decoder.decode();
      if (tail !== "") {
        urlBuffer = (urlBuffer + tail).slice(-MAX_URL_BUFFER);
        lineRest += tail;
      }
      if (lineRest !== "") {
        takeLine(lineRest);
      }
      flushUrl();
    } finally {
      clearTimeout(flushTimer);
    }
  };
  let isClosing = false;
  const drained = Promise.all([
    consume(login.stdout),
    consume(login.stderr),
  ]).catch((error: unknown): void => {
    if (!isClosing) {
      log("run.error", { ...errorOf(error), step: "sign-in.claude" });
    }
  });
  const stopped = Promise.withResolvers<void>();
  const abort = () => {
    isClosing = true;
    login.kill();
    stopped.resolve();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (let waited = 0; waited < WAIT; waited += WAIT_STEP) {
      await Promise.race([Bun.sleep(WAIT_STEP), stopped.promise, login.exited]);
      if (signal.aborted) {
        return { ok: false };
      }
      if (login.exitCode !== null) {
        await drained;
      }
      handOn();
      if (
        (login.exitCode !== null || waited % STATUS_STEP === 0) &&
        (await readClaudeAuthStatus(program, loginDir)).loggedIn
      ) {
        return { ok: true };
      }
      if (login.exitCode !== null) {
        return {
          ok: false,
          error:
            problem ??
            (pageState.isHandedOn
              ? "Claude didn’t confirm the account. Try again and finish in the browser on this PC."
              : "Claude couldn’t open sign-in. Check your connection and try again."),
        };
      }
    }
    return {
      error: "Claude didn’t confirm your sign-in in 10 minutes. Try again.",
      ok: false,
    };
  } finally {
    isClosing = true;
    login.kill();
    signal.removeEventListener("abort", abort);
    if (folder !== undefined && folder !== "") {
      rmSync(folder, { force: true, recursive: true });
    }
  }
}

export interface SignInResult {
  error?: string;
  exitCode?: number;
  ok: boolean;
}

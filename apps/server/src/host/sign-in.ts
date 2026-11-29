import { createHash, randomBytes } from "node:crypto";
import { delimiter, join } from "node:path";
import { MIN } from "../core/clock";
import { HOME, WINDOWS } from "../core/platform";
import { exec } from "../core/proc";
import { readSignInKeys, writeSignInKey } from "../core/secret";
import { engineKeys } from "../models/llm";

// Keys and accounts a sign-in makes in his browser: OpenRouter's key, and Claude Code's install and sign-in. The host
// reads its stdout line by line: `open: <url>` is a page it opens in the default browser (the command never opens one),
// `installing` means Claude Code is being installed. Exit 0 is done; anything else failed, with a short reason on stderr.

const OPENROUTER_AUTH = "https://openrouter.ai/auth";
const OPENROUTER_KEYS = "https://openrouter.ai/api/v1/auth/keys";
const CALLBACK_PATH = "/life";
/** How long he has to allow Life in his browser. */
const WAIT = 10 * MIN;
const PAGE = "Back to Life: you can close this tab.";

/** The verifier's challenge: its SHA-256, base64url without padding. */
export const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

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
  url.searchParams.set("key_label", "Life");
  return url.toString();
};

/** The code a callback carries, only when its state is this sign-in's: a wrong state's code is refused. */
export const codeOf = (url: URL, state: string) =>
  url.pathname === CALLBACK_PATH && url.searchParams.get("state") === state
    ? (url.searchParams.get("code") ?? undefined)
    : undefined;

/** The name OpenRouter's key is stored under: its engine's own key, else the usual one. */
const openRouterKeyName = () =>
  engineKeys().openrouter?.[0] ?? "OPENROUTER_API_KEY";

/** Where Claude Code's installer puts `claude`: `%USERPROFILE%\\.local\\bin` on Windows, `~/.local/bin` on the Mac. */
const CLAUDE_BIN = join(HOME, ".local", "bin");

/**
 * The environment Claude and its installer run in: his, less every key Life keeps, so a Claude Code on his plan never
 * bills the API instead. Its installer's folder goes first on PATH: this process started before the install has an
 * older PATH, and `claude --version` and `claude auth` must find it at once.
 */
const toolEnv = () => {
  const secret = new Set([
    "ANTHROPIC_API_KEY",
    ...Object.values(engineKeys()).flat(),
    ...Object.keys(readSignInKeys()),
  ]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) => value !== undefined && !secret.has(name)
    )
  ) as Record<string, string>;
  env.PATH = [CLAUDE_BIN, env.PATH].filter(Boolean).join(delimiter);
  return env;
};

/** The key the code mints, or none when OpenRouter refused the exchange. */
async function exchangeOf(code: string, verifier: string) {
  try {
    const answered = await fetch(OPENROUTER_KEYS, {
      body: JSON.stringify({
        code,
        code_challenge_method: "S256",
        code_verifier: verifier,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(MIN),
    });
    const key = (await answered.json()) as { key?: unknown };
    return typeof key.key === "string" && key.key ? key.key : undefined;
  } catch {
    // A refused or timed-out exchange mints no key; the caller prints the failure.
  }
}

/** OpenRouter's PKCE sign-in: a loopback server waits for his browser's answer, then the key it mints is kept. */
async function signInOpenRouter(): Promise<number> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  let code: string | undefined;
  const answer = Promise.withResolvers<void>();
  const timer = setTimeout(() => answer.resolve(), WAIT);
  const server = Bun.serve({
    fetch: (request) => {
      const found = codeOf(new URL(request.url), state);
      if (found) {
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
  const { port } = server;
  if (port === undefined) {
    server.stop(true);
    console.error("OpenRouter: the loopback server didn't listen.");
    return 1;
  }
  console.log(
    `open: ${authUrlOf({ challenge: challengeOf(verifier), port, state })}`
  );
  await answer.promise;
  server.stop(true);
  if (!code) {
    console.error("OpenRouter: no answer in 10 minutes.");
    return 1;
  }
  const key = await exchangeOf(code, verifier);
  if (!key) {
    console.error("OpenRouter refused the key's exchange.");
    return 1;
  }
  writeSignInKey(openRouterKeyName(), key);
  return 0;
}

/** Claude Code's installer, when `claude --version` doesn't run. */
async function installClaude(): Promise<number> {
  if ((await exec(["claude", "--version"], { env: toolEnv() })).code === 0) {
    return 0;
  }
  console.log("installing");
  const installed = await exec(
    WINDOWS
      ? [
          "powershell",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm https://claude.ai/install.ps1 | iex",
        ]
      : ["bash", "-c", "curl -fsSL https://claude.ai/install.sh | bash"],
    { env: toolEnv(), timeout: WAIT }
  );
  if (installed.code !== 0) {
    console.error("Claude Code's installer failed.");
  }
  return installed.code;
}

/** Whether Claude Code is signed in, from its own status. */
async function claudeSignedIn() {
  const status = await exec(["claude", "auth", "status", "--json"], {
    env: toolEnv(),
  });
  try {
    return JSON.parse(status.stdout).loggedIn === true;
  } catch {
    return false;
  }
}

/** Claude Code's sign-in in his browser: its own login runs, and its status says when he is in. */
async function signInClaude(): Promise<number> {
  if (await claudeSignedIn()) {
    return 0;
  }
  const login = Bun.spawn(["claude", "auth", "login"], {
    env: toolEnv(),
    stderr: "ignore",
    stdin: "ignore",
    stdout: "ignore",
  });
  for (let waited = 0; waited < WAIT; waited += 2000) {
    // biome-ignore lint/performance/noAwaitInLoops: the status is polled every 2 s until he signs in
    await Bun.sleep(2000);
    if (await claudeSignedIn()) {
      login.kill();
      return 0;
    }
  }
  login.kill();
  console.error("Claude: no sign-in in 10 minutes.");
  return 1;
}

/** `life sign-in openrouter|claude [install]`: a key or an account made in his browser. */
export const signInCommand = (args: string[]): Promise<number> => {
  const [what, verb] = args;
  if (what === "openrouter") {
    return signInOpenRouter();
  }
  if (what === "claude") {
    return verb === "install" ? installClaude() : signInClaude();
  }
  console.error("usage: bun life sign-in openrouter|claude [install]");
  return Promise.resolve(2);
};

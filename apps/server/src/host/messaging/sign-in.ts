import { createHash, randomBytes } from "node:crypto";
import { Command } from "commander";
import { cliEnv } from "../../core/cli-env";
import { MIN } from "../../core/clock";
import { WINDOWS } from "../../core/platform";
import { exec, readProgram } from "../../core/proc";
import { writeSignInKey } from "../../core/secret";
import { engineKeys } from "../../models/llm";
import { readClaudeAuthStatus } from "../../models/runtime-auth";
import type { ExitSlot } from "../commands/cli-output";
import { setExit } from "../commands/cli-output";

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
export const openRouterKeyName = () =>
  engineKeys().openrouter?.[0] ?? "OPENROUTER_API_KEY";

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
export async function signInOpenRouter(): Promise<number> {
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
    server.stop();
    console.error("OpenRouter: the loopback server didn't listen.");
    return 1;
  }
  console.log(
    `open: ${authUrlOf({ challenge: challengeOf(verifier), port, state })}`
  );
  await answer.promise;
  server.stop();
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

/** Whether Claude Code is on this Mac, as the engine check reads it: `readProgram` gives the bare name back when not. */
const isClaudeFound = () => readProgram("claude") !== "claude";

/** Claude Code's installer, when it isn't on this Mac. */
async function installClaude(): Promise<number> {
  if (isClaudeFound()) {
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
    { env: cliEnv(), timeout: WAIT }
  );
  if (installed.code !== 0) {
    console.error("Claude Code's installer failed.");
  }
  return installed.code;
}

/** Claude Code's sign-in in his browser: its own login runs, and its status says when he is in. */
async function signInClaude(): Promise<number> {
  const program = readProgram("claude");
  if ((await readClaudeAuthStatus(program)).loggedIn) {
    return 0;
  }
  const login = Bun.spawn([program, "auth", "login"], {
    env: cliEnv(),
    stderr: "ignore",
    stdin: "ignore",
    stdout: "ignore",
    windowsHide: true,
  });
  // The host ends this command when he leaves setup: its login ends with it, never left in his browser.
  const ends = () => {
    login.kill();
    process.exit(1);
  };
  process.once("SIGINT", ends);
  process.once("SIGTERM", ends);
  for (let waited = 0; waited < WAIT; waited += 2000) {
    // biome-ignore lint/performance/noAwaitInLoops: the status is polled every 2 s until he signs in
    await Bun.sleep(2000);
    if ((await readClaudeAuthStatus(program)).loggedIn) {
      login.kill();
      return 0;
    }
  }
  login.kill();
  console.error("Claude: no sign-in in 10 minutes.");
  return 1;
}

/** Builds `bun life sign-in` (`openrouter | claude [install]`). Zero options on `sign-in` itself. */
export function buildSignInCommand(slot: ExitSlot): Command {
  const cmd = new Command("sign-in").description(
    "Sign in to OpenRouter or Claude in his browser"
  );
  cmd
    .command("openrouter")
    .description("Sign in to OpenRouter")
    .action(setExit(slot, () => signInOpenRouter()));
  const claude = cmd.command("claude").description("Sign in or install Claude");
  claude
    .command("login", { hidden: true, isDefault: true })
    .description("Sign in to Claude")
    .action(setExit(slot, () => signInClaude()));
  claude
    .command("install")
    .description("Install Claude Code")
    .action(setExit(slot, () => installClaude()));
  return cmd;
}

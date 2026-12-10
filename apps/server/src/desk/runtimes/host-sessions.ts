import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { APIFY_KEY_ENV } from "../../apify/backend";
import { AGENT_ACTS_ENV } from "../../core/agent-acts";
import { cliEnv } from "../../core/cli-env";
import { log } from "../../core/log";
import { AGENT_ACTS, LIFE_CODE_DIR } from "../../core/paths";
import { HAS_LOGIN_SHELL } from "../../core/platform";
import { exec } from "../../core/proc";
import { settings } from "../../core/settings";
import { TERMINAL_ENTRYPOINT } from "../../host/agents/open-session-records";
import { mailedTo } from "../../host/outputs/report";
import { ownMailAddressesNow } from "../../memory/units/sources";
import { SPENDING_STOPS_DIR } from "./plan-spending";
import type { SendFacts } from "./send-guard";
import { SEND_FACTS_ENV, SPENDING_STOPS_ENV } from "./send-guard";

const LOGIN_MARK = "LIFE_LOGIN_ENV_MARK";
let loginEnv: Record<string, string> | undefined;

/**
 * The environment of his login shell (his keys, his PATH), read by running it interactive and login: `env -0` between
 * two markers, so a profile's own output never mixes in. Only an agent of his own Life is given it (`host-sessions.ts`).
 * A failure gives `{}` and is logged without a value, and is tried again next time. Values are never logged or stored.
 * ponytail: read once per desk process, so a change to his shell profile takes effect at the desk's next start;
 * upgrade path: read again when the profile's mtime changes.
 */
async function readLoginEnv() {
  if (loginEnv || !HAS_LOGIN_SHELL) {
    return loginEnv ?? {};
  }
  const shell = process.env.SHELL ?? "/bin/zsh";
  const r = await exec(
    [shell, "-ilc", `printf ${LOGIN_MARK}; env -0; printf ${LOGIN_MARK}`],
    { env: cliEnv(), timeout: 15_000 }
  );
  const [, body] = r.stdout.split(LOGIN_MARK);
  if (r.code !== 0 || body === undefined) {
    log("desk.runtime", { code: r.code, ok: false, what: "login-env" });
    return {};
  }
  const env: Record<string, string> = {};
  for (const entry of body.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) {
      env[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  loginEnv = env;
  return env;
}

// Host-side helpers every desk runtime shares (`claude-sdk-runtime.ts`, `codex-app-runtime.ts`, `pi-runtime.ts`) and
// the door (`desk-door.ts`): his login environment, the send guard's script and facts, whether another process runs a
// session, a session file's folder. Each runtime's own session reads are in its folder: `claude/claude-sessions.ts`,
// `codex/codex-sessions.ts`.

export type SessionState = "running" | "idle" | "gone";

/** Keys Life holds behind his yes (his word of 22 Nov 2026): an agent reaches their service only through a card he answered. */
export const GATED_KEYS = [APIFY_KEY_ENV];

/**
 * His login environment for an agent of his own Life, less `engine`'s keys (passed through, they would move the agent
 * from his subscription to paid API billing) and the gated keys (`GATED_KEYS`).
 */
export const loginEnvLess = async (engine: string[]) =>
  Object.fromEntries(
    Object.entries(await readLoginEnv()).filter(
      ([k]) => !(engine.includes(k) || GATED_KEYS.includes(k))
    )
  );

// ---- the send guard

/** The guard's script: bundled under the app's resources (`scripts/packaging/helper.ts`), the source in a checkout. */
const SEND_GUARD = ["js", "ts"]
  .map((e) =>
    join(
      LIFE_CODE_DIR,
      "apps",
      "server",
      "src",
      "desk",
      "runtimes",
      `send-guard-hook.${e}`
    )
  )
  .find(existsSync);

/** His own addresses, as Mail and his Google accounts know them, and Life's mail to him (resend then goes nowhere without one). */
const readOwnAddresses = () => {
  const to = mailedTo();
  return [...ownMailAddressesNow(), ...(to ? [to] : [])];
};

/** What the guard reads beside a call (`SendFacts`): the hook's environment at each spawn, the door's `/guard`. */
export const readSendFacts = (): SendFacts => ({
  ownAddresses: readOwnAddresses(),
  postRepos: settings().desk?.agentPostRepos ?? [],
});

/** The environment the guard's hook reads (`send-guard-hook.ts`), read at each spawn. Throws with no script: no agent starts unguarded. */
export function guardEnv() {
  if (!SEND_GUARD) {
    throw new Error("Life's send guard is missing: no agent starts unguarded");
  }
  return {
    LIFE_BUN: process.execPath,
    [SEND_FACTS_ENV]: JSON.stringify(readSendFacts()),
    LIFE_SEND_GUARD: SEND_GUARD,
    [SPENDING_STOPS_ENV]: SPENDING_STOPS_DIR,
    [AGENT_ACTS_ENV]: AGENT_ACTS,
  };
}

/** This process's own children: Life's warm sessions (`session-runtime.ts`), never another process holding one. */
export async function readOwnChildren() {
  const { stdout } = await exec(["pgrep", "-P", String(process.pid)]);
  return new Set(stdout.split("\n").filter(Boolean).map(Number));
}

/** Whether a process `pgrep args` finds runs, not one of `own` (this process's children, read when not given). */
export async function isRunByAnother(args: string[], own?: Set<number>) {
  const mine = own ?? (await readOwnChildren());
  const { code, stderr, stdout } = await exec(["pgrep", ...args]);
  // 1: no process; anything else (-1: pgrep could not start) is no answer, never "free".
  if (code !== 0 && code !== 1) {
    throw new Error(`pgrep: ${stderr}`);
  }
  return stdout.split("\n").some((pid) => pid.trim() && !mine.has(Number(pid)));
}

/** A session file's folder field. */
const CWD = /"cwd":("(?:[^"\\]|\\.)*")/;
/** The folder the first of `lines` naming one (`"cwd"`, a top-level field: inside text it is escaped) says. */
export const cwdOf = (lines: string[]) => {
  for (const l of lines) {
    const m = CWD.exec(l);
    if (m?.[1]) {
      return JSON.parse(m[1]) as string;
    }
  }
};

/** Life's Terminal launcher's script, as its command line names it (`pi-terminal.ts`, or `.js` bundled). */
const TERMINAL_LAUNCHER = /\/pi-terminal\.[jt]s(?: |$)/;

/**
 * Whether open-session record `r`'s pid still runs its runtime holder, so a record outliving its process (its pid
 * reused) never ends another: Life's Terminal launcher by its script in the command line, Claude by its program's own
 * name (`comm`), never words anywhere in a command line. One `ps` read.
 */
export async function isSessionHolder(r: { entrypoint: string; pid: number }) {
  const isTerminal = r.entrypoint === TERMINAL_ENTRYPOINT;
  const { stdout } = await exec([
    "ps",
    "-o",
    isTerminal ? "command=" : "comm=",
    "-p",
    String(r.pid),
  ]);
  const line = stdout.trim();
  return isTerminal
    ? TERMINAL_LAUNCHER.test(line)
    : basename(line) === "claude";
}

/** Whether `e` is a file or folder that is not there. */
export const isMissing = (e: unknown) =>
  (e as { code?: string }).code === "ENOENT";

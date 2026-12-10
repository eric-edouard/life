import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MIN, realTime } from "../../../core/clock";
import { linesOf } from "../../../core/files";
import { cliEnv, HOME } from "../../../core/platform";
import { exec, firstLine } from "../../../core/proc";
import { codexExchangesOf } from "../../../core/session-exchanges";
import { CODEX_HOME } from "../../../models/runtime-auth";
import { CODEX_HOME } from "../../../models/providers/codex";
import { cwdOf, isMissing, type SessionState } from "../host-sessions";
import { SEND_GUARD_HOOK } from "../send-guard";
import { codexExchangesOf } from "../../../core/session-exchanges";

// Codex's host sessions: its sign-in, the trust its app server gives Life's hooks, and its rollouts (state, folder,
// exchanges). The runtime is `codex-app-runtime.ts`.

/**
 * Codex's `Runtime.block`: why `<program> login status` fails in the home its sessions run on (his, or Life's own for a
 * second Life), none once signed in. A probe that times out (a loaded Mac) is no sign-out: none, and a Codex that really
 * hangs fails its launch with its own reason.
 */
export async function readCodexBlock(
  program: string,
  isOwn: boolean,
  timeout = 5000
) {
  const r = await exec([program, "login", "status"], {
    env: { ...cliEnv(), ...(isOwn ? {} : { CODEX_HOME }) },
    timeout,
  });
  return r.code === 0 || r.timedOut
    ? undefined
    : `codex login status: ${(r.stdout + r.stderr).trim().slice(-200) || r.code}`;
}

/** Where Codex's `hooks/list` keys the hooks of the session's flags (`-c hooks=...`). */
const SESSION_FLAGS = "/<session-flags>/";
export const CODEX_GUARD_KEY = `${SESSION_FLAGS}config.toml:pre_tool_use:0:0`;
const codexTrust = new Map<
  string,
  Promise<Record<string, { trusted_hash: string }>>
>();

/** `hooks/list`'s answer, as far as the guard reads it. */
interface HookList {
  result?: { data?: { hooks?: { currentHash?: string; key?: string }[] }[] };
}

/** The `-c hooks` TOML entry running `hook` on `event`. */
const codexHookOf = (
  event: string,
  hook: { command: string; matcher: string }
) =>
  `${event}=[{matcher=${JSON.stringify(hook.matcher)},hooks=[{type="command",command=${JSON.stringify(hook.command)}}]}]`;

/** The inner TOML body of Life's Codex hooks: the send guard's before a call, and after it (its act line and the outside-result notice, `send-guard-hook.ts`); shared by trust hashing and startup flags. */
export const codexHooksBody = () =>
  `${codexHookOf("PreToolUse", SEND_GUARD_HOOK)},${codexHookOf("PostToolUse", SEND_GUARD_HOOK)}`;

/** Codex's startup `-c hooks=...` TOML value for Life's hooks. */
const codexHooksToml = () => `{${codexHooksBody()}}`;

/**
 * The trust Codex needs to run Life's hooks, hooks of the session's flags: the hashes `program` gives them (`hooks/list`
 * of its app server), as `hooks.state`, checked at each start: asked again whenever the program changed (an update),
 * else from this process's last answer. Throws when it gives none for the guard: no agent runs unguarded.
 */
export function readCodexHooksTrust(program: string, env = cliEnv()) {
  const at = `${program}@${statSync(program, { throwIfNoEntry: false })?.mtimeMs}`;
  const asked = codexTrust.get(at);
  if (asked) {
    return asked;
  }
  const trust = (async () => {
    const line = await firstLine(
      [program, "app-server", "-c", `hooks=${codexHooksToml()}`],
      [
        {
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "life", version: "0" } },
        },
        { method: "initialized" },
        { id: 2, method: "hooks/list", params: { cwds: [HOME] } },
      ]
        .map((m) => `${JSON.stringify(m)}\n`)
        .join(""),
      (l) => l.includes('"id":2'),
      { env, timeout: 30_000 }
    );
    const hashes = Object.fromEntries(
      ((JSON.parse(line ?? "{}") as HookList).result?.data ?? [])
        .flatMap((d) => d.hooks ?? [])
        .filter((h) => h.key?.startsWith(SESSION_FLAGS) && h.currentHash)
        .map((h) => [h.key, { trusted_hash: h.currentHash as string }])
    );
    if (!hashes[CODEX_GUARD_KEY]) {
      codexTrust.delete(at);
      throw new Error(
        "Codex gave no hash for Life's send guard: no agent starts unguarded"
      );
    }
    return hashes;
  })();
  codexTrust.set(at, trust);
  return trust;
}

/** How long a rollout's open turn counts as his running turn, written to or not. */
const OPEN_FOR = 10 * MIN;

/** Whether a rollout's last turn is open: `task_started` is the last of its turn events (a killed turn leaves one open). */
export const isRolloutTurnOpen = (lines: string[]) =>
  lines
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as { payload?: { type?: string } }];
      } catch {
        return [];
      }
    })
    .findLast((e) =>
      ["task_started", "task_complete", "turn_aborted"].includes(
        e.payload?.type ?? ""
      )
    )?.payload?.type === "task_started";

/** Codex session `ref`'s rollout file, if Codex wrote one (`.zst` once Codex compressed it). */
function codexRolloutOf(ref: string, isOwn: boolean) {
  const sessions = join(isOwn ? join(HOME, ".codex") : CODEX_HOME, "sessions");
  try {
    const path = new Bun.Glob(`*/*/*/rollout-*-${ref}.jsonl{,.zst}`)
      .scanSync(sessions)
      .next().value;
    return path ? join(sessions, path) : undefined;
  } catch (e) {
    if (!isMissing(e)) {
      throw e;
    }
    // no sessions folder yet
  }
}

/** A rollout's lines, decompressed when Codex compressed it. */
const rolloutLinesOf = (file: string) => {
  if (!file.endsWith(".zst")) {
    return linesOf(file);
  }
  const all = new TextDecoder()
    .decode(Bun.zstdDecompressSync(readFileSync(file)))
    .split("\n");
  all.pop();
  return all;
};

/** The folder Codex session `ref` ran in, as its rollout's `session_meta` says; none without one. */
export const readCodexSessionFolder = (ref: string, isOwn: boolean) => {
  const file = codexRolloutOf(ref, isOwn);
  return file ? cwdOf(rolloutLinesOf(file).slice(0, 1)) : undefined;
};

/** Codex session `ref`'s exchanges (`codexExchangesOf`), none when it has no rollout. */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
export async function readCodexExchanges(ref: string, isOwn: boolean) {
  const file = codexRolloutOf(ref, isOwn);
  return file ? codexExchangesOf(rolloutLinesOf(file)) : [];
}

/**
 * Whether Codex session `ref` is running his turn (rollout's last turn open and written within `OPEN_FOR`), idle on
 * disk, or gone.
 */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected state
export async function readCodexSessionState(
  ref: string,
  isOwn: boolean
): Promise<SessionState> {
  const file = codexRolloutOf(ref, isOwn);
  if (!file) {
    return "gone";
  }
  try {
    if (realTime() - statSync(file).mtimeMs >= OPEN_FOR) {
      return "idle";
    }
    return isRolloutTurnOpen(rolloutLinesOf(file)) ? "running" : "idle";
  } catch (e) {
    if (isMissing(e)) {
      return "idle";
    }
    throw e;
  }
}

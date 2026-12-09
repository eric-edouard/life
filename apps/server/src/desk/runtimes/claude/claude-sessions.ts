import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMeasuredCopy } from "../../../core/clock";
import { linesOf } from "../../../core/files";
import { log } from "../../../core/log";
import { exec } from "../../../core/proc";
import { claudeExchangesOf } from "../../../core/session-exchanges";
import { deskClaudeHome, settings } from "../../../core/settings";
import { readOpenSessionRecords } from "../../../host/open-session-records";
import type { Agent } from "../contract";
import {
  cwdOf,
  isMissing,
  isRunByAnother,
  readOwnChildren,
  type SessionState,
} from "../host-sessions";

// Claude Code's host sessions: its transcripts under the desk's login, whether a process holds one, opening and listing
// one in his Claude app, and where a frozen copy's turns go. The runtime is `claude-sdk-runtime.ts`.

/** The session's transcript's path, if Claude wrote one under the desk's login (`deskClaudeHome`). */
export const transcriptOf = (ref: string) => {
  const projects = join(deskClaudeHome(), "projects");
  try {
    const path = new Bun.Glob(`*/${ref}.jsonl`).scanSync(projects).next().value;
    return path ? join(projects, path) : undefined;
  } catch (e) {
    if (!isMissing(e)) {
      throw e;
    }
  }
};

/**
 * Whether a process runs Claude on session `ref`: Claude's own record names a live one (his app, a terminal or the
 * desk's own run, between his turns too, however it was opened; `readOpenSessionRecords`), or a Claude command line
 * names it after a resume or session flag; Life's own warm process is neither. A child naming the id only in a path (a dev server under its scratchpad) is neither.
 * ponytail: a record left by a crash whose pid is reused holds the session until that process ends (a wait, never a loss).
 */
export async function isSessionOpen(ref: string) {
  const own = await readOwnChildren();
  const r = readOpenSessionRecords().get(ref);
  return (
    (r !== undefined && !own.has(r.pid)) ||
    (await isRunByAnother(
      ["-f", `claude.*(--resume|--session-id|-r)[= ]${ref}`],
      own
    ))
  );
}

/** Whether the desk's sessions run on their own login (`desk.claudeLogin`): his Claude app reads only the default one's. */
const isOnOwnLogin = () => settings().desk?.claudeLogin !== undefined;

/** Opens his Claude app (`desk.claudeApp`) on session `ref` by its own import of a CLI session (`claude://resume`), in front or not: `open`'s exit code. */
const openInClaudeApp = async (ref: string, isInFront: boolean) =>
  (
    await exec([
      "open",
      ...(isInFront ? [] : ["-g"]),
      "-a",
      settings().desk?.claudeApp ?? "/Applications/Claude.app",
      `claude://resume?session=${ref}`,
    ])
  ).code;

/**
 * `continue_on_mac`: his Claude app in front on session `ref`. Typing there makes the app keep a process on it, which holds
 * the desk's wakes (`isSessionOpen`) until he leaves it (`takeBackIfLeft`).
 */
export async function continueInClaudeApp(_: Agent, ref: string) {
  if (isOnOwnLogin()) {
    throw new Error(
      "Your agents use another Claude account than your Claude app, so it can't open this session."
    );
  }
  if ((await openInClaudeApp(ref, true)) !== 0) {
    throw new Error("No answer from your Mac");
  }
}

/**
 * Lists session `ref` in his Claude app's sidebar, in the background (his ask of 26 Nov 2026: "I still want all of the
 * agents to appear in the sidebar"), once its transcript exists. The import starts no process (checked live, 26 Nov
 * 2026); only his typing there does, which the desk's session-open rule and take-back handle. Never throws: a failure is logged.
 */
export async function listInClaudeApp(a: Agent, ref: string) {
  if (isOnOwnLogin() || !transcriptOf(ref)) {
    return;
  }
  const code = await openInClaudeApp(ref, false);
  if (code !== 0) {
    log("desk.runtime", { agent: a.id, code, ok: false, what: "list" });
  }
}

/** Claude session `ref`'s exchanges (`claudeExchangesOf`), none when it has no transcript. */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
export async function readClaudeExchanges(ref: string) {
  const file = transcriptOf(ref);
  return file ? claudeExchangesOf(linesOf(file)) : [];
}

/** The bytes of a transcript read for its folder: Claude names it in its first lines. */
const HEAD_BYTES = 256 * 1024;

/** The folder Claude session `ref` ran in, as its transcript says; none without one. */
export const readClaudeSessionFolder = (ref: string) => {
  const file = transcriptOf(ref);
  return file
    ? cwdOf(readFileSync(file).subarray(0, HEAD_BYTES).toString().split("\n"))
    : undefined;
};

/** Whether Claude session `ref` is running elsewhere, idle on disk, or gone. */
export async function readClaudeSessionState(
  ref: string
): Promise<SessionState> {
  // A process running it is his live session (or an orphaned run): never a second one beside it, between turns too.
  if (await isSessionOpen(ref)) {
    return "running";
  }
  return transcriptOf(ref) ? "idle" : "gone";
}

/** The hosts of this Mac's loopback, as `URL.hostname` gives them. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Where a frozen copy's Claude turns go (a question case's replay, `scripts/model-replay.ts`): `ANTHROPIC_BASE_URL` when
 * it is on this Mac's loopback, else none: a remote gateway would get the turns and what the reads answered.
 */
export const replayProxyOf = () => {
  const set = process.env.ANTHROPIC_BASE_URL;
  const host = set && isMeasuredCopy() ? URL.parse(set)?.hostname : undefined;
  return host && LOOPBACK_HOSTS.includes(host) ? set : undefined;
};

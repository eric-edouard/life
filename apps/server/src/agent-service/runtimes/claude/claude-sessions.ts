import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMeasuredCopy } from "../../../core/clock";
import type { LinePage } from "../../../core/file-lines";
import { linesOf, readLinePage } from "../../../core/file-lines";
import { firstFileOf } from "../../../core/files";
import { log } from "../../../core/log";
import { exec } from "../../../core/proc";
import { claudeExchangesOf } from "../../../core/session-exchanges";
import {
  agentServiceClaudeHome,
  isUsingOwnerClaudeLogin,
  settings,
} from "../../../core/settings";
import { readOpenSessionRecords } from "../../../host/agents/open-session-records";
import type { Agent, Usage } from "../contract";
import type { SessionState } from "../host-sessions";
import { cwdOf, isRunByAnother, readOwnChildren } from "../host-sessions";

// Claude Code's host sessions: its transcripts under the agent service's login, whether a process holds one, opening and listing
// one in his Claude app, and where a frozen copy's turns go. The runtime is `claude-sdk-runtime.ts`.

/** The session's transcript's path, if Claude wrote one under the agent service's login (`agentServiceClaudeHome`). */
export const transcriptOf = (ref: string) =>
  firstFileOf(`*/${ref}.jsonl`, join(agentServiceClaudeHome(), "projects"));

/**
 * Whether a process runs Claude on session `ref`: Claude's own record names a live one (his app, a terminal or the
 * agent service's own run, between his turns too, however it was opened; `readOpenSessionRecords`), or a Claude command line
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
 * the agent service's wakes (`isSessionOpen`) until he leaves it (`takeBackIfLeft`).
 */
export async function continueInClaudeApp(_: Agent, ref: string) {
  if (!isUsingOwnerClaudeLogin()) {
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
 * 2026); only his typing there does, which the agent service's session-open rule and take-back handle. Never throws: a failure is logged.
 */
export async function listInClaudeApp(a: Agent, ref: string) {
  if (!(isUsingOwnerClaudeLogin() && transcriptOf(ref) !== undefined)) {
    return;
  }
  const code = await openInClaudeApp(ref, false);
  if (code !== 0) {
    log("desk.runtime", { agent: a.id, code, ok: false, what: "list" });
  }
}

/** Claude session `ref`'s exchanges (`claudeExchangesOf`), none when it has no transcript. */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
export async function readClaudeExchanges(ref: string, page?: LinePage) {
  const file = transcriptOf(ref);
  return file === undefined ? [] : claudeExchangesOf(readLinePage(file, page));
}

/** An answer's `usage`, as Claude's API counts it (cache reads apart, cache writes billed as input). */
export interface AnswerUsage {
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

/** What one answer spent (`u`): no context, which only a running turn reads. */
export const answerSpentOf = (u: AnswerUsage): Usage => ({
  contextFirst: null,
  contextLast: null,
  tokensCached: u.cache_read_input_tokens ?? 0,
  tokensIn: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
  tokensOut: u.output_tokens ?? 0,
});

/** What answers `spent` spent together, with the context of their run's first and last call. */
export const spentTogetherOf = (
  spent: Usage[],
  first: number | null,
  last: number | null
): Usage => {
  const sum = (k: "tokensCached" | "tokensIn" | "tokensOut"): number =>
    spent.reduce((n, u) => n + u[k], 0);
  return {
    contextFirst: first,
    contextLast: last,
    tokensCached: sum("tokensCached"),
    tokensIn: sum("tokensIn"),
    tokensOut: sum("tokensOut"),
  };
};

/** A transcript line, as far as its spend goes. */
interface TranscriptLine {
  message?: { id?: string; usage?: AnswerUsage };
  timestamp?: string;
  type?: string;
}

/** Transcript line `l` read, none when it is no JSON. */
const transcriptLinesOf = (l: string): TranscriptLine[] => {
  try {
    const line: TranscriptLine = JSON.parse(l);
    return [line];
  } catch {
    return [];
  }
};

/**
 * What Claude transcript lines `lines` spent after `since` (ISO; empty: from its start): each answer once (Claude writes
 * one line per content block, each with its answer's id and usage: the last counts); none when none.
 */
export const claudeSpentSinceOf = (
  lines: string[],
  since: string
): Usage | undefined => {
  const sinceMs = since ? Date.parse(since) : Number.NEGATIVE_INFINITY;
  const answers = new Map<string, Usage>();
  for (const e of lines.flatMap(transcriptLinesOf)) {
    if (
      e.type === "assistant" &&
      e.message?.usage &&
      Date.parse(e.timestamp ?? "") > sinceMs
    ) {
      answers.set(
        e.message.id ?? crypto.randomUUID(),
        answerSpentOf(e.message.usage)
      );
    }
  }
  // No context: a file's answers carry none (`answerSpentOf`).
  const [first, ...rest] = answers.values();
  return (
    first &&
    spentTogetherOf([first, ...rest], first.contextFirst, first.contextLast)
  );
};

/** What Claude session `ref` spent after `since`, as its transcript holds it (`claudeSpentSinceOf`); none without one. */
export const readClaudeSpentSince = (
  ref: string,
  since: string
): Usage | undefined => {
  const file = transcriptOf(ref);
  return file === undefined
    ? undefined
    : claudeSpentSinceOf(linesOf(file), since);
};

/** The bytes of a transcript read for its folder: Claude names it in its first lines. */
const HEAD_BYTES = 256 * 1024;

/** The folder Claude session `ref` ran in, as its transcript says; none without one. */
export const readClaudeSessionFolder = (ref: string) => {
  const file = transcriptOf(ref);
  return file === undefined
    ? undefined
    : cwdOf(readFileSync(file).subarray(0, HEAD_BYTES).toString().split("\n"));
};

/** Whether Claude session `ref` is running elsewhere, idle on disk, or gone. */
export async function readClaudeSessionState(
  ref: string
): Promise<SessionState> {
  // A process running it is his live session (or an orphaned run): never a second one beside it, between turns too.
  if (await isSessionOpen(ref)) {
    return "running";
  }
  return transcriptOf(ref) === undefined ? "gone" : "idle";
}

/** The hosts of this Mac's loopback, as `URL.hostname` gives them. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Where a frozen copy's Claude turns go (a question case's replay, `scripts/evals/model-replay.ts`): `ANTHROPIC_BASE_URL` when
 * it is on this Mac's loopback, else none: a remote gateway would get the turns and what the reads answered.
 */
export const replayProxyOf = () => {
  const set = process.env.ANTHROPIC_BASE_URL;
  const host = set && isMeasuredCopy() ? URL.parse(set)?.hostname : undefined;
  return host && LOOPBACK_HOSTS.includes(host) ? set : undefined;
};

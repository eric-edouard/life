import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { CLAUDE_HOME } from "../../core/platform";
import { agentServiceClaudeHome } from "../../core/settings";

// The record of each live process holding an agent's session outside the agent service's runs: Claude's own (`<pid>.json` in
// `~/.claude/sessions`: his app's, a terminal's; the agent service's own runs under its login's, `agentServiceClaudeHome`) and Life's, of a pi session he continues in
// Terminal (`agent-service/runtimes/pi/pi-terminal.ts`, the same shape, `entrypoint` `life-terminal`). Each is gone, or its pid dead,
// once its process ends. One reader for the agent service (whether a session is open, `isSessionOpen`) and the agents' read
// (where it is open, `sessionOpenInOf`).

/** Claude's record folders: his default login's and the agent service's own (`desk.claudeLogin`), once when they are one. */
const claudeSessionsDirs = () =>
  [...new Set([CLAUDE_HOME, agentServiceClaudeHome()])].map((h) =>
    join(h, "sessions")
  );
/** Where Life's Terminal launcher writes its record while pi runs there. */
export const TERMINAL_SESSIONS = join(LIFE_STATE_DIR, "desk", "open-sessions");
/** The `entrypoint` of Life's Terminal launcher's records. */
export const TERMINAL_ENTRYPOINT = "life-terminal";

/** Whether process `pid` runs (EPERM: it runs as someone else). */
const isAlive = (pid: unknown) => {
  try {
    return typeof pid === "number" && process.kill(pid, 0);
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
};

/**
 * A live record: its session, what opened it (`entrypoint`: `claude-desktop`, `cli`, `sdk-ts`, `life-terminal`…), since
 * when, the process holding it, and where its conversation stands (`status`: `busy` while it works, else `idle` or
 * `waiting`) since when (`statusAt`, ms; Life's launcher sets it at each write to the session).
 */
export interface OpenSessionRecord {
  entrypoint: string;
  pid: number;
  sessionId: string;
  since: string | null;
  status: string;
  statusAt: number | null;
}

/** How long a session held open on his Mac must be quiet before Life takes it back for a due wake (his ruling of 22 Nov 2026). */
export const LEFT_AFTER_MS = 10 * MIN;

/** Whether he has left the session record `r` holds: not working, and quiet for `LEFT_AFTER_MS` (no time said: not known, kept). */
export const hasLeftOf = (r: OpenSessionRecord, now: number) =>
  r.status !== "busy" &&
  r.statusAt !== null &&
  now - r.statusAt >= LEFT_AFTER_MS;

/** The live record a record file holds, or none (not one, or its process ended). */
function recordOf(text: string): OpenSessionRecord | undefined {
  const r = JSON.parse(text);
  if (!(typeof r.sessionId === "string" && isAlive(r.pid))) {
    return;
  }
  return {
    entrypoint: String(r.entrypoint ?? ""),
    pid: r.pid,
    sessionId: r.sessionId,
    since:
      typeof r.startedAt === "number"
        ? new Date(r.startedAt).toISOString()
        : null,
    status: String(r.status ?? ""),
    statusAt: typeof r.statusUpdatedAt === "number" ? r.statusUpdatedAt : null,
  };
}

/** Every live record, by session. A record being written or gone is skipped: the next read says. */
export function readOpenSessionRecords(
  dirs = [...claudeSessionsDirs(), TERMINAL_SESSIONS]
) {
  const live = new Map<string, OpenSessionRecord>();
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".json"));
    } catch {
      // no record yet
    }
    for (const n of names) {
      try {
        const r = recordOf(readFileSync(join(dir, n), "utf8"));
        // His app's or a terminal's record wins over the agent SDK's on the same session: it is the one that holds it.
        const had = r && live.get(r.sessionId);
        if (r && !(had && !had.entrypoint.startsWith("sdk-"))) {
          live.set(r.sessionId, r);
        }
      } catch {
        // gone or being written
      }
    }
  }
  return live;
}

/** Where a session the agent service does not run is open: his Claude app, Claude Code elsewhere (a terminal, an editor), or pi in Terminal on his Mac. */
export type SessionOpenIn = "claude_app" | "claude_code" | "terminal";

/** Where a session is open outside the agent service, in words. */
export const OPEN_IN_WORDS: Record<SessionOpenIn, string> = {
  claude_app: "your Claude app",
  claude_code: "Claude Code",
  terminal: "Terminal on your Mac",
};

/**
 * Where record `r` holds its session open, or null for the agent service's own runs (the agent SDK's `sdk-*`, kept between his
 * asks too). ponytail: an orphaned agent service run is `sdk-*` too, and a `claude --resume` with no record is found only by the
 * agent service's `pgrep`; either shows nothing here though the agent service waits on it (its `desk.session_open` line still says so).
 */
export const sessionOpenInOf = (
  r: Pick<OpenSessionRecord, "entrypoint">
): SessionOpenIn | null => {
  if (r.entrypoint.startsWith("sdk-")) {
    return null;
  }
  if (r.entrypoint === TERMINAL_ENTRYPOINT) {
    return "terminal";
  }
  return r.entrypoint === "claude-desktop" ? "claude_app" : "claude_code";
};

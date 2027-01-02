import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { reportToDeveloper, runFailureOf } from "./developer-reporting";
import { linesOf } from "./file-lines";
import { filesIn } from "./files";
import { ROLE_ASKERS } from "./life-names";
import { logWriter } from "./log-line";
import { LIFE_STATE_DIR } from "./paths";

// One structured event log for everything Life does, so any failure can be traced for a year (the nightly drops older days):
// derived/log/YYYY-MM-DD.jsonl, one JSON object per line, written through LogTape (`@logtape/logtape`): `time`, `level`,
// `category` (`["life", process, step…]`), `msg` (LogTape's raw template, its placeholders the line's own fields) and the
// fields. Metadata only: counts, ids, kinds, durations, statuses, an error as `errorOf` keeps it. Never message text,
// quotes, a call's argument values, a body sent or an answer (those live in the sources and memory/); fields named for
// content are dropped before the line is written (`CONTENT`, LogTape's redaction) as a net under every writer.

export const LOG_DIR = join(LIFE_STATE_DIR, "log");

export type LogKind =
  | "matter.carry"
  | "matter.catch"
  | "matter.stale_write"
  | "matter.sweep"
  | "calendar.write"
  | "call-sound.spool.failed"
  | "call-sound.spool.retired"
  | "chat.act"
  | "requestForOwner.push_accepted"
  | "requestForOwner.answered"
  | "requestForOwner.asked"
  | "requestForOwner.withdrawn"
  | "requestForOwner.scheduled"
  | "requestForOwner.unscheduled"
  | "requestForOwner.draft_edited"
  | "backup.staging-cleanup-failed"
  | "browser-turn.step"
  | "agent-service.arrivals"
  | "agent-service.asks"
  | "unlock.try"
  | "spoken.wake"
  | "spoken.direct"
  | "spoken.dropped"
  | "thread.accepted"
  | "agent-service.change"
  | "agent-service.close_deferred"
  | "agent-service.fold"
  | "agent-service.gate"
  | "agent-service.hand_out"
  | "agent-service.intention"
  | "agent-service.move"
  | "agent-service.net"
  | "agent-service.project-git-init"
  | "agent-service.queued"
  | "agent-service.reminder"
  | "agent-service.tell_now"
  | "agent-service.runtime"
  | "agent-service.session_open"
  | "agent-service.session_taken_back"
  | "agent-service.store_step"
  | "agent-service.step_recovered"
  | "agent-service.trust_boundary"
  | "agent-service.turn"
  | "draft.send"
  | "email.sent"
  | "file.read"
  | "mac-link.relay_changed"
  | "matter.icons"
  | "matter.wait_matched"
  | "matter.written"
  | "mcp.call"
  | "memory.deleted"
  | "memory.units"
  | "model.local"
  | "model.retry"
  | "model.run"
  | "offline"
  | "paused_imports.offer"
  | "perf.heap"
  | "perf.span"
  | "photos.describe"
  | "live-voice.context-read-error"
  | "live-voice.detached"
  | "live-voice.interrupted"
  | "live-voice.ended"
  | "live-voice.resumed"
  | "live-voice.exchange-not-kept"
  | "live-voice.hidden-unreadable"
  | "live-voice.news-error"
  | "live-voice.people-unread"
  | "live-voice.plugins-converted"
  | "live-voice.provider-lost"
  | "live-voice.session-error"
  | "live-voice.spent"
  | "live-voice.start-failed"
  | "live-voice.timing"
  | "plugins.event-error"
  | "plugins.host-reply-error"
  | "plugins.skip"
  | "plugins.stdin-write-error"
  | "quota.read"
  | "resource.sample"
  | "run.start"
  | "run.end"
  | "run.error"
  | "run.entered"
  | "settings.agent_selection_converted"
  | "source.read"
  | "sync.pull"
  | "trigger.missed"
  | "voice.write"
  | "watch.exact_alerts"
  | "windows.never-sleep.restore-failed";

/** A run event's line (`run.start`, `run.entered`, `run.end`, `run.error`): every one names its step. */
export interface LogEvent {
  at: string;
  kind: string;
  run?: string;
  step: string;
  [field: string]: unknown;
}

const LOG_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** A `mcp.call` line, as `isReviewCall` (below) reads it. */
export interface Call {
  agent?: string;
  at: string;
  error?: boolean;
  ids?: string[];
  tool?: string;
}

/** derived/log's files, newest first (named by UTC day). */
export const logDays = async (dir = LOG_DIR) =>
  (await filesIn(dir)).filter((n) => LOG_FILE.test(n)).toReversed();

const RawLogLine = z.record(z.string(), z.unknown());

/**
 * One day's events whose kind starts with `kind` (`run.`, `email.sent`). A line that does not parse is skipped: a bad
 * line must never stop a reader (the archive reads its incidents here on start).
 */
export const logEvents = <T = Record<string, unknown> & { at: string }>(
  name: string,
  kind: string,
  dir = LOG_DIR
): T[] => {
  const schema = z.custom<T>();
  return linesOf(join(dir, name))
    .filter((l) => l.includes(`"kind":"${kind}`))
    .flatMap((l) => {
      try {
        const parsed = RawLogLine.safeParse(JSON.parse(l));
        if (!parsed.success) {
          return [];
        }
        const e = parsed.data;
        // A line written through LogTape names its instant `time`; older ones `at`.
        return [schema.parse({ ...e, at: e.at ?? e.time })];
      } catch {
        return [];
      }
    });
};

/** The events of one kind (a prefix: `run.` is every run event) in the newest `days` log files, oldest first. */
export const recentEvents = async <T = LogEvent>(
  days: number,
  kind = "run.",
  dir = LOG_DIR
) =>
  (await logDays(dir))
    .slice(0, days)
    .toReversed()
    .flatMap((n) => logEvents<T>(n, kind, dir));

/** The log file an instant's lines go to: one per UTC day. */
export const logFileOf = (at: string) => `${at.slice(0, 10)}.jsonl`;

let activeLogDir = LOG_DIR;

/** Redirects the process's `log()` writer to `dir` (used by isolated satellite mode before any work runs). */
export const setLogDir = (dir: string): void => {
  activeLogDir = dir;
};

const lifeLine = logWriter("life", (line, time) => {
  try {
    mkdirSync(activeLogDir, { recursive: true });
    appendFileSync(join(activeLogDir, logFileOf(time)), `${line}\n`);
  } catch {
    // Logging must never take the system down; stderr still has it.
    process.stderr.write(`${line}\n`);
  }
});

/**
 * `work`, a run of a model on this Mac (`model`: describer, foundation), as one `model.local` line: its duration, how
 * many requests it held and whether it answered (`isOk`, by default when it did not throw).
 */
export async function timedLocalModel<T>(
  model: string,
  count: number,
  work: () => Promise<T>,
  isOk: (t: T) => boolean = () => true
) {
  const started = performance.now();
  const logged = (isSucceeded: boolean) =>
    log("model.local", {
      count,
      model,
      ms: Math.round(performance.now() - started),
      ok: isSucceeded,
    });
  try {
    const t = await work();
    logged(isOk(t));
    return t;
  } catch (e) {
    logged(false);
    throw e;
  }
}

/** One line of Life's: to the day file of its own instant. */
export function log(kind: LogKind, fields: Record<string, unknown> = {}) {
  lifeLine(kind, fields);
  if (kind === "run.error") {
    reportToDeveloper(LIFE_STATE_DIR, runFailureOf(fields.step));
  }
}

/** Whether a connector call came from one of his agents: its grant has an agent claim that is not a role's (`mcp.call`'s `agent`). */
const isAgent = (agent: unknown) =>
  typeof agent === "string" && !ROLE_ASKERS.includes(agent);
/** A call of his agent's daily review: `read_day` read by the agent, with no error (`shownDays`, read-open-items.ts). */
export const isReviewCall = (e: Call) =>
  e.tool === "read_day" && e.error !== true && isAgent(e.agent);

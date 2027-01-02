import { HOUR, MIN } from "../../core/clock";
import {
  dayNow,
  localDate,
  localTime,
  time,
} from "../../memory/time/zone-store";

// The agents' health (his word of 22 Nov 2026: "an extensive health check of the agents ... that they're really
// listening ... visible on the app for Claude Code"): a verdict per agent and one for the agent service, in plain words, worked out
// when read from what the agents' read already holds (`AgentNow`, its amber), never stored. Pure: the reads are the callers'.

/** Fine; needs attention (it works, something is off); broken (it can't do its job until something changes). */
export type HealthVerdict = "fine" | "attention" | "broken";
export interface Health {
  verdict: HealthVerdict;
  /** Why, in plain words, the broken ones first; none when fine. */
  why: string[];
}

/** Queued events unheard this long: not listening (an event wakes its agent within 20 minutes, `nextWakeOf`). */
const DEAF_AFTER = 30 * MIN;
const DEAF_BROKEN_AFTER = 2 * HOUR;
/** Turns failed in a row: broken. */
const FAILED_BROKEN = 3;

/** What an agent's health reads. */
export interface HealthFacts {
  amber: string[];
  /** Why it can't run, once he was told (`CannotRun`); null: it can, or he was not. */
  cannotRun: string | null;
  failedInARow: number;
  notStarted: string | null;
  runtime: string;
  /** Why its runtime can't run at the agent service's last look (`runtime_block`); null or absent: it ran. */
  runtimeBlock: string | null | undefined;
  status: string;
  /** Its oldest event not yet handed to a turn. */
  waitingSince: string | null | undefined;
}

/** A time as he reads it: its hour today, else its day too. */
const whenOf = (iso: string) =>
  localDate(iso) === dayNow() ? time(iso) : localTime(iso);

/** The amber flags (`amberOf`) as he reads them. */
const amberWords = (flag: string) => {
  const words: Record<string, string> = {
    "deadline late": "Its deadline passed with no turn.",
    "default wait": "Its last turn ended without saying what it waits for.",
    "last turn failed": "Its last turn failed.",
    "turn silent over an hour": "Its turn has been silent for over an hour.",
  };
  return [words[flag] ?? `${flag[0]?.toUpperCase()}${flag.slice(1)}.`];
};

const ofHealth = (broken: string[], attention: string[]): Health => {
  if (broken.length > 0) {
    return { verdict: "broken", why: [...broken, ...attention] };
  }
  return attention.length > 0
    ? { verdict: "attention", why: attention }
    : { verdict: "fine", why: [] };
};

/** An agent's health: only an active one (running or waiting) is judged; stopped and ended are his or done. */
export function agentHealthOf(f: HealthFacts, now: number): Health {
  if (f.status !== "running" && f.status !== "waiting") {
    return { verdict: "fine", why: [] };
  }
  const broken: string[] = [];
  const attention: string[] = [];
  if (
    f.runtimeBlock !== null &&
    f.runtimeBlock !== undefined &&
    f.runtimeBlock !== ""
  ) {
    broken.push(`${f.runtime} can't run: ${f.runtimeBlock}`);
  }
  if (f.cannotRun !== null) {
    broken.push(`It can’t run: ${f.cannotRun}`);
  }
  if (f.notStarted !== null && f.notStarted !== "") {
    broken.push(`It never started: ${f.notStarted}`);
  }
  if (f.failedInARow >= FAILED_BROKEN) {
    broken.push(`Its last ${f.failedInARow} turns failed.`);
  }
  const heard = hearingOf(f, now);
  if (heard) {
    (heard.isBroken ? broken : attention).push(heard.line);
  }
  attention.push(
    ...f.amber
      .filter((x) => x !== "last turn failed" || f.failedInARow < FAILED_BROKEN)
      .flatMap(amberWords)
  );
  return ofHealth(broken, attention);
}

/** Whether what comes for it is heard: events unheard too long. */
function hearingOf(f: HealthFacts, now: number) {
  const waitingSince =
    f.waitingSince !== null &&
    f.waitingSince !== undefined &&
    f.waitingSince !== ""
      ? f.waitingSince
      : undefined;
  const waited =
    waitingSince !== undefined ? now - Date.parse(waitingSince) : 0;
  const since = waitingSince !== undefined ? whenOf(waitingSince) : "";
  return waited > DEAF_AFTER && f.status === "waiting"
    ? {
        isBroken: waited > DEAF_BROKEN_AFTER,
        line: `Not listening: what came for it has waited since ${since}.`,
      }
    : null;
}

/** What the agent service's health reads: whether it is on and readable, its helper, the standing roles. */
export interface AgentServiceHealthFacts {
  agentService: "ok" | "off" | "unreadable";
  helper: "running" | "not running";
  /** The roles that must stand (`standUp`) and have no agent active or stopped. */
  missingRoles: readonly string[];
}

/** The roles the agent service keeps standing from its start (`standUp`). */
export const STANDING_ROLES = ["main"] as const;

const ROLE_WORDS: Record<string, string> = {
  main: "No main session: Ask Life can't answer.",
};

/** The agent service's own health, beside each agent's: off, unreadable, its helper down, a standing role missing. */
export function agentServiceHealthOf(f: AgentServiceHealthFacts): Health {
  if (f.agentService === "off") {
    return { verdict: "broken", why: ["Run agents is off."] };
  }
  if (f.agentService === "unreadable") {
    return {
      verdict: "broken",
      why: ["Life can’t read agent data."],
    };
  }
  return ofHealth(
    [
      ...(f.helper === "running"
        ? []
        : ["Life isn’t running your agents on the Mac."]),
      ...f.missingRoles.map((r) => ROLE_WORDS[r] ?? `No ${r} agent.`),
    ],
    []
  );
}

import { HOUR } from "../../core/clock";
import type { OverviewNode } from "../../wire/overview";
import type { BrowserReadiness } from "../platform/browser-probe";
import type { ToolHealth } from "../platform/project-tools";
import {
  clockOf,
  dayWordsOf,
  momentOf,
  overviewNodeOf,
  shortMomentOf,
  withoutDetails,
} from "./overview-words";

export type { AIRead } from "./life-nodes-ai";
export { aiNodeOf } from "./life-nodes-ai";
export type { HelpersRead } from "./life-nodes-backup";
export { backupNodeOf, helperNodesOf } from "./life-nodes-backup";

// The right side of the overview: what Life does with what comes in. Pure, from facts already read: an absent one could
// not be read, and is "Unknown" or left out.

/** A review older than this is late: one runs each night. */
const LATE_MS = 48 * HOUR;

const seeAll = (layer: "agents" | "memory") => ({
  does: { kind: "activity" as const, layer },
  words: "See all",
});
const page = (words: string, name: string) => ({
  does: { kind: "page" as const, page: name },
  words,
});
const retry = (part: string) => ({
  does: { kind: "retry" as const, part },
  words: "Try again",
});

const unknownFact = (label: string, value: string | undefined) => ({
  label,
  value: value ?? "Unknown",
});

// ── memory ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface MemoryRead {
  changes?: readonly { changedAt: string; id: string; title: string }[];
  /** When Life last captured new data (voice/archive), surfaced alongside nightly failures. */
  lastCaptureAt?: string | null;
  /** Absent when Life's own status could not be read. */
  nights?: {
    /** The nightly report's email failed (`readReportDelivery`): said apart from whether memory itself succeeded. */
    isReportUnsent?: true;
    /** The last full review that failed, when none has succeeded since. */
    failedAt: string | null;
    nextAt: string;
    okAt: string | null;
  };
  now: Date;
  people?: number;
  watcher?: "off" | "ok" | "stopped" | "unknown";
}

const MEMORY = {
  about: "Facts about your days, people and plans, taken from your sources.",
  group: 0,
  icon: "memory",
  id: "memory",
  name: "Memory",
};

/** Whether Life never reviewed a day yet: it was just installed. */
export const isNewMemory = (r: MemoryRead) =>
  r.nights !== undefined &&
  r.nights.okAt === null &&
  r.nights.failedAt === null &&
  r.watcher !== "stopped";

const memoryStateOf = (
  r: MemoryRead
): Pick<OverviewNode, "action" | "health" | "line" | "status"> => {
  if (r.watcher === "stopped") {
    return {
      action: retry("watch"),
      health: "broken",
      line: "Stopped",
      status: "Life stopped checking your sources. What it saved is safe.",
    };
  }
  if (r.nights === undefined || r.watcher === undefined) {
    return {
      action: seeAll("memory"),
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check your memory just now.",
    };
  }
  const { failedAt, okAt } = r.nights;
  if (failedAt !== null) {
    const isRepeated =
      okAt === null || Date.parse(failedAt) - Date.parse(okAt) > 36 * HOUR;
    return {
      action: seeAll("memory"),
      health: "broken",
      line: okAt === null ? "Stopped" : shortMomentOf(okAt, r.now),
      status: isRepeated
        ? "The last nightly reviews didn’t finish. New messages are still saved."
        : "The last nightly review didn’t finish. New messages are still saved.",
    };
  }
  // One runs each night: none for two days means they stop before their end, which leaves no failure behind.
  if (okAt !== null && r.now.getTime() - Date.parse(okAt) > LATE_MS) {
    return {
      action: seeAll("memory"),
      health: "broken",
      line: shortMomentOf(okAt, r.now),
      status: `The last full review was on ${dayWordsOf(okAt, r.now)}. New messages are still saved.`,
    };
  }
  if (r.nights.isReportUnsent === true) {
    return {
      action: seeAll("memory"),
      health: "broken",
      line: "Mail failed",
      status:
        "Memory is up to date, but the nightly report email couldn’t be sent.",
    };
  }
  return {
    action: seeAll("memory"),
    health: "ok",
    line: "Up to date",
    status: "Up to date",
  };
};

/** "Tomorrow around 5:00"; "Soon" once its hour has come. */
const nextReviewOf = (nextAt: string, now: Date) =>
  Date.parse(nextAt) <= now.getTime()
    ? "Soon"
    : `${dayWordsOf(nextAt, now)} around ${clockOf(nextAt)}`;

export function memoryNodeOf(r: MemoryRead): OverviewNode {
  if (isNewMemory(r)) {
    return overviewNodeOf({
      ...MEMORY,
      health: "ok",
      line: "Getting started",
      status: "Reading what you connected",
    });
  }
  const recent = (r.changes ?? []).map((c) => ({
    id: c.id,
    isFailure: false,
    when:
      dayWordsOf(c.changedAt, r.now) === "Today"
        ? clockOf(c.changedAt)
        : dayWordsOf(c.changedAt, r.now),
    words: withoutDetails(c.title),
  }));
  return overviewNodeOf({
    ...MEMORY,
    ...memoryStateOf(r),
    facts: [
      unknownFact("People", r.people?.toString()),
      ...(r.nights === undefined
        ? []
        : [
            {
              label: "Full review",
              value:
                r.nights.okAt === null
                  ? "Not finished yet"
                  : momentOf(r.nights.okAt, r.now),
            },
            ...(r.nights.failedAt !== null &&
            typeof r.lastCaptureAt === "string"
              ? [
                  {
                    label: "Last capture",
                    value: momentOf(r.lastCaptureAt, r.now),
                  },
                ]
              : []),
            ...(r.nights.isReportUnsent === true
              ? [{ label: "Report email", value: "Failed" }]
              : []),
            {
              label: "Next review",
              value: nextReviewOf(r.nights.nextAt, r.now),
            },
          ]),
    ],
    recent,
    recentTitle: recent.length > 0 ? "Recent changes" : null,
  });
}

// ── agents ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface UnreadyAgent {
  kind: "missing_cli" | "not_ready";
  provider: string;
  scope: "agents" | "ask_life" | "both";
}

export interface AgentsRead {
  /** Readiness of Life's isolated Stagehand browser (idle is normal). */
  browserReadiness?: BrowserReadiness;
  /** The accounts Ask Life and agents can't be shown ready on, one entry per account. */
  unreadyAgents?: readonly UnreadyAgent[];
  tools?: ToolHealth;
  /** What they run on, by the name he knows. */
  agentAI?: string;
  now: Date;
  /** Open requests for his answer. */
  waiting?: number;
  /** Absent when the agents' store could not be read. */
  work?:
    /** `isPaused`: he turned it off himself; absent, it was never set up. */
    | { isPaused?: boolean; state: "off" }
    | { state: "stopped" }
    | {
        ended: readonly {
          at: string;
          id: string;
          isFailure: boolean;
          title: string;
        }[];
        state: "on";
        today: number;
        working: number;
      };
}

const AGENTS = {
  about:
    "They draft replies and do research. They ask before sending a message, unless you told them to just send.",
  group: 0,
  icon: "agents",
  id: "agents",
  name: "Agents",
};

const UNREADY_SCOPES = {
  agents: "Agents",
  ask_life: "Ask Life",
  both: "Ask Life and Agents",
};

/** Only a missing program is proven: T3's list of ready accounts never says why one isn't on it. */
const unreadyLineOf = ({ kind, provider, scope }: UnreadyAgent) =>
  kind === "missing_cli"
    ? `${provider} isn’t installed for ${UNREADY_SCOPES[scope]}.`
    : `Life couldn’t confirm that ${provider} is ready for ${UNREADY_SCOPES[scope]}.`;

const toolProblems = {
  desktop: "Life can’t control apps on this computer.",
  project: "Some tools for building projects aren’t working.",
  skills: "Life can’t read all its built-in skills.",
  unknown: "Life couldn’t check all its agent tools just now.",
};

export function agentsNodeOf(r: AgentsRead): OverviewNode {
  const node = agentWorkNodeOf(r);
  if (r.work?.state === "stopped") {
    return node;
  }
  const unready = r.unreadyAgents ?? [];
  if (r.work?.state === "on" && unready.length > 0) {
    return {
      ...node,
      // The agents' own accounts, never `ai`: that one sets up memory, which he may have left for later.
      action: page("Open AI accounts", "agents"),
      health: "broken",
      line: unready.every((u) => u.kind === "missing_cli")
        ? "CLI missing"
        : "Not ready",
      status: unready.map(unreadyLineOf).join(" "),
    };
  }
  if (r.tools && r.tools !== "ok") {
    const unknown = r.tools === "unknown";
    return {
      ...node,
      action: r.work?.state === "off" ? null : node.action,
      health: unknown ? "unknown" : "broken",
      line: unknown ? "Tools unchecked" : "Tools broken",
      status: toolProblems[r.tools],
    };
  }
  if (r.work?.state === "on" && r.browserReadiness === "unavailable") {
    return {
      ...node,
      action: null,
      health: "broken",
      line: "Browser broken",
      status: "Life’s isolated browser isn’t ready.",
    };
  }
  if (r.work?.state === "on" && r.browserReadiness === "unknown") {
    return {
      ...node,
      action: null,
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check its browser just now.",
    };
  }
  return node;
}

function agentWorkNodeOf(r: AgentsRead): OverviewNode {
  const waiting = unknownFact(
    "Waiting for your answer",
    r.waiting === 0 ? "Nothing" : r.waiting?.toString()
  );
  const facts = [
    waiting,
    ...(r.agentAI === undefined
      ? []
      : [{ label: "Agent AI", value: r.agentAI }]),
  ];
  const { work } = r;
  if (work === undefined) {
    return overviewNodeOf({
      ...AGENTS,
      action: seeAll("agents"),
      facts: [waiting],
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check your agents just now.",
    });
  }
  if (work.state === "off" && work.isPaused === true) {
    return overviewNodeOf({
      ...AGENTS,
      // No setup page undoes his own pause.
      action: null,
      health: "off",
      line: "Off",
      status:
        "You turned agents off. To turn them on, open Settings › Automation in the Life app.",
    });
  }
  if (work.state === "off") {
    return overviewNodeOf({
      ...AGENTS,
      action: page("Turn on", "ai"),
      health: "off",
      line: "Off",
      status: "Agents are off. Life still remembers everything.",
    });
  }
  if (work.state === "stopped") {
    return overviewNodeOf({
      ...AGENTS,
      action: retry("agent-service"),
      facts,
      health: "broken",
      line: "Stopped",
      status: "Agents stopped. Their work waits until they start again.",
    });
  }
  const recent = work.ended.map((t) => {
    const day = dayWordsOf(t.at, r.now);
    const isToday = day === "Today";
    return {
      id: t.id,
      isFailure: t.isFailure,
      when: t.isFailure
        ? `Failed ${["Today", "Yesterday"].includes(day) ? day.toLowerCase() : day}`
        : isToday
          ? clockOf(t.at)
          : day,
      words: withoutDetails(t.title),
    };
  });
  const { today, working } = work;
  const isIdle = today === 0 && working === 0;
  return overviewNodeOf({
    ...AGENTS,
    action: isIdle && recent.length === 0 ? null : seeAll("agents"),
    facts,
    health: "ok",
    line: isIdle
      ? "Ready"
      : working > 0
        ? `${working} working now`
        : `${today} done today`,
    recent,
    recentTitle: recent.length > 0 ? "Recent work" : null,
    status: isIdle
      ? "Ready"
      : working > 0
        ? `${working} working now`
        : "None working now",
  });
}

// ── phone ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PhoneRead {
  /** When the phone last reported; null before it ever did; absent when it could not be read. */
  heardAt?: string | null;
  isPaired?: boolean;
  /** True when the owner skipped optional remote access setup (`setupSkipped` includes `"reach"`). */
  isRemoteSkipped?: boolean;
  now: Date;
  /** Absent when it could not be proven either way. */
  remote?: "none" | "on" | "stopped";
}

const REMOTE = { none: "Not set up", on: "On", stopped: "Stopped" };

export function phoneNodeOf(r: PhoneRead): OverviewNode {
  const base = {
    about:
      "The Life app on your iPhone. It reaches this Mac from anywhere, as long as the Mac is awake.",
    facts: [
      ...(typeof r.heardAt === "string"
        ? [{ label: "Last heard from", value: momentOf(r.heardAt, r.now) }]
        : r.isPaired === true && r.heardAt === undefined
          ? [unknownFact("Last heard from", undefined)]
          : []),
      unknownFact("Remote access", r.remote && REMOTE[r.remote]),
    ],
    group: 1,
    icon: "iphone",
    id: "phone-app",
    name: "Phone",
  };
  if (r.isPaired === undefined) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check your phone just now.",
    });
  }
  if (!r.isPaired) {
    return overviewNodeOf({
      ...base,
      action: page("Pair your phone", "pair"),
      health: "off",
      line: "Not paired",
      status: "No phone is paired yet.",
    });
  }
  if (r.remote === "stopped") {
    return overviewNodeOf({
      ...base,
      action: page("Open web address", "address"),
      health: "broken",
      line: "Stopped",
      status:
        "Life’s web address stopped working, so your apps can’t reach this Mac from outside.",
    });
  }
  // "Connected" is claimed only once the phone reported.
  const words = typeof r.heardAt === "string" ? "Connected" : "Paired";
  return overviewNodeOf({
    ...base,
    action: page("Connect a phone", "pair"),
    ...(r.remote === "none" && r.isRemoteSkipped !== true
      ? {
          controls: [
            {
              choices: [
                {
                  confirm: null,
                  does: { kind: "page", page: "address" },
                  id: "open",
                  label: "Set up",
                },
              ],
              detail: "Reach Life from outside your network.",
              fix: null,
              id: "web-address",
              label: "Web address",
              look: "button",
              now: null,
            },
          ],
        }
      : {}),
    health: "ok",
    line: words,
    status: words,
  });
}

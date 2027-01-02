import { HOUR } from "../../core/clock";
import { providerStatusOf } from "../../models/llm";
import { formatLocalReset, isActiveReset } from "../../wire/main-session-wire";
import type { OverviewNode } from "../../wire/overview";
import { backupProblemOf } from "../health/backup-status";
import type { BrowserReadiness } from "../platform/browser-probe";
import type { ToolHealth } from "../platform/project-tools";
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import {
  clockOf,
  dayWordsOf,
  momentOf,
  moneyOf,
  overviewNodeOf,
  shortMomentOf,
  withoutDetails,
} from "./overview-words";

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
      action: page("Open phone setup", "pair"),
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
    health: "ok",
    line: words,
    status: words,
  });
}

// ── AI ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface AIRead {
  isDeferred?: boolean;
  /** The accounts and what is left on them; absent when they could not be read. */
  accounts?: AIAccountsOverview;
  /** OpenRouter's prepaid dollars left; absent when unknown or with another engine. */
  creditUsd?: number;
  engine: { label: string; privacy: string };
  /** The memory's AI as an integration; absent when it could not be read. */
  integration?: {
    isOffline: boolean;
    isUnread?: true;
    isWaiting: boolean;
    /** It waits on nothing but its credit: with an unread balance, that proves nothing. */
    isWaitingOnCredit?: boolean;
    /** Its key stopped being accepted: what to do about it, in its card's words. */
    keyRefusedWhy?: string;
  };
  /** Whether Life read anything yet: before, nothing is said of money. */
  isNew: boolean;
  now: Date;
  spending?: {
    agentsUsd: number;
    isFloor: boolean;
    isSpeechFloor: boolean;
    memoryUsd: number;
    paidTodayUsd: number;
    paidUsd: number;
    speechUsd: number;
    webSearchUsd: number;
  };
  zone: string;
}

type Account = OverviewNode["accounts"][number];

/** "18:00", "tomorrow at 9:00": when an account's allowance is whole again. */
const resetOf = (r: AIRead, resetsAt: string | undefined) =>
  isActiveReset(resetsAt, r.now)
    ? formatLocalReset(resetsAt, r.zone, r.now)?.replace(/^today at /, "")
    : undefined;

const resetWordsOf = (reset: string | undefined) =>
  reset === undefined
    ? ""
    : `Resets ${/^\d/.test(reset) ? `at ${reset}` : reset}`;

/** An account with a real full: how much of it is left. Unknown has no bar. */
function planOf(
  r: AIRead,
  own: Pick<Account, "isAgents" | "name" | "use">,
  usage:
    | { resetsAt?: string | undefined; usedPercent?: number | undefined }
    | undefined
): Account {
  const used = usage?.usedPercent;
  if (used === undefined) {
    return { ...own, left: "Unknown", level: null, words: "" };
  }
  const left = Math.min(100, Math.max(0, Math.round(100 - used)));
  return {
    ...own,
    left: left === 0 ? "Used up" : `${left}% left`,
    level: left / 100,
    words: resetWordsOf(resetOf(r, usage?.resetsAt)),
  };
}

/** The window that holds an account back: the one most used. */
const tightestOf = (
  accounts: AIAccountsOverview["accounts"],
  instanceId: string | undefined
) =>
  accounts
    ?.find((a) => a.instanceId === instanceId)
    ?.windows.filter((w) => w.usedPercent !== undefined)
    .toSorted((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];

function agentAccountsOf(r: AIRead): Account[] {
  if (r.accounts === undefined) {
    return [];
  }
  const { accounts, agents, askLife } = r.accounts;
  const users = [
    { of: agents, use: "Agent AI" },
    { of: askLife, use: "Ask Life" },
  ].filter(
    ({ of }, at, all) =>
      of.hasNoAccount !== true &&
      of.instanceId !== undefined &&
      all.findIndex((x) => x.of.instanceId === of.instanceId) === at
  );
  return users.map(({ of, use }) =>
    planOf(
      r,
      {
        isAgents: true,
        name:
          accounts?.find((a) => a.instanceId === of.instanceId)?.label ??
          of.effective,
        use,
      },
      tightestOf(accounts, of.instanceId)
    )
  );
}

/** Keep an inconclusive account check separate from an empty balance, even beside an older credit read. */
const isAccountUnread = (r: AIRead) =>
  r.integration?.isUnread === true ||
  (r.integration?.isWaiting === true &&
    r.integration.isWaitingOnCredit === true &&
    (r.creditUsd === undefined || r.creditUsd > 0));

function memoryAccountOf(r: AIRead): Account[] {
  if (r.isDeferred === true || r.accounts === undefined) {
    return [];
  }
  const { engine, usage } = r.accounts.memory;
  const own = { isAgents: false, name: r.engine.label, use: "Memory AI" };
  if (providerStatusOf(engine).isPrepaid) {
    return [
      {
        ...own,
        left:
          r.creditUsd === undefined || isAccountUnread(r)
            ? "Unknown"
            : `${moneyOf(Math.max(0, r.creditUsd))} left`,
        level: null,
        words: "Prepaid credit",
      },
    ];
  }
  return [planOf(r, own, usage)];
}

const atLeast = (isFloor: boolean, usd: number) =>
  `${isFloor ? "At least " : ""}${moneyOf(usd)}`;

function moneyFactsOf(r: AIRead): OverviewNode["facts"] {
  if (r.spending === undefined) {
    return [unknownFact("Paid this month", undefined)];
  }
  const s = r.spending;
  return [
    { label: "Memory", value: atLeast(s.isFloor, s.memoryUsd) },
    ...(s.webSearchUsd > 0
      ? [{ label: "Web search", value: moneyOf(s.webSearchUsd) }]
      : []),
    ...(s.agentsUsd > 0
      ? [{ label: "Agents", value: moneyOf(s.agentsUsd) }]
      : []),
    ...(s.speechUsd > 0
      ? [
          {
            label: "Speech, estimated",
            value: atLeast(s.isSpeechFloor, s.speechUsd),
          },
        ]
      : []),
  ];
}

function aiProblemOf(
  r: AIRead,
  accounts: readonly Account[]
): Pick<OverviewNode, "line" | "status"> | undefined {
  const { label } = r.engine;
  if (r.integration?.keyRefusedWhy !== undefined) {
    return { line: "Key refused", status: r.integration.keyRefusedWhy };
  }
  if (r.creditUsd !== undefined && r.creditUsd <= 0) {
    return {
      line: "Used up",
      status: `Your ${label} credit is used up. New messages wait until you add more.`,
    };
  }
  if (r.integration?.isWaiting === true && !isAccountUnread(r)) {
    return {
      line: "Finish setup",
      status: `${label} isn’t set up. New messages wait until it is.`,
    };
  }
  if (r.integration?.isOffline === true) {
    return {
      line: "No answer",
      status: `Life can’t reach ${label} right now. New messages wait until it can.`,
    };
  }
  const empty = accounts.find((a) => a.isAgents && a.level === 0);
  if (!empty) {
    return undefined;
  }
  const until = empty.words.replace(/^Resets (at )?/, "");
  return {
    line: "Used up",
    status: `${empty.name} is used up${until === "" ? "" : ` until ${until}`}. ${empty.use === "Ask Life" ? "Ask Life waits" : "Agents wait"} until then.`,
  };
}

export function aiNodeOf(r: AIRead): OverviewNode {
  const accounts = r.isNew
    ? []
    : [...memoryAccountOf(r), ...agentAccountsOf(r)];
  const base = {
    accounts,
    action: page("Change AI", "ai"),
    facts: r.isNew
      ? [{ label: "Memory AI", value: r.engine.label }]
      : moneyFactsOf(r),
    group: 2,
    icon: "brain",
    id: "ai",
    name: "AI usage",
    privacy: r.engine.privacy,
  };
  if (r.isDeferred === true) {
    return overviewNodeOf({
      ...base,
      action: page("Choose AI", "ai"),
      health: "broken",
      line: "Not set up",
      status: "Choose an AI account to start memory.",
    });
  }
  const problem = aiProblemOf(r, accounts);
  if (problem) {
    return overviewNodeOf({ ...base, ...problem, health: "broken" });
  }
  if (r.integration === undefined || isAccountUnread(r)) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not checked",
      status: `Life couldn’t check ${r.engine.label} just now.`,
    });
  }
  const paused = r.accounts?.memory;
  if (paused?.isPausedReserve === true) {
    const until = resetOf(r, paused.usage?.resetsAt);
    return overviewNodeOf({
      ...base,
      health: "ok",
      line: "Waiting",
      status: `Memory waits${until === undefined ? "" : ` until ${until}`}, to leave you the rest of your plan.`,
    });
  }
  const { spending } = r;
  return overviewNodeOf({
    ...base,
    health: "ok",
    line:
      spending === undefined || r.isNew || spending.paidTodayUsd === 0
        ? "Ready"
        : `${moneyOf(spending.paidTodayUsd)} today`,
    status:
      spending === undefined || r.isNew
        ? "Ready"
        : `Paid this month: ${atLeast(spending.isFloor, spending.paidUsd)}`,
  });
}

// ── backup ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BackupRead {
  /** Absent when its state could not be read. */
  backup?: {
    bytes?: number;
    error?: string;
    isOn: boolean;
    okAt?: string;
    snapshot?: string;
    verifiedAt?: string;
    verifiedHostId?: string;
    verifiedSnapshot?: string;
    verifyError?: string;
  };
  /** Stable id of THIS computer (`readOrCreateHostId`): a backup verified on another computer is never shown as verified here. */
  hostId?: string;
  /** He switched it off and kept its disk: never "choose a disk". */
  isPaused?: boolean;
  now: Date;
}

const sizeOf = (bytes: number) =>
  bytes >= 1e10
    ? `${Math.round(bytes / 1e9)} GB`
    : bytes >= 1e9
      ? `${(bytes / 1e9).toFixed(1)} GB`
      : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

export function backupNodeOf(r: BackupRead): OverviewNode {
  const b = r.backup;
  const settings = page("Backup settings", "backup");
  const isUnverifiedOnThisHost =
    b !== undefined &&
    r.hostId !== undefined &&
    b.okAt !== undefined &&
    b.verifiedHostId !== r.hostId;
  const base = {
    about: "An encrypted copy of your memory, settings and recordings.",
    action: settings,
    facts: [
      ...(b?.okAt === undefined
        ? []
        : [{ label: "Last backup", value: momentOf(b.okAt, r.now) }]),
      ...(isUnverifiedOnThisHost
        ? [{ label: "Verified here", value: "Not yet" }]
        : b?.verifiedAt !== undefined &&
            (r.hostId === undefined || b.verifiedHostId === r.hostId)
          ? [{ label: "Verified here", value: momentOf(b.verifiedAt, r.now) }]
          : []),
      ...(b?.okAt === undefined || b.bytes === undefined || b.bytes === 0
        ? []
        : [{ label: "Size", value: sizeOf(b.bytes) }]),
    ],
    group: 2,
    icon: "drive",
    id: "backup",
    name: "Backup",
  };
  if (r.isPaused === true) {
    return overviewNodeOf({
      ...base,
      health: "off",
      line: "Paused",
      status: "Paused. What’s new is only on this Mac.",
    });
  }
  if (b === undefined) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check your backup just now.",
    });
  }
  if (!b.isOn) {
    return overviewNodeOf({
      ...base,
      action: page("Choose a disk", "backup"),
      health: "off",
      line: "Off",
      status: "Your memory is only on this Mac.",
    });
  }
  const last = b.okAt === undefined ? "Stopped" : shortMomentOf(b.okAt, r.now);
  const problem = backupProblemOf(b, r.now);
  if (problem === "unchecked") {
    return overviewNodeOf({
      ...base,
      health: "broken",
      line: "Not checked",
      status: "The last backup was made, but checking it failed.",
    });
  }
  if (b.error !== undefined) {
    return overviewNodeOf({
      ...base,
      action:
        problem === "unfinished"
          ? settings
          : page("Choose another disk", "backup"),
      health: "broken",
      line: last,
      status:
        problem === "full"
          ? "The disk for your backup is full. Your memory is safe on this Mac."
          : problem === "gone"
            ? "Life couldn’t find the disk for your backup. Your memory is safe on this Mac."
            : "The last backup didn’t finish. Your memory is safe on this Mac.",
    });
  }
  if (b.okAt === undefined) {
    return overviewNodeOf({
      ...base,
      health: "ok",
      line: "Tonight",
      status: "First backup tonight",
    });
  }
  if (problem === "late") {
    return overviewNodeOf({
      ...base,
      health: "broken",
      line: last,
      status: `The last backup is from ${dayWordsOf(b.okAt, r.now)}.`,
    });
  }
  if (isUnverifiedOnThisHost) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not verified",
      status: "No backup has been verified on this Mac yet.",
    });
  }
  // "Checked" is this very snapshot's: the state keeps its short id, the check its whole one.
  const isChecked =
    b.snapshot !== undefined &&
    b.snapshot !== "" &&
    b.verifiedSnapshot?.startsWith(b.snapshot) === true;
  return overviewNodeOf({
    ...base,
    health: "ok",
    line: last,
    status: isChecked ? "Backed up and checked" : "Backed up. Not checked yet.",
  });
}

// ── helpers (to-do list, payments) ────────────────────────────────────────────────────────────────────────────────────

export interface HelpersRead {
  payments?: {
    helper?: string;
    state: "broken" | "off" | "ok" | "unknown";
    why?: string;
  };
  todoList?: { helper?: string; state: "broken" | "off" | "ok" | "unknown" };
}

/** Nodes for enabled local helpers (`money`, to-do list) only when broken or unchecked: never blames permissions. */
export function helperNodesOf(r: HelpersRead): OverviewNode[] {
  const nodes: OverviewNode[] = [];
  if (
    r.todoList &&
    (r.todoList.state === "broken" || r.todoList.state === "unknown")
  ) {
    const helper = r.todoList.helper;
    nodes.push(
      overviewNodeOf({
        about: "Your to-do list, synced by Life.",
        group: 1,
        health: r.todoList.state,
        icon: "memory",
        id: "todo-list",
        line:
          r.todoList.state === "unknown"
            ? "Not checked"
            : helper !== undefined
              ? `No ${helper}`
              : "Stopped",
        name: "To-do list",
        status:
          r.todoList.state === "unknown"
            ? "Life couldn’t check your to-do list helper just now."
            : helper !== undefined
              ? `The ${helper} helper isn’t working. To-do items wait until it is.`
              : "Your to-do list helper isn’t working.",
      })
    );
  }
  if (
    r.payments &&
    (r.payments.state === "broken" || r.payments.state === "unknown")
  ) {
    const helper = r.payments.helper;
    nodes.push(
      overviewNodeOf({
        about: "Your bank and wallet payments, read locally.",
        group: 1,
        health: r.payments.state,
        icon: "memory",
        id: "payments",
        line:
          r.payments.state === "unknown"
            ? "Not checked"
            : helper !== undefined
              ? `No ${helper}`
              : "Stopped",
        name: "Payments",
        status:
          r.payments.state === "unknown"
            ? "Life couldn’t check your payments helper just now."
            : helper !== undefined
              ? `The ${helper} helper isn’t working. Payments wait until it is.`
              : (r.payments.why ?? "Your payments sync stopped."),
      })
    );
  }
  return nodes;
}

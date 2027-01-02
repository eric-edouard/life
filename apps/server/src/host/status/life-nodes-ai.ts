import { providerStatusOf } from "../../models/llm";
import { formatLocalReset, isActiveReset } from "../../wire/main-session-wire";
import type { OverviewNode } from "../../wire/overview";
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import { moneyOf, overviewNodeOf } from "./overview-words";

const page = (words: string, name: string) => ({
  does: { kind: "page" as const, page: name },
  words,
});

const unknownFact = (label: string, value: string | undefined) => ({
  label,
  value: value ?? "Unknown",
});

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

import { readdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import {
  readAgentChoices,
  selectionLabelOf,
} from "../../agent-service-reads/agent-choices";
import {
  agentInRole,
  readAgentServiceStore,
  runSelectionOf,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import { latestMoveOf, movePhaseOf } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { linesOf } from "../../core/file-lines";
import { LOG_DIR } from "../../core/log";
import { selectionKeyOf } from "../../core/model-selection";
import { off } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { reserved } from "../../memory/runs/schedule";
import { zoneAt } from "../../memory/time/zone-store";
import { hasQuota, providerOf, readEngine } from "../../models/llm";
import type { Quota } from "../../models/model-call";
import {
  formatLocalReset,
  isActiveReset,
  usageWindowLabelOf,
} from "../../wire/main-session-wire";

// Timestamped, sanitized AI accounts overview shared by phone (`read_settings`), Mac (`life app` -> AgentsStep)
// and Windows (`GET /app` -> setup-agents.js). Never reads or emits account emails, never triggers new polling,
// and keeps memory quota strictly separate from agent/T3 usage limits.

export const AI_OVERVIEW_SOURCES = [
  "custom",
  "hand_over",
  "inherited_agents",
  "inherited_setup",
  "memory_only",
  "unset",
] as const;
export type AIOverviewSource = (typeof AI_OVERVIEW_SOURCES)[number];

export const AI_OVERVIEW_SWITCH_STATUSES = ["pending", "failed"] as const;
export type AIOverviewSwitchStatus =
  (typeof AI_OVERVIEW_SWITCH_STATUSES)[number];

export interface AIAccountsOverview {
  agents: {
    configured: string;
    effective: string;
    hasNoAccount?: boolean;
    status?: string;
  };
  askLife: {
    configured: string;
    effective: string;
    hasNoAccount?: boolean;
    source: AIOverviewSource;
    status?: string;
    switch?: {
      reason: string;
      status: AIOverviewSwitchStatus;
      target: string;
    };
  };
  at: string;
  backup?: string;
  choicesAt?: string;
  memory: {
    isPausedReserve?: boolean;
    provider: string;
    status?: string;
  };
}

export interface MainAgentOverviewState {
  effectiveSelection: {
    instanceId: string;
    model?: string | null;
  };
  isHandOver: boolean;
  latestMove?: {
    failed: string | null;
    movedAt: string | null;
    phase: "done" | "failed" | "starting";
    reason?: string;
    toRuntime: string | null;
  };
  runtime: string;
  seenRuntime?: string;
  status: "active" | "stopped";
}

const LOG_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const QUOTA_LOG_LINE = z.object({
  engine: z.string().optional(),
  resetsAt: z.string().nullable().optional(),
  used: z.number().finite(),
});

/**
 * Latest memory quota reading logged by `quota()` (`models/llm.ts`) for `engine` from the newest 2 log days.
 * Synchronous, zero subprocesses, zero network calls. Returns undefined when `engine` has no quota or the latest
 * reading has already reset.
 */
export function readLatestMemoryQuota(
  engine: Engine,
  now = clock(),
  dir = LOG_DIR
): Quota | undefined {
  if (!hasQuota(engine)) {
    return undefined;
  }
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((name) => LOG_FILE.test(name))
      .toSorted()
      .toReversed()
      .slice(0, 2);
  } catch {
    return undefined;
  }
  for (const name of files) {
    const lines = linesOf(join(dir, name)).filter((line) =>
      line.includes('"kind":"quota.read"')
    );
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (line === undefined) {
        continue;
      }
      try {
        const parsed = QUOTA_LOG_LINE.safeParse(JSON.parse(line));
        if (!parsed.success) {
          continue;
        }
        const entry = parsed.data;
        if (entry.engine !== undefined && entry.engine !== engine) {
          continue;
        }
        const resetsAt = entry.resetsAt ?? null;
        if (resetsAt !== null && Date.parse(resetsAt) <= now.getTime()) {
          return undefined;
        }
        return { resetsAt, used: entry.used };
      } catch {
        // Ignore malformed log line.
      }
    }
  }
  return undefined;
}

function readStandingMainOverviewState(): MainAgentOverviewState | undefined {
  const read = readAgentServiceStore((db) => {
    const standing = agentInRole(db, "main");
    if (
      !standing ||
      (standing.status !== "active" && standing.status !== "stopped")
    ) {
      return undefined;
    }
    const effectiveSelection = runSelectionOf(standing, undefined, {
      db,
      id: standing.id,
    });
    const latest = latestMoveOf(db, { agent: standing.id });
    const phase = latest ? movePhaseOf(db, latest) : undefined;
    const seenRuntime = db
      .query<{ runtime: string }, []>(
        "select runtime from role_runtime_seen where role = 'main'"
      )
      .get()?.runtime;
    const isHandOver =
      latest !== null &&
      !latest.ask.startsWith("setting:") &&
      latest.moved_at !== null &&
      latest.failed === null &&
      standing.runtime === latest.to_runtime;
    return {
      effectiveSelection,
      isHandOver,
      ...(latest && phase
        ? {
            latestMove: {
              failed: latest.failed,
              movedAt: latest.moved_at,
              phase: phase.phase,
              ...(phase.phase === "failed" ? { reason: phase.reason } : {}),
              toRuntime: latest.to_runtime,
            },
          }
        : {}),
      runtime: standing.runtime,
      ...(seenRuntime !== undefined ? { seenRuntime } : {}),
      status: standing.status,
    };
  }, undefined);
  return read.state === "ok" ? read.value : undefined;
}

const activeLimitOf = (
  catalog: AgentChoices | undefined,
  instanceId: string | undefined,
  now: Date
) => {
  if (instanceId === undefined || instanceId === "") {
    return undefined;
  }
  const limit = catalog?.accounts?.find(
    (account) => account.instanceId === instanceId
  )?.limit;
  return limit && isActiveReset(limit.resetsAt, now) ? limit : undefined;
};

const accountDisplayNameOf = (
  catalog: AgentChoices | undefined,
  instanceId: string
): string => {
  const known = catalog?.instances.find(
    (instance) => instance.instanceId === instanceId
  )?.label;
  if (known !== undefined && known !== "") {
    return known;
  }
  if (instanceId === "codex") {
    return "Codex";
  }
  if (instanceId === "claudeAgent") {
    return "Claude";
  }
  if (instanceId === "pi") {
    return "Pi";
  }
  return instanceId;
};

const limitLineOf = (
  catalog: AgentChoices | undefined,
  instanceId: string | undefined,
  now: Date
): string | undefined => {
  if (instanceId === undefined || instanceId === "") {
    return undefined;
  }
  const limit = activeLimitOf(catalog, instanceId, now);
  if (!limit) {
    return undefined;
  }
  const label = accountDisplayNameOf(catalog, instanceId);
  const windowLabel = usageWindowLabelOf(limit);
  const until = formatLocalReset(limit.resetsAt, zoneAt(limit.resetsAt), now);
  return until !== undefined
    ? `${label} reached its ${windowLabel} until ${until}.`
    : `${label} reached its ${windowLabel}.`;
};

const backupSummaryOf = (
  catalog: AgentChoices | undefined,
  now: Date
): string | undefined => {
  const backup = catalog?.backup;
  if (!backup) {
    return undefined;
  }
  const label = selectionLabelOf(backup, catalog);
  const limit = activeLimitOf(catalog, backup.instanceId, now);
  if (!limit) {
    return label;
  }
  const windowLabel = usageWindowLabelOf(limit);
  const until = formatLocalReset(limit.resetsAt, zoneAt(limit.resetsAt), now);
  return until !== undefined
    ? `${label} (${windowLabel} until ${until})`
    : `${label} (${windowLabel})`;
};

function memoryOverviewOf(
  engine: Engine,
  now: Date,
  quotaOverride: Quota | null | undefined,
  logDir: string
): AIAccountsOverview["memory"] {
  const provider = providerOf(engine).label;
  const q =
    quotaOverride !== undefined
      ? (quotaOverride ?? undefined)
      : readLatestMemoryQuota(engine, now, logDir);
  if (!q || !hasQuota(engine)) {
    return { provider };
  }
  const isPaused = reserved(q, now.getTime());
  if (isPaused) {
    const until =
      q.resetsAt !== null
        ? formatLocalReset(q.resetsAt, zoneAt(q.resetsAt), now)
        : undefined;
    return {
      isPausedReserve: true,
      provider,
      status:
        until !== undefined
          ? `${q.used}% used, paused until ${until}`
          : `${q.used}% used, paused over reserve`,
    };
  }
  return {
    provider,
    status: `${q.used}% used`,
  };
}

function agentsOverviewOf(
  service: Settings["agentService"],
  catalog: AgentChoices | undefined,
  now: Date
): AIAccountsOverview["agents"] {
  const selected = selectionOf({});
  const status = limitLineOf(catalog, selected?.instanceId, now);
  if (service?.defaultSelection) {
    return {
      configured: "Chosen by you",
      effective: selectionLabelOf(
        selected ?? service.defaultSelection,
        catalog
      ),
      ...(status !== undefined ? { status } : {}),
    };
  }
  if (service?.setupProvider === "none") {
    return {
      configured: "DeepSeek covers memory only",
      effective: "No account",
      hasNoAccount: true,
    };
  }
  if (
    service?.setupProvider === "claudeAgent" ||
    service?.setupProvider === "codex"
  ) {
    const setupName =
      service.setupProvider === "claudeAgent" ? "Claude" : "ChatGPT";
    const effective =
      selected !== undefined
        ? selectionLabelOf(selected, catalog)
        : accountDisplayNameOf(catalog, service.setupProvider);
    return {
      configured: `From setup: ${setupName}`,
      effective,
      ...(status !== undefined ? { status } : {}),
    };
  }
  if (selected !== undefined) {
    return {
      configured: "Automatic default",
      effective: selectionLabelOf(selected, catalog),
      ...(status !== undefined ? { status } : {}),
    };
  }
  return {
    configured: "Not set",
    effective: "Not set",
    hasNoAccount: true,
  };
}

function inheritedSourceOf(service: Settings["agentService"]): {
  configured: string;
  source: AIOverviewSource;
} {
  if (service?.defaultSelection) {
    return { configured: "Follows Agents run on", source: "inherited_agents" };
  }
  if (service?.setupProvider === "claudeAgent") {
    return { configured: "From setup: Claude", source: "inherited_setup" };
  }
  if (service?.setupProvider === "codex") {
    return { configured: "From setup: ChatGPT", source: "inherited_setup" };
  }
  if (service?.setupProvider === "none") {
    return {
      configured: "DeepSeek covers memory only",
      source: "memory_only",
    };
  }
  return { configured: "Follows Agents run on", source: "inherited_agents" };
}

function askLifeSwitchOf(
  standing: MainAgentOverviewState | undefined,
  desired: ReturnType<typeof selectionOf>,
  catalog: AgentChoices | undefined,
  words: (text: string) => string
): AIAccountsOverview["askLife"]["switch"] {
  if (!standing) {
    return undefined;
  }
  const latest = standing.latestMove;
  if (latest?.phase === "starting" && latest.toRuntime !== null) {
    const target = accountDisplayNameOf(catalog, latest.toRuntime);
    return {
      reason:
        latest.movedAt === null
          ? "Waiting for the current turn to finish."
          : `Starts on ${target} on your next ask.`,
      status: "pending",
      target,
    };
  }
  if (
    latest?.phase === "failed" &&
    latest.toRuntime !== null &&
    standing.runtime !== latest.toRuntime &&
    (desired === undefined || desired.instanceId === latest.toRuntime)
  ) {
    return {
      reason: words(latest.reason ?? "The switch could not complete."),
      status: "failed",
      target: accountDisplayNameOf(catalog, latest.toRuntime),
    };
  }
  if (
    desired !== undefined &&
    standing.runtime !== desired.instanceId &&
    !standing.isHandOver
  ) {
    const target = accountDisplayNameOf(catalog, desired.instanceId);
    const current = accountDisplayNameOf(catalog, standing.runtime);
    const isSeen = standing.seenRuntime === selectionKeyOf(desired);
    return {
      reason: isSeen
        ? `Existing session stays on ${current} until switched.`
        : `Switch to ${target} pending.`,
      status: "pending",
      target,
    };
  }
  return undefined;
}

function askLifeOverviewOf(
  service: Settings["agentService"],
  catalog: AgentChoices | undefined,
  standing: MainAgentOverviewState | undefined,
  now: Date,
  words: (text: string) => string
): AIAccountsOverview["askLife"] {
  const desired = selectionOf({ role: "main" });
  const baseInherited = inheritedSourceOf(service);
  const hasCustom = service?.roleSelections?.main !== undefined;
  const source: AIOverviewSource = hasCustom
    ? "custom"
    : standing?.isHandOver === true
      ? "hand_over"
      : baseInherited.source;
  const configured = hasCustom
    ? "Chosen by you"
    : standing?.isHandOver === true
      ? `Handed over (${baseInherited.configured})`
      : baseInherited.configured;

  const effectiveSelection = standing?.effectiveSelection ?? desired;
  const effective =
    effectiveSelection !== undefined
      ? selectionLabelOf(effectiveSelection, catalog)
      : service?.setupProvider === "none"
        ? "No account"
        : "Not set";
  const hasNoAccount = effectiveSelection === undefined;
  const limitLine = limitLineOf(catalog, effectiveSelection?.instanceId, now);
  const statusParts = [
    ...(standing?.status === "stopped" ? ["Ask Life is stopped."] : []),
    ...(limitLine !== undefined ? [limitLine] : []),
  ];
  const pendingOrFailed = askLifeSwitchOf(standing, desired, catalog, words);

  return {
    configured,
    effective,
    ...(hasNoAccount ? { hasNoAccount: true } : {}),
    source,
    ...(statusParts.length > 0 ? { status: statusParts.join(" ") } : {}),
    ...(pendingOrFailed !== undefined ? { switch: pendingOrFailed } : {}),
  };
}

/**
 * Timestamped AI accounts overview projection shared across Phone (`read_settings`), Mac (`life app`), and Windows
 * (`GET /app`). Reuses cached T3 choices/usage and logged memory quota with zero new polling and zero account emails.
 */
export function readAIAccountsOverview(
  opts: {
    catalog?: AgentChoices;
    current?: Settings;
    engine?: Engine;
    logDir?: string;
    memoryQuota?: Quota | null;
    now?: Date;
    readMain?: () => MainAgentOverviewState | undefined;
    service?: Settings["agentService"];
    words?: (text: string) => string;
  } = {}
): AIAccountsOverview {
  const now = opts.now ?? clock();
  const current = opts.current ?? settings();
  const engine = opts.engine ?? readEngine(current);
  const service = opts.service ?? current.agentService;
  const catalog = opts.catalog ?? readAgentChoices();
  const words = opts.words ?? ((text: string) => text);
  const memory = memoryOverviewOf(
    engine,
    now,
    opts.memoryQuota,
    opts.logDir ?? LOG_DIR
  );
  const backup = backupSummaryOf(catalog, now);
  const isAgentServiceOff =
    opts.service !== undefined
      ? service === undefined || service.off === true
      : opts.current !== undefined
        ? service === undefined || service.off === true
        : off("agentService") !== undefined;

  if (isAgentServiceOff) {
    return {
      agents: { configured: "Agents are turned off", effective: "Off" },
      askLife: {
        configured: "Agents are turned off",
        effective: "Off",
        source: "unset",
      },
      at: now.toISOString(),
      ...(backup !== undefined ? { backup } : {}),
      ...(catalog?.at !== undefined ? { choicesAt: catalog.at } : {}),
      memory,
    };
  }

  const standing = (opts.readMain ?? readStandingMainOverviewState)();
  return {
    agents: agentsOverviewOf(service, catalog, now),
    askLife: askLifeOverviewOf(service, catalog, standing, now, words),
    at: now.toISOString(),
    ...(backup !== undefined ? { backup } : {}),
    ...(catalog?.at !== undefined ? { choicesAt: catalog.at } : {}),
    memory,
  };
}

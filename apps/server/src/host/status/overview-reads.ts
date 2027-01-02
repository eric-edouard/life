import { existsSync } from "node:fs";
import { setImmediate } from "node:timers/promises";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { agentWorkSince } from "../../agent-service-reads/agent-service-turn-reads";
import { cached } from "../../core/cached";
import { clock, daysBefore, MIN } from "../../core/clock";
import { readJson, readJsonIfThere } from "../../core/files";
import {
  readAccountsShortOfGrant,
  readGoogleAccounts,
  readGoogleConsentRevision,
  wasLastAccountsReadFailed,
} from "../../core/gog";
import { holder } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isAgentServicePaused, isOn } from "../../core/outputs";
import { AGENT_SERVICE_PARKED } from "../../core/paths";
import { settings } from "../../core/settings";
import {
  baseLanguageOf,
  languageNameOf,
} from "../../memory/identity/languages";
import {
  readLatestMatterChanges,
  readMatterTitles,
} from "../../memory/matters/matter-direct";
import { readPeople } from "../../memory/people/read-people";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import type { JobState } from "../../memory/runs/schedule";
import { nextNight, readState, scheduleAt } from "../../memory/runs/schedule";
import { INDEX } from "../../memory/store/memory-paths";
import { dayNow, dayRanges, dayStart } from "../../memory/time/zone-store";
import { listening, SOURCES } from "../../memory/units/sources";
import { readEngine } from "../../models/llm";
import { archiveDb } from "../../sources/archive/archived";
import type { Descriptor, Holding } from "../../sources/shared/contract";
import { checks as readTodoChecks } from "../../todo-list/backend";
import { readCaughtUpStore, storeFiles } from "../../voice-server/voice-store";
import { conversationsHeldIn } from "../../voice-server/voice-turns";
import { latestBridgeChecks } from "../bridges/bridge-check";
import { connectorOrigin } from "../connector/connector-http";
import { readConnectedApps, readPairedApps } from "../connector/oauth-store";
import { readBackup } from "../health/backup-status";
import { isWatcherPolling, readWatcherHealth } from "../health/watcher-health";
import {
  holdingCacheOf,
  integrationsNow,
  readEngineCheckFor,
} from "../integrations/integrations";
import {
  ASSISTANTS,
  assistantImportNow,
} from "../integrations/unfinished-imports";
import { readWaitingCount } from "../open-requests/open-requests";
import { readReportDelivery } from "../outputs/report-delivery";
import { installedBrowserReadiness } from "../platform/browser-probe";
import { hostPlatform } from "../platform/host-platform";
import { isHeldByLife } from "../platform/never-sleep";
import { installedToolHealth } from "../platform/project-tools";
import { readAIAccountsOverview } from "../settings/ai-accounts-overview";
import { readItemsIn } from "./host-activity";
import { readPhoneStatuses, watcherStateOf } from "./life";
import type { AgentsRead, MemoryRead } from "./life-nodes";
import { readReadyEngines } from "./overview-controls";
import { readScreenWordsToday } from "./screen-words-today";
import { readPaidThisMonth } from "./spending-read";

/** How many of the latest changes and pieces of work a panel lists. */
const RECENT = 4;
/** How far back agents' work is listed. */
const WORK_DAYS = 7;

/** Milliseconds covered by spans that may overlap (an app and the site in it), each group on its own. */
export function coveredMsOf(
  spans: readonly {
    at: string;
    of?: string | undefined;
    until?: string | undefined;
  }[]
) {
  let ms = 0;
  for (const group of Map.groupBy(spans, (s) => s.of).values()) {
    let end = Number.NEGATIVE_INFINITY;
    for (const [from, to] of group
      .flatMap((s): [number, number][] =>
        s.until === undefined ? [] : [[Date.parse(s.at), Date.parse(s.until)]]
      )
      .toSorted((a, b) => a[0] - b[0])) {
      ms += Math.max(0, to - Math.max(from, end));
      end = Math.max(end, to);
    }
  }
  return ms;
}

/** What came in today by source, and the time spoken and on a screen. */
async function readToday() {
  const today = dayNow();
  const { failed, items } = await readItemsIn(dayRanges(today, today));
  const bySource = new Map(
    [...Map.groupBy(items, (i) => i.source)].map(([source, list]) => [
      source,
      {
        count: list.length,
        latest: list.reduce(
          (a, i) => (Date.parse(i.at) > Date.parse(a) ? i.at : a),
          list[0]?.at ?? ""
        ),
      },
    ])
  );
  const timeOf = (source: string) => {
    const mine = items.filter((i) => i.source === source);
    return {
      groups: new Set(mine.map((i) => i.of)).size,
      ms: coveredMsOf(mine),
    };
  };
  return {
    bySource,
    screen: failed.includes("screen") ? undefined : timeOf("screen"),
    speech: failed.includes("voice") ? undefined : timeOf("voice"),
    unreadable: failed,
  };
}

/** An empty answer of a count is asked again after this: the integrations keep a failed one as empty. */
const RECOUNT_MS = 10_000;

/** What Life saved of each source, on or off, and the sources that couldn't be counted: in neither, nothing is saved. */
async function readHoldings() {
  const held = new Map<string, Holding>();
  const uncounted: string[] = [];
  const memory = await cached(
    "holding:memory",
    60 * MIN,
    readMemoryHoldings,
    undefined,
    RECOUNT_MS
  ).catch((error: unknown) => {
    // Its own sources go uncounted; every archive is still counted.
    log("source.read", {
      ...errorOf(error),
      ok: false,
      source: "memory",
      what: "overview: saved",
    });
    return null;
  });
  // A new Life has no index yet, and holds nothing.
  const isMemoryUncounted = memory === null && existsSync(INDEX);
  for (const d of SOURCES.filter((s) => s.integration !== undefined)) {
    // Each count holds the process: one at a time, the phone's requests let in between.
    await setImmediate();
    // An archive never made holds nothing.
    if (d.store !== undefined && !existsSync(archiveDb(d.name))) {
      continue;
    }
    const own = await readOwnHolding(d).catch((error: unknown) => {
      log("source.read", {
        ...errorOf(error),
        ok: false,
        source: d.name,
        what: "overview: saved",
      });
      return null;
    });
    const known =
      own ?? (d.store === undefined ? memory?.get(d.name) : undefined);
    if (known !== undefined) {
      held.set(d.name, known);
    } else if (
      d.store !== undefined ||
      (own === null && d.kind === "voice") ||
      isMemoryUncounted
    ) {
      // One read in place (iMessage, Photos) can't be counted before its permission: what memory holds of it is the answer.
      uncounted.push(d.name);
    }
  }
  return { held, uncounted };
}

/** The source's own count, under the same key the integrations keep it; the pendant's is its live conversations. */
async function readOwnHolding(
  d: (typeof SOURCES)[number]
): Promise<Holding | undefined> {
  if (d.kind === "voice") {
    return existsSync(storeFiles().file)
      ? {
          ...readCaughtUpStore(conversationsHeldIn),
          noun: "conversations",
        }
      : undefined;
  }
  if (d.holding === undefined) {
    return undefined;
  }
  const { key, ms } = holdingCacheOf(d);
  return await cached(
    key,
    ms,
    () => d.holding?.() ?? undefined,
    undefined,
    RECOUNT_MS
  );
}

/** His Google accounts, unless the read failed: its empty answer is then no fact. */
async function readGoogle() {
  const accounts = await readGoogleAccounts();
  if (wasLastAccountsReadFailed()) {
    throw new Error("the Google accounts can't be read");
  }
  return {
    accounts: accounts.map(({ address, isUnchecked, valid }) => ({
      address,
      valid,
      ...(isUnchecked === true ? { isUnchecked } : {}),
    })),
    short: await readAccountsShortOfGrant(
      accounts,
      readGoogleConsentRevision()
    ),
  };
}

/** Grace period after process startup while bridges are still coming up during an app swap or restart. */
const BRIDGE_WARMUP_MS = 90 * 1000;

/** Each network's connection from its check: the ones down, and the ones not checked yet (or still starting up). */
export const connectionsOf = (
  checks: Awaited<ReturnType<typeof latestBridgeChecks>>,
  sources: readonly Descriptor[] = SOURCES,
  isWarmingUp = false
) => {
  const isWarmingBridge = (name: string) => {
    const c = checks.get(name);
    return (
      isWarmingUp &&
      c !== undefined &&
      !c.ok &&
      c.isAdded === true &&
      c.needsSignIn !== true &&
      c.needsKeys !== true
    );
  };
  return {
    checking: sources.flatMap((s) =>
      s.bridge?.hasOwnArchive === true &&
      (!checks.has(s.bridge.name) || isWarmingBridge(s.bridge.name))
        ? [s.name]
        : []
    ),
    down: [...checks].flatMap(([name, c]) =>
      c.ok || c.needsKeys === true || isWarmingBridge(name) ? [] : [name]
    ),
  };
};

/** The nightly review as it stands, from its own small state file: a failure counts until a later one succeeds. */
function nightsOf(
  night: JobState | undefined,
  tick: ReturnType<typeof scheduleAt>
): NonNullable<MemoryRead["nights"]> {
  return {
    ...(readReportDelivery(tick.now, night)?.state === "failed"
      ? { isReportUnsent: true }
      : {}),
    failedAt:
      night?.status === "failed" ? (night.failedAt ?? night.lastAt) : null,
    nextAt: nextNight(tick, night).earliest,
    okAt: night?.okAt ?? null,
  };
}

/** Absent when its file is there and can't be read: that is no Life that never reviewed a day. */
function readNights(tick: ReturnType<typeof scheduleAt>) {
  try {
    return nightsOf(readState(tick, "nightly", readJsonIfThere), tick);
  } catch (error) {
    log("source.read", {
      ...errorOf(error),
      ok: false,
      what: "overview: nightly review",
    });
    return undefined;
  }
}

/** Whether Life's own jobs run, each from its own state: never the week of log `lifeStatus` reads. */
async function readJobs() {
  const now = clock();
  const tick = scheduleAt(now);
  const health = readWatcherHealth();
  return {
    // Its last read of the voice server worked: a stopped one breaks the open poll at once.
    isVoiceRead:
      health?.consecutiveErrors === 0 &&
      isWatcherPolling(health, now.getTime()),
    ...(health?.lastOkAt !== undefined && { lastCaptureAt: health.lastOkAt }),
    nights: readNights(tick),
    phones: await readPhoneStatuses(),
    watcher: watcherOf(
      watcherStateOf(health, listening(), now.getTime()).state,
      holder("watch") !== null
    ),
  };
}

/** With the pendant off its health is judged by nothing it writes: then only whether it runs. */
export const watcherOf = (
  state: unknown,
  isRunning: boolean
): MemoryRead["watcher"] =>
  state === "ok" || (state === "off" && isRunning)
    ? state
    : state === "off" || state === "not-polling"
      ? "stopped"
      : "unknown";

/** Whether the agents' helper is not running, or parked on a store it can't open (`agent-service-status.ts`). */
function isAgentServiceStopped() {
  const helper = holder("agent-service");
  const parked = readJson<{ at: string }>(AGENT_SERVICE_PARKED);
  return (
    !helper ||
    (parked !== undefined && Date.parse(parked.at) >= helper.since.getTime())
  );
}

async function readAgentWork(): Promise<AgentsRead["work"]> {
  const today = dayStart(dayNow()).getTime();
  const read = readAgentServiceStore(
    (db) =>
      agentWorkSince(
        db,
        dayStart(daysBefore(dayNow(), WORK_DAYS)).toISOString()
      ),
    { ended: [], working: 0 }
  );
  if (read.state === "off") {
    return {
      isPaused: isAgentServicePaused(),
      state: "off",
    };
  }
  if (isAgentServiceStopped()) {
    return { state: "stopped" };
  }
  if (read.state === "unreadable") {
    throw new Error(`the agents' store: ${read.why}`);
  }
  const { ended, working } = read.value;
  // Newest first, so a matter's first turn here is its latest.
  const latest = [
    ...new Map(
      ended
        .toReversed()
        .flatMap((turn) =>
          turn.matter_id === null ? [] : [[turn.matter_id, turn] as const]
        )
    ),
  ]
    .map(([matter, turn]) => ({ matter, turn }))
    .toSorted(
      (a, b) => Date.parse(b.turn.ended_at) - Date.parse(a.turn.ended_at)
    );
  // Some may be hidden or deleted: enough are named to fill the list all the same.
  const candidates = latest.slice(0, RECENT * 4);
  const titles = await readMatterTitles(
    candidates.map((c) => c.matter),
    await readPeople()
  );
  return {
    ended: candidates
      .flatMap(({ matter, turn }) => {
        const title = titles.get(matter);
        return title === undefined
          ? []
          : [
              {
                at: turn.ended_at,
                id: `turn_${turn.id}`,
                isFailure: turn.outcome === "failed",
                title,
              },
            ];
      })
      .slice(0, RECENT),
    state: "on",
    today: ended.filter((t) => Date.parse(t.ended_at) >= today).length,
    working,
  };
}

/** The web address and when its certificate ends (`webAddressStatus`, which lives with the gateway). */
export type ReadWebAddress = () => {
  address: string | null;
  expires: string | null;
};

const isLoopback = (origin: string) =>
  new URL(origin).hostname === "127.0.0.1" ||
  new URL(origin).hostname === "localhost";

/** Whether his apps reach this computer from outside: proven only by Life's own address with a live certificate. */
export function remoteOf(
  origin: string | undefined,
  { address, expires }: ReturnType<ReadWebAddress>,
  now: Date
): "none" | "on" | "stopped" | undefined {
  if (origin === undefined || isLoopback(origin)) {
    return "none";
  }
  if (origin !== address || expires === null) {
    return undefined;
  }
  return Date.parse(expires) > now.getTime() ? "on" : "stopped";
}

/** Every read behind the overview, in one place so a test can fail or hang any of them. */
export const OVERVIEW_READS = {
  accounts: () => readAIAccountsOverview(),
  backup: () => ({
    ...readBackup(readJsonIfThere),
    isOn: isOn("backup") && settings().backup !== undefined,
  }),
  bridges: async () =>
    connectionsOf(
      await latestBridgeChecks(),
      SOURCES,
      process.uptime() * 1000 < BRIDGE_WARMUP_MS
    ),
  changes: async () =>
    await readLatestMatterChanges(RECENT, await readPeople()),
  /** Asked only while something enabled locally on this host needs it. */
  screenAccess: async () =>
    settings().host?.screenOnPhone === true ||
    (settings().screen?.remembersWords === true &&
      settings().screen?.source !== "satellite")
      ? (await hostPlatform.screenAccess.read()).screen_recording === "done"
      : true,
  screenWindows: () =>
    settings().screen?.remembersWords === true
      ? readScreenWordsToday().count
      : undefined,
  /** The language this PC can't read the screen in, while he has it on locally. */
  unreadLanguage: async () => {
    const { ocrStatus } = hostPlatform.screenAccess;
    if (
      settings().screen?.remembersWords !== true ||
      settings().screen?.source === "satellite" ||
      !ocrStatus
    ) {
      return undefined;
    }
    const { language, ok } = await ocrStatus();
    if (ok) {
      return undefined;
    }
    return language === undefined
      ? "your language"
      : languageNameOf(baseLanguageOf(language));
  },
  engines: readReadyEngines,
  /** Whose hold it is, read with whether there is one: apart, a hold just lifted would be blamed on another app. */
  power: async () => {
    const isLifes = isHeldByLife();
    return { ...(await hostPlatform.power.read()), isHeldByLife: isLifes };
  },
  credits: async () => {
    const engine = readEngine();
    return engine === "openrouter"
      ? ((await readEngineCheckFor(engine)).credits ?? undefined)
      : undefined;
  },
  google: readGoogle,
  holdings: readHoldings,
  imports: () =>
    new Map(
      ASSISTANTS.flatMap((a) => {
        const now = assistantImportNow(a);
        return now === null ? [] : [[a, now] as const];
      })
    ),
  integrations: () => integrationsNow(),
  jobs: readJobs,
  origin: () => ({ at: connectorOrigin() }),
  paired: () => ({
    apps: readConnectedApps(),
    hasPhone: readPairedApps().some((a) => a.isPhone),
  }),
  people: async () => (await readPeople()).truth.people.length,
  spending: () => readPaidThisMonth(),
  today: readToday,
  todoChecks: () => (isOn("todoList") ? readTodoChecks() : Promise.resolve([])),
  // The number on his phone's badge.
  waiting: readWaitingCount,
  browser: installedBrowserReadiness,
  tools: installedToolHealth,
  work: readAgentWork,
};

type Read<T> = () => Promise<T | undefined> | T | undefined;
export type OverviewReads = {
  [K in keyof typeof OVERVIEW_READS]: Read<
    Awaited<ReturnType<(typeof OVERVIEW_READS)[K]>>
  >;
};

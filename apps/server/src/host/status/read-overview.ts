import { existsSync } from "node:fs";
import { setImmediate } from "node:timers/promises";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { agentWorkSince } from "../../agent-service-reads/agent-service-turn-reads";
import { cached } from "../../core/cached";
import { clock, daysBefore, HOUR, MIN } from "../../core/clock";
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
import { isOn } from "../../core/outputs";
import { AGENT_SERVICE_PARKED } from "../../core/paths";
import { systemZone } from "../../core/platform";
import { isBackupOn, settings } from "../../core/settings";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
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
import {
  dayNow,
  dayRanges,
  dayStart,
  zoneNow,
} from "../../memory/time/zone-store";
import { appHere, listening, SOURCES } from "../../memory/units/sources";
import {
  isAgentCliInstalled,
  providerStatusOf,
  readEngine,
} from "../../models/llm";
import { archiveDb } from "../../sources/archive/archived";
import type { Descriptor, Holding } from "../../sources/shared/contract";
import { checks as readTodoChecks } from "../../todo-list/backend";
import { readCaughtUpStore, storeFiles } from "../../voice-server/voice-store";
import { conversationsHeldIn } from "../../voice-server/voice-turns";
import type { Overview, OverviewSatellite } from "../../wire/overview";
import { readOrCreateHostId } from "../backups/move-lease";
import {
  latestBridgeChecks,
  onBridgeChecksForgotten,
  syncBridgeLinkStamp,
} from "../bridges/bridge-check";
import { connectorOrigin } from "../connector/connector-http";
import { readConnectedApps, readPairedApps } from "../connector/oauth-store";
import {
  readSatelliteDesiredPaused,
  readSatelliteStatus,
  satelliteHostComputerOf,
  satelliteLiveStateOf,
} from "../connector/satellite-status";
import type { StoredSatelliteStatus } from "../connector/satellite-status";
import { readBackup } from "../health/backup-status";
import { HALF_STARTED, hasGatewayStartFailed } from "../health/gateway-start";
import { isWatcherPolling, readWatcherHealth } from "../health/watcher-health";
import {
  holdingCacheOf,
  integrationsNow,
  isPendantPaired,
  pendantChoiceOf,
  readEngineCheckFor,
} from "../integrations/integrations";
import type { Integration } from "../integrations/integrations";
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
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import { makeDisplayProbeCache } from "../settings/display-probes";
import { factWithin, WAIT_MS } from "./fact-within";
import { readItemsIn } from "./host-activity";
import { readPhoneStatuses, watcherStateOf } from "./life";
import type {
  AgentsRead,
  HelpersRead,
  MemoryRead,
  UnreadyAgent,
} from "./life-nodes";
import {
  agentsNodeOf,
  aiNodeOf,
  backupNodeOf,
  helperNodesOf,
  isNewMemory,
  memoryNodeOf,
  phoneNodeOf,
} from "./life-nodes";
import type { ControlsRead } from "./overview-controls";
import {
  aiControlsOf,
  appControlsOf,
  backupControlsOf,
  catalogNow,
  collectOnControlOf,
  computerControlsOf,
  drawn,
  readReadyEngines,
  screenWordsControlOf,
  sourceControlOf,
} from "./overview-controls";
import { headlineOf } from "./overview-headline";
import {
  durationWordsOf,
  nodeOnThisComputer,
  overviewNodeOf,
} from "./overview-words";
import { readScreenWordsToday } from "./screen-words-today";
import type { OverviewHost } from "./source-nodes";
import { sourceNodesOf } from "./source-nodes";
import { readPaidThisMonth } from "./spending-read";

// `GET /status/overview`: every fact Life's window shows, each from its own read (the plan's fact table,
// `plan/2026-12-22-computer-overview.md`), each bounded by `factWithin`. Nothing is decided here: the nodes are.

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
      isPaused: settings().agentService?.off === true,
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

const SATELLITE_OFFLINE_MS = 15 * MIN;

function shortClockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Pure derivation of the paired helper Mac's overview state (Version B "Two computers"). */
export function satelliteOverviewOf({
  desiredPaused,
  now,
  pairedSatellite,
  saved,
  statusByClient,
}: {
  desiredPaused?: boolean;
  now: Date;
  pairedSatellite: { client: string; name: string } | undefined;
  saved: ReturnType<typeof settings>;
  statusByClient: Record<string, StoredSatelliteStatus>;
}): OverviewSatellite | null {
  if (!pairedSatellite) {
    return null;
  }
  const st = statusByClient[pairedSatellite.client];
  const name = st?.name ?? pairedSatellite.name;
  const collects: string[] = [];
  if (saved.photos?.source === "satellite") {
    collects.push("Photos");
  }
  if (
    saved.screen?.source === "satellite" &&
    saved.screen.remembersWords === true
  ) {
    collects.push("Remember the screen");
  }
  const liveState = satelliteLiveStateOf({
    now,
    offlineMs: SATELLITE_OFFLINE_MS,
    st,
  });
  const isSleeping = liveState === "asleep" || liveState === "offline";
  const paused = (desiredPaused ?? st?.paused) === true;
  const missingPermissions = st?.missingPermissions ?? [];
  const lastSynced = st?.lastSyncedAt ?? null;
  let health: OverviewSatellite["health"] = "ok";
  let line = "Connected";
  let status = "Connected.";
  if (liveState === "never_seen") {
    health = "away";
    line = "Waiting for helper";
    status = "Paired. Waiting for its first check-in.";
  } else if (liveState === "offline") {
    health = "away";
    const hhmm = st ? shortClockOf(st.lastSeenAt) : "";
    line = hhmm ? `Last seen ${hhmm}` : "Offline";
    status = hhmm
      ? `Last seen at ${hhmm}. It catches up when it’s back online.`
      : "Offline. It catches up when it’s back online.";
  } else if (liveState === "asleep") {
    health = "away";
    const hhmm = st ? shortClockOf(st.lastSeenAt) : "";
    line = hhmm ? `Asleep since ${hhmm}` : "Asleep";
    status = hhmm
      ? `Asleep since ${hhmm}. It catches up when it wakes.`
      : "Asleep. It catches up when it wakes.";
  } else if (liveState === "paused") {
    health = "off";
    line = "Paused";
    status = "Paused. Nothing is read or sent.";
  } else if (liveState === "updating") {
    health = "ok";
    line = "Updating";
    status = `Updating on ${name}.`;
  } else if (st !== undefined) {
    const needsPhotosPerm =
      saved.photos?.source === "satellite" &&
      missingPermissions.includes("full_disk_access");
    const needsScreenPerm =
      saved.screen?.source === "satellite" &&
      saved.screen.remembersWords === true &&
      missingPermissions.includes("screen_recording");
    if (needsPhotosPerm || needsScreenPerm) {
      health = "broken";
      line = "Needs permission";
      status = `Open Life on ${name} and click Allow.`;
    } else if (
      saved.photos?.source === "satellite" &&
      st.photosTotal !== undefined &&
      st.photosTotal > 0 &&
      (st.photosSynced ?? 0) < st.photosTotal
    ) {
      line = "Sending photos";
      status = "Sending your photos.";
    } else if (lastSynced !== null) {
      line = "Up to date";
      status = "Everything is up to date.";
    } else {
      line = "Connected";
      status =
        collects.length === 0
          ? "Turn on Photos or Remember the screen below."
          : "Waiting for first sync.";
    }
  }
  const hostComputer = satelliteHostComputerOf(st);
  return {
    ...(st?.appVersion !== undefined && { appVersion: st.appVersion }),
    ...(st?.availableVersion !== undefined && {
      availableVersion: st.availableVersion,
    }),
    clientId: pairedSatellite.client,
    collects,
    health,
    ...(hostComputer !== undefined && { hostComputer }),
    isSleeping,
    lastSynced,
    line,
    missingPermissions,
    name,
    paused,
    ...(st?.photosSynced !== undefined && { photosSynced: st.photosSynced }),
    ...(st?.photosTotal !== undefined && { photosTotal: st.photosTotal }),
    state: liveState,
    status,
    ...(st?.updateState !== undefined && { updateState: st.updateState }),
  };
}

const S = 1000;
/** How many waits a look at what is connected may take before the answer goes out without it: 15 s. */
const LOOK_WAITS = 6;

/**
 * The whole answer, read anew at each ask, its facts kept between two. A read that fails or is slow is its own fact's
 * loss alone. `own`: a test's reads in place of these.
 *
 * Null while what is connected is still being read and nothing recent is known of it. That one read
 * waits for the slowest part (the voice server, the to-do list): "not checked" on every source would not be true yet.
 */
export function createOverview(
  readWebAddress: ReadWebAddress,
  own: Partial<OverviewReads> = {},
  {
    host = hostPlatform,
    sources: registered = SOURCES,
    waitMs,
  }: {
    host?: OverviewHost;
    sources?: readonly Descriptor[];
    waitMs?: number;
  } = {}
): () => Promise<Overview | null> {
  const reads: OverviewReads = { ...OVERVIEW_READS, ...own };
  const hostComputerCache = makeDisplayProbeCache<
    Awaited<ReturnType<typeof hostPlatform.readHostComputer>> | undefined
  >();
  let lastKnownHostComputer:
    | Awaited<ReturnType<typeof hostPlatform.readHostComputer>>
    | undefined;
  const readHostComputerFresh = () => {
    const probe = host.readHostComputer;
    if (typeof probe !== "function") {
      return Promise.resolve(lastKnownHostComputer);
    }
    return hostComputerCache("overview:hostComputer", async () => {
      const detected = await probe();
      lastKnownHostComputer = detected;
      return detected;
    });
  };
  const kept = (everyMs: number, staleMs?: number) => ({
    everyMs,
    ...(staleMs !== undefined && { staleMs }),
    ...(waitMs !== undefined && { waitMs }),
  });
  const wait = waitMs ?? WAIT_MS;
  /** When the look at what is connected that still runs began. */
  let lookingSince: number | undefined;
  const facts = {
    accounts: factWithin("accounts", reads.accounts, kept(30 * S)),
    backup: factWithin("backup", reads.backup, kept(5 * S)),
    bridges: factWithin("bridges", reads.bridges, kept(5 * S)),
    changes: factWithin("changes", reads.changes, kept(30 * S)),
    credits: factWithin("credits", reads.credits, kept(MIN)),
    engines: factWithin("engines", reads.engines, kept(5 * MIN)),
    google: factWithin("google", reads.google, kept(30 * S)),
    holdings: factWithin("holdings", reads.holdings, kept(5 * MIN, 24 * HOUR)),
    imports: factWithin("imports", reads.imports, kept(5 * S)),
    // Every source's state is this one read: cut short, a busy computer shows them all as not checked.
    integrations: factWithin(
      "integrations",
      async () => {
        const since = performance.now();
        lookingSince = since;
        try {
          return await reads.integrations();
        } finally {
          // One replaced because it hung never ends the newer one's.
          if (lookingSince === since) {
            lookingSince = undefined;
          }
        }
      },
      { ...kept(5 * S), waitMs: 2 * wait }
    ),
    jobs: factWithin("jobs", reads.jobs, kept(5 * S)),
    origin: factWithin("origin", reads.origin, kept(5 * S)),
    // Read at each ask: an app just disconnected is gone from the very next answer.
    paired: factWithin("paired", reads.paired, kept(0)),
    people: factWithin("people", reads.people, kept(5 * MIN)),
    power: factWithin("power", reads.power, kept(15 * S)),
    // Read at each ask: a control just turned on says at once that macOS still has to allow it.
    screenAccess: factWithin("screen access", reads.screenAccess, kept(0)),
    screenWindows: factWithin(
      "screen windows",
      reads.screenWindows,
      kept(15 * S)
    ),
    unreadLanguage: factWithin(
      "text reading",
      reads.unreadLanguage,
      kept(30 * S)
    ),
    spending: factWithin("spending", reads.spending, kept(MIN, 10 * MIN)),
    today: factWithin("today", reads.today, kept(30 * S)),
    todoChecks: factWithin("todo list", reads.todoChecks, kept(MIN)),
    waiting: factWithin("waiting", reads.waiting, kept(15 * S)),
    browser: factWithin("browser", reads.browser, kept(MIN, 0)),
    tools: factWithin("agent tools", reads.tools, kept(MIN, 0)),
    work: factWithin("work", reads.work, kept(15 * S)),
    web: factWithin("web address", readWebAddress, kept(5 * S)),
  };
  // Invalidate overview's bridge + integration fact caches the instant a bridge links or restarts so the next poll
  // never serves stale "Signed out" state.
  onBridgeChecksForgotten(() => {
    facts.bridges.forget();
    facts.integrations.forget();
  });
  return async () => {
    syncBridgeLinkStamp();
    const [
      accounts,
      backup,
      bridges,
      changes,
      creditUsd,
      engines,
      google,
      holdings,
      imports,
      integrations,
      jobs,
      origin,
      paired,
      people,
      power,
      isScreenAllowed,
      screenWindows,
      unreadLanguage,
      spending,
      today,
      todoChecks,
      browser,
      tools,
      work,
      web,
    ] = await Promise.all([
      facts.accounts(),
      facts.backup(),
      facts.bridges(),
      facts.changes(),
      facts.credits(),
      facts.engines(),
      facts.google(),
      facts.holdings(),
      facts.imports(),
      facts.integrations(),
      facts.jobs(),
      facts.origin(),
      facts.paired(),
      facts.people(),
      facts.power(),
      facts.screenAccess(),
      facts.screenWindows(),
      facts.unreadLanguage(),
      facts.spending(),
      facts.today(),
      facts.todoChecks(),
      facts.browser(),
      facts.tools(),
      facts.work(),
      facts.web(),
    ]);
    // One that hangs is said in the end: past this, the answer goes out without it.
    if (
      integrations === undefined &&
      lookingSince !== undefined &&
      performance.now() - lookingSince < LOOK_WAITS * wait
    ) {
      return null;
    }
    // Last and alone: its first read holds the process for seconds, and would cost every other fact its time.
    const waiting = await facts.waiting();
    const now = clock();
    const engine = readEngine();
    const { integration, label: providerLabel } = providerStatusOf(engine);
    const memoryRead: MemoryRead = {
      ...(changes && { changes }),
      ...(jobs?.lastCaptureAt !== undefined && {
        lastCaptureAt: jobs.lastCaptureAt,
      }),
      now,
      ...(people !== undefined && { people }),
      ...(jobs?.nights && { nights: jobs.nights }),
      ...(jobs?.watcher && { watcher: jobs.watcher }),
    };
    const isNew = isNewMemory(memoryRead);
    // As saved now, never as a kept fact had it: a press shows in the very next answer.
    const saved = settings();
    const label = saved.aiDeferred ? "Not set up" : providerLabel;
    const version = process.env.LIFE_VERSION;
    const phones = jobs?.phones;
    const remote = origin && web && remoteOf(origin.at, web, now);
    const ai = integrations?.find((i) => i.id === "ai");
    const pendantIntegration = integrations?.find((i) => i.id === "pendant");
    const hasPendant =
      pendantIntegration !== undefined
        ? isPendantPaired(pendantIntegration)
        : undefined;
    const pendantChoice = pendantChoiceOf({
      hasPendant,
      noPendant: saved.phone?.noPendant,
    });
    const isPendantPairedNow =
      pendantChoice === "held"
        ? true
        : pendantChoice === "none" || hasPendant === false
          ? false
          : undefined;
    const agentAI =
      accounts?.agents.hasNoAccount === true
        ? undefined
        : accounts?.agents.effective;
    const pairedSat = readPairedApps(now.getTime()).find((a) => a.isSatellite);
    const satellite = satelliteOverviewOf({
      ...(pairedSat !== undefined && {
        desiredPaused: readSatelliteDesiredPaused(pairedSat.client),
      }),
      now,
      pairedSatellite: pairedSat,
      saved,
      statusByClient: readSatelliteStatus(),
    });
    const sources = sourceNodesOf(
      {
        bridges: bridges ?? { checking: [], down: [] },
        engine: { id: engine, label },
        ...(google && { google }),
        hidden: hiddenSourcesNow(),
        ...(holdings && {
          holdings: holdings.held,
          uncounted: holdings.uncounted,
        }),
        ...(imports && { imports }),
        ...(integrations && { integrations }),
        ...(isPendantPairedNow !== undefined && {
          isPendantPaired: isPendantPairedNow,
        }),
        isVoiceRead: jobs?.isVoiceRead === true,
        host,
        now,
        ...(today?.screen && {
          screen: { devices: today.screen.groups, ms: today.screen.ms },
        }),
        ...(today?.speech && {
          speech: { conversations: today.speech.groups, ms: today.speech.ms },
        }),
        ...(today && { today }),
        transcriber: settings().voice?.transcriber ?? "local",
      },
      new Set(
        registered
          .filter(
            (s) =>
              s.integration !== undefined &&
              s.retired !== true &&
              (appHere(s) || (s.photos !== undefined && satellite !== null))
          )
          .map((s) => s.name)
      )
    );
    const unreadyAgents =
      work?.state === "on"
        ? unreadyAgentsOf(accounts, isAgentCliInstalled)
        : [];
    const paymentsIntegration = integrations?.find((i) => i.id === "payments");
    const helperNodes = helperNodesOf({
      payments: paymentsHelperOf(paymentsIntegration),
      todoList: !isOn("todoList")
        ? { state: "off" }
        : todoChecks === undefined
          ? { state: "unknown" }
          : todoChecks.length > 0
            ? { state: "broken" }
            : { state: "ok" },
    });
    const life = [
      memoryNodeOf(memoryRead),
      agentsNodeOf({
        browserReadiness: browser ?? "unknown",
        unreadyAgents,
        tools: tools ?? "unknown",
        ...(agentAI !== undefined && work?.state === "on" && { agentAI }),
        now,
        ...(waiting !== undefined && { waiting }),
        ...(work && { work }),
      }),
      ...helperNodes,
      phoneNodeOf({
        ...(paired && {
          isPaired: paired.hasPhone,
        }),
        ...(Array.isArray(phones) && {
          heardAt: phones[0]?.observedAt ?? null,
        }),
        now,
        ...(remote && { remote }),
      }),
      aiNodeOf({
        ...(accounts && { accounts }),
        ...(creditUsd !== undefined && { creditUsd }),
        engine: {
          label,
          privacy: saved.aiDeferred
            ? "No AI account selected."
            : integration.privacy,
        },
        ...(ai && {
          integration: {
            isOffline: ai.state === "broken",
            isUnread: ai.isUnread,
            isWaiting: ai.state === "waiting_on_user",
            isWaitingOnCredit: ai.requirements.every(
              (q) =>
                q.done ||
                q.kind === "credits" ||
                (q.kind === "key" && q.optional === true)
            ),
            // Broken with its own key not done: refused, never an outage.
            ...(ai.state === "broken" &&
              ai.requirements.some(
                (q) => q.kind === "key" && q.optional !== true && !q.done
              ) && { keyRefusedWhy: ai.why }),
          },
        }),
        isDeferred: saved.aiDeferred === true,
        isNew,
        now,
        ...(spending && { spending }),
        zone: zoneNow() ?? systemZone() ?? "UTC",
      }),
      backupNodeOf({
        ...(backup && { backup }),
        hostId: readOrCreateHostId(),
        isPaused: saved.backup !== undefined && !isBackupOn(saved),
        now,
      }),
    ];
    const controls: ControlsRead = {
      ...(paired && { apps: paired.apps }),
      ...catalogNow(),
      ...(engines && { engines }),
      host,
      ...(isScreenAllowed !== undefined && { isScreenAllowed }),
      ...(power && { power }),
      ...(screenWindows !== undefined && { screenWindows }),
      settings: saved,
      ...(unreadLanguage !== undefined && { unreadLanguage }),
    };
    const lifeControls: Record<string, ReturnType<typeof aiControlsOf>> = {
      ai: isNew ? [] : aiControlsOf(controls),
      backup: backupControlsOf(controls),
      "phone-app": appControlsOf(controls),
    };
    const computerIdentity = await readHostComputerFresh();
    const nodes = {
      computer: nodeOnThisComputer(
        overviewNodeOf({
          about: "Where Life runs and keeps everything.",
          controls: drawn(computerControlsOf(controls), host.computerWord),
          facts:
            version === undefined ? [] : [{ label: "Version", value: version }],
          group: 0,
          health: hasGatewayStartFailed() ? "broken" : "ok",
          ...(computerIdentity !== undefined && {
            hostComputer: computerIdentity,
          }),
          icon: "computer",
          id: "computer",
          line: hasGatewayStartFailed() ? HALF_STARTED : "",
          name: host.computerWord === "Mac" ? "This Mac" : "This PC",
          status: hasGatewayStartFailed()
            ? "Life didn't fully start"
            : "Life is running",
        }),
        host.computerWord
      ),
      life: life.map((n) => ({
        ...nodeOnThisComputer(n, host.computerWord),
        controls: drawn(lifeControls[n.id] ?? [], host.computerWord),
      })),
      sources: [
        ...sources.map((n) => {
          // One never connected has its own button and nothing to hide yet.
          const isKnown =
            saved.sources.some((s) => s === n.id) ||
            (holdings?.held.get(n.id)?.count ?? 0) > 0;
          const node = nodeOnThisComputer(n, host.computerWord);
          const isPhotos =
            registered.find((s) => s.name === n.id)?.photos !== undefined;
          const photosOnSat =
            isPhotos &&
            satellite !== null &&
            saved.photos?.source === "satellite";
          const extraControls =
            isPhotos && satellite !== null
              ? [collectOnControlOf(controls, "photos", satellite.name)]
              : [];
          const baseControls =
            isKnown && integrations !== undefined
              ? [sourceControlOf(controls, n)]
              : [];
          const allControls = [...baseControls, ...extraControls];
          return {
            ...node,
            ...(isPhotos
              ? {
                  collectedOn: photosOnSat
                    ? ("satellite" as const)
                    : ("primary" as const),
                }
              : {}),
            ...(baseControls.length > 0 && node.action?.does.kind === "turn_on"
              ? { action: null }
              : {}),
            ...(allControls.length > 0
              ? { controls: drawn(allControls, host.computerWord) }
              : {}),
          };
        }),
        // Promoted "Remember the screen" source row (separate from Screen Time), preserving its drill-down control.
        (() => {
          const isOn = saved.screen?.remembersWords === true;
          const onSat =
            satellite !== null && saved.screen?.source === "satellite";
          const missingLocal = isOn && !onSat && isScreenAllowed === false;
          const missingSat =
            isOn &&
            onSat &&
            satellite.missingPermissions.includes("screen_recording");
          const health = !isOn
            ? ("off" as const)
            : missingLocal || missingSat
              ? ("broken" as const)
              : ("ok" as const);
          const line = !isOn
            ? "Off"
            : missingLocal || missingSat
              ? "No access"
              : screenWindows !== undefined && screenWindows > 0
                ? `${screenWindows.toLocaleString("en-US")} windows`
                : "Nothing yet";
          const status = !isOn
            ? "Off."
            : missingSat
              ? `Allow Screen Recording on ${satellite.name}.`
              : missingLocal
                ? "Needs Screen Recording on this computer."
                : onSat
                  ? `Reading words on ${satellite.name}.`
                  : "Reading words on this computer.";
          const swControls = [
            screenWordsControlOf(controls),
            ...(satellite !== null
              ? [collectOnControlOf(controls, "screen-words", satellite.name)]
              : []),
          ];
          return nodeOnThisComputer(
            overviewNodeOf({
              about: "The words in the window you use, never pictures.",
              arrived: screenWindows ?? 0,
              collectedOn: onSat ? "satellite" : "primary",
              controls: drawn(swControls, host.computerWord),
              group: 3,
              health,
              icon: "computer",
              id: "screen-words",
              line,
              name: "Remember the screen",
              privacy: onSat
                ? `Words only, never pictures. Password managers and private windows are skipped. They go from ${satellite.name} to this computer, and nowhere else until your AI reads them to answer you.`
                : "Words only, never pictures. Password managers and private windows are skipped. They stay on this computer until your AI reads them to answer you.",
              status,
            }),
            host.computerWord
          );
        })(),
      ],
    };
    const sumOf = (ids: (id: string, group: number) => boolean) => {
      const mine = nodes.sources.filter((n) => ids(n.id, n.group));
      return today === undefined ||
        mine.some((n) => today.unreadable.includes(n.id))
        ? undefined
        : mine.reduce((n, s) => n + s.arrived, 0);
    };
    const messages = sumOf((_, group) => group === 0);
    const emails = sumOf((id) => id === "gmail" || id === "mail");
    const isListening = nodes.sources.some(
      (n) => n.id === "voice" && n.health === "ok"
    );
    return {
      ...headlineOf({
        hasBrokenTools:
          work?.state !== "stopped" &&
          tools !== undefined &&
          tools !== "unknown" &&
          tools !== "ok",
        ...nodes,
        isNew,
        isWatcherStopped: memoryRead.watcher === "stopped",
        today: {
          ...(emails !== undefined && { emails }),
          ...(messages !== undefined && { messages }),
          ...(today?.speech && {
            speech:
              isListening && today.speech.ms > 0
                ? durationWordsOf(today.speech.ms)
                : "",
          }),
        },
      }),
      ...nodes,
      observedAt: now.toISOString(),
      satellite,
    };
  };
}

/** The accounts Ask Life and agents aren't shown ready on, each under its own name: one entry when both run on the same. */
export function unreadyAgentsOf(
  accounts: AIAccountsOverview | undefined,
  isCliInstalled: (instanceId: string | undefined) => boolean
): UnreadyAgent[] {
  const entryOf = (
    { effective, instanceId }: { effective: string; instanceId?: string },
    scope: UnreadyAgent["scope"]
  ): UnreadyAgent => ({
    kind: isCliInstalled(instanceId) ? "not_ready" : "missing_cli",
    provider: effective,
    scope,
  });
  const agents =
    accounts?.agents.isUnready === true ? accounts.agents : undefined;
  const askLife =
    accounts?.askLife.isUnready === true ? accounts.askLife : undefined;
  if (agents && askLife && agents.instanceId === askLife.instanceId) {
    return [entryOf(agents, "both")];
  }
  return [
    ...(askLife ? [entryOf(askLife, "ask_life")] : []),
    ...(agents ? [entryOf(agents, "agents")] : []),
  ];
}

export function paymentsHelperOf(
  paymentsIntegration: Integration | undefined
): NonNullable<HelpersRead["payments"]> {
  if (
    paymentsIntegration === undefined ||
    paymentsIntegration.state === "off"
  ) {
    return { state: "off" };
  }
  if (paymentsIntegration.state !== "broken") {
    return { state: "ok" };
  }
  return {
    state: "broken",
    ...(paymentsIntegration.why !== undefined && {
      why: paymentsIntegration.why,
    }),
  };
}

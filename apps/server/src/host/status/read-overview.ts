import { clock, HOUR, MIN } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { systemZone } from "../../core/platform";
import { isBackupOn, settings } from "../../core/settings";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { zoneNow } from "../../memory/time/zone-store";
import { appHere, SOURCES } from "../../memory/units/sources";
import {
  isAgentCliInstalled,
  providerStatusOf,
  readEngine,
} from "../../models/llm";
import type { Descriptor } from "../../sources/shared/contract";
import type { Overview } from "../../wire/overview";
import { readOrCreateHostId } from "../backups/move-lease";
import {
  onBridgeChecksForgotten,
  syncBridgeLinkStamp,
} from "../bridges/bridge-check";
import { readPairedApps } from "../connector/oauth-store";
import {
  readSatelliteDesiredPaused,
  readSatelliteStatus,
} from "../connector/satellite-status";
import type { ReadWebAddress } from "../connector/web-address-state";
import { remoteOf } from "../connector/web-address-state";
import { HALF_STARTED, hasGatewayStartFailed } from "../health/gateway-start";
import type { Integration } from "../integrations/integrations";
import { isPendantPaired, pendantChoiceOf } from "../integrations/integrations";
import { hostPlatform } from "../platform/host-platform";
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import { makeDisplayProbeCache } from "../settings/display-probes";
import { factWithin, WAIT_MS } from "./fact-within";
import type { HelpersRead, MemoryRead, UnreadyAgent } from "./life-nodes";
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
  screenWordsControlOf,
  sourceControlOf,
} from "./overview-controls";
import { headlineOf } from "./overview-headline";
import type { OverviewReads } from "./overview-reads";
import { OVERVIEW_READS } from "./overview-reads";
import { satelliteOverviewOf } from "./overview-satellite";
import {
  durationWordsOf,
  nodeOnThisComputer,
  overviewNodeOf,
} from "./overview-words";
import type { OverviewHost } from "./source-nodes";
import { sourceNodesOf } from "./source-nodes";

export type { OverviewReads } from "./overview-reads";
export {
  connectionsOf,
  coveredMsOf,
  OVERVIEW_READS,
  watcherOf,
} from "./overview-reads";
export { satelliteOverviewOf } from "./overview-satellite";

// `GET /status/overview`: every fact Life's window shows, each from its own read (the plan's fact table,
// `plan/2026-12-22-computer-overview.md`), each bounded by `factWithin`. Nothing is decided here: the nodes are.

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
        engine:
          saved.aiDeferred === true
            ? null
            : { id: engine, label: providerLabel },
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
        ...(Array.isArray(phones) && {
          heardAt: phones[0]?.observedAt ?? null,
        }),
        ...(paired && {
          isPaired: paired.hasPhone,
        }),
        ...(saved.setupSkipped?.includes("reach") === true && {
          isRemoteSkipped: true,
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
        controls: [
          ...n.controls,
          ...drawn(lifeControls[n.id] ?? [], host.computerWord),
        ],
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
          const missingOcr = isOn && !onSat && unreadLanguage !== undefined;
          const missingSat =
            isOn &&
            onSat &&
            satellite.missingPermissions.includes("screen_recording");
          const uncheckedLocal =
            isOn && !onSat && isScreenAllowed === undefined;
          const health = !isOn
            ? ("off" as const)
            : missingLocal || missingSat || missingOcr
              ? ("broken" as const)
              : uncheckedLocal
                ? ("unknown" as const)
                : ("ok" as const);
          const line = !isOn
            ? "Off"
            : missingLocal || missingSat
              ? "No access"
              : missingOcr
                ? "No text reading"
                : uncheckedLocal
                  ? "Not checked"
                  : screenWindows !== undefined && screenWindows > 0
                    ? `${screenWindows.toLocaleString("en-US")} windows`
                    : "Nothing yet";
          const status = !isOn
            ? "Off."
            : missingSat
              ? `Allow Screen Recording on ${satellite.name}.`
              : missingLocal
                ? "Needs Screen Recording on this computer."
                : missingOcr
                  ? `Needs text reading for ${unreadLanguage}.`
                  : uncheckedLocal
                    ? "Couldn’t check screen access right now."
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

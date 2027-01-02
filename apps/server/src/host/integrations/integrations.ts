// The integrations (`docs/glossary.md`), served to setup, `/status/integrations`, `read_integrations`, and `bun life bridge`.
// App reads share the snapshot's caches. An explicit agent check can bypass them.

import { existsSync } from "node:fs";

import {
  cached,
  cachedNonBlockingState,
  forgetCached,
} from "../../core/cached";
import { clock, daysBefore, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { isOn } from "../../core/outputs";
import { settings } from "../../core/settings";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import { localDate } from "../../memory/time/zone-store";
import {
  appHere,
  enabledSources,
  keptStores,
  readySources,
  SOURCES,
} from "../../memory/units/sources";
import {
  providerStatusOf,
  readEngine,
  readEngineCheck,
  readPortraitEngine,
} from "../../models/llm";
import {
  hasPaymentsConflict,
  payments,
  paymentsBackendName,
} from "../../payments/backend";
import { archiveDb } from "../../sources/archive/archived";
import type { Descriptor, Holding } from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import type { IntegrationTerms } from "../../wire/integration";
import { takesOwnKeys } from "../bridges/app-keys";
import {
  bridgeChecksNow,
  type latestBridgeChecks,
} from "../bridges/bridge-check";
import { readPairedApps } from "../connector/oauth-store";
import { wantsSignIn } from "../health/networks-to-sign-in";
import { safe } from "../health/safe-read";
import { hostPlatform } from "../platform/host-platform";
import { voiceStatus } from "../processes/voice";
import type { HoldingSource } from "./backfill-estimate";
import { backfillEstimateOf, readBackfillState } from "./backfill-estimate";
import {
  aiFactsOf,
  backfillLineOf,
  GOOGLE_TERMS,
  hasFirstCopyOf,
  holdingCacheOf,
  integrationOf,
  needsAccess,
  pickedAloneOf,
  portraitTermsOf,
  requirementsOf,
  sourceLinesOf,
  VOICE_TERMS,
} from "./integration-builders";
import type { FactReads, IntegrationReads } from "./integration-facts";
import {
  integrationFactsOf,
  isDoneOf,
  isGoogleSet,
  isHiddenInSetupOf,
  pendantOf,
  readIntegrationReads,
  requirementOf,
} from "./integration-facts";
import type { IntegrationFacts } from "./integration-health";
import { googleProblemOf } from "./integration-health";
import type { HowFarBack, Integration } from "./integration-types";
import { pendantChoiceOf } from "./integration-types";
import { networkSetupOf } from "./network-setup";
import { pausedImportsNow } from "./paused-imports";

export {
  aiFactsOf,
  backfillLineOf,
  holdingCacheOf,
  holdsLineOf,
  integrationOf,
  missingOf,
  needsAccess,
  pickedAloneOf,
  requirementsOf,
} from "./integration-builders";
export type { FactReads, IntegrationReads } from "./integration-facts";
export {
  integrationFactsOf,
  isDoneOf,
  isGoogleSet,
  isHiddenInSetupOf,
  readIntegrationReads,
  readNetworkIntegrationReads,
} from "./integration-facts";
export type { Integration } from "./integration-types";
export { isPendantPaired, pendantChoiceOf } from "./integration-types";

/** Payments' facts and terms while they are on: its backend's last bank read, read once a minute; none while off. */
export async function readPayments(
  now: Date
): Promise<{ facts: IntegrationFacts; terms: IntegrationTerms } | undefined> {
  const backend = payments();
  if (!backend) {
    return undefined;
  }
  const sync = await cached("payments sync", MIN, () =>
    safe(() => backend.readSync({ timeoutMs: 10_000 }))
  );
  if (payments() !== backend) return undefined;
  const facts: IntegrationFacts = {
    kind: "payments",
    now: now.getTime(),
    on: true,
    requirements: [],
    sync: sync.ok ? { ok: true, ...sync.value } : sync,
  };
  return { facts, terms: backend.integration };
}

/** The broken setup he switched off himself, by the fix ask's ref: one that ends this way was not fixed. */
export function turnedOffSetupOf(): string[] {
  const on = enabledSources();
  return [
    ...NETWORKS.flatMap((n) =>
      wantsSignIn(n)
        ? []
        : [`fix:signed-out/${n.name}`, `fix:broken/source/${n.name}`]
    ),
    ...(on.some(needsAccess) ? [] : ["fix:broken/access"]),
    ...(isOn("backup") ? [] : ["fix:broken/backup"]),
    ...(isOn("todoList") ? [] : ["fix:broken/todo-list"]),
    ...(settings().screen?.remembersWords === true &&
    settings().screen?.source !== "satellite"
      ? []
      : ["fix:broken/computer_screen"]),
    ...(isGoogleSet(new Set(on.map((d) => d.name)))
      ? []
      : ["fix:broken/google"]),
    ...(on.some((d) => d.kind === "voice") ? [] : ["fix:broken/voice"]),
  ];
}

/**
 * "How far back" for the AI's integration: up to three ranges, each priced by `backfillEstimateOf` over every ready
 * source's holding on the engine now; "Everything" starts at the earliest and is omitted while no source has one yet.
 * Pure: the holding, the engine and the pick come in.
 */
export function howFarBackOf(o: {
  engine: Engine;
  picked: string | undefined;
  sources: readonly HoldingSource[];
  today: string;
}): HowFarBack {
  const earliest = o.sources.reduce<string | undefined>(
    (at, s) =>
      s.holding?.earliest !== undefined &&
      s.holding.earliest !== null &&
      s.holding.earliest !== "" &&
      (at === undefined || at === "" || s.holding.earliest < at)
        ? s.holding.earliest
        : at,
    undefined
  );
  const choices = [
    { from: daysBefore(o.today, 91), label: "The last 3 months" },
    {
      from: daysBefore(o.today, 365),
      label: "The last year",
      pick: true as const,
    },
    ...(earliest !== undefined && earliest !== ""
      ? [{ from: earliest.slice(0, 10), label: "Everything" }]
      : []),
  ].map((c) => {
    const { hours, tokens, usd } = backfillEstimateOf(
      o.sources,
      c.from,
      o.engine,
      o.today
    );
    return { ...c, hours, tokens, ...(usd === undefined ? {} : { usd }) };
  });
  return {
    choices,
    ...(o.picked !== undefined && o.picked !== "" ? { picked: o.picked } : {}),
  };
}

/** How long a first copy holds the ranges back. ponytail: one that takes longer is priced on what it holds by then. */
const FIRST_COPY_WAIT_MS = 3 * MIN;
/** When this process first saw each source's first copy still to come. */
const uncopiedSince = new Map<string, number>();

/**
 * The sources just turned on whose first copy isn't done: they may be read, so they count as not counted yet, never as
 * empty (a range would be priced without them). One that fails, or takes longer than `FIRST_COPY_WAIT_MS`, holds
 * nothing up.
 */
export const uncopiedSourcesOf = (
  sources: readonly Descriptor[],
  reads: Pick<IntegrationReads, "failingStores"> & FactReads,
  since = uncopiedSince,
  hasFirstCopy = hasFirstCopyOf
): string[] => {
  // Turned off since: turned on again, it waits anew.
  for (const name of since.keys()) {
    if (!sources.some((d) => d.name === name)) {
      since.delete(name);
    }
  }
  return sources
    .filter((d) => {
      const isWaiting =
        d.bridge === undefined &&
        !hasFirstCopy(d) &&
        !reads.failingStores.has(d.name) &&
        requirementsOf(d).every((x) => isDoneOf(x, d.name, reads));
      if (!isWaiting) {
        since.delete(d.name);
        return false;
      }
      const from = since.get(d.name) ?? reads.t;
      since.set(d.name, from);
      return reads.t - from < FIRST_COPY_WAIT_MS;
    })
    .map((d) => d.name);
};

/** What each ready source holds. */
const holdingSourcesOf = (): {
  hasPendingHoldings: boolean;
  holdingSources: HoldingSource[];
} => {
  let hasPendingHoldings = false;
  const holdingSources: HoldingSource[] = readySources().map((d) => {
    const state = d.holding
      ? cachedNonBlockingState<Holding | undefined>({
          fallback: undefined,
          ...holdingCacheOf(d),
          read: () => d.holding?.() ?? undefined,
          retryNullAfter: 10_000,
        })
      : { isSettled: true, value: undefined };
    hasPendingHoldings ||= !state.isSettled;
    return { holding: state.value ?? null, name: d.name };
  });
  return { hasPendingHoldings, holdingSources };
};

/**
 * What Life holds from each source he turned off, so Your data lists every source he ever connected: its archive's
 * copy when it keeps one (the same line as when on), else memory's units. No app he turned off is opened; a source
 * that holds nothing (never connected) has no entry. Each read cached an hour, off the request.
 */
export const offHoldingsOf = (
  on: ReadonlySet<string>,
  readMemory = readMemoryHoldings
): Map<string, Holding> => {
  const off = SOURCES.filter(
    (d) => d.integration !== undefined && !on.has(d.name)
  );
  // A failed or unbuilt index read settles as null and is tried again in 10 s, never an empty hour.
  const memory = off.some((d) => d.store === undefined)
    ? cachedNonBlockingState<Map<string, Holding> | null>({
        fallback: null,
        key: "holding:memory",
        ms: 60 * MIN,
        read: readMemory,
        retryNullAfter: 10_000,
      }).value
    : null;
  return new Map(
    off.flatMap((d): [string, Holding][] => {
      if (d.store === undefined) {
        const held = memory?.get(d.name);
        return held === undefined ? [] : [[d.name, held]];
      }
      // No archive file: nothing archived, nothing to open.
      if (!existsSync(archiveDb(d.name))) {
        return [];
      }
      const archived = cachedNonBlockingState<Holding | undefined>({
        fallback: undefined,
        ...holdingCacheOf(d),
        read: () => d.holding?.() ?? undefined,
        retryNullAfter: 10_000,
      }).value;
      return archived === undefined ? [] : [[d.name, archived]];
    })
  );
};

/** Each source read on the Mac as an integration (bridged ones are networks'): the voice source is the pendant. */
export const sourceIntegrationsOf = (
  reads: IntegrationReads,
  linesFor: (d: Descriptor) => {
    backfill?: string;
    holds?: string;
  } = () => ({}),
  sources: readonly Descriptor[] = SOURCES
) => {
  const hasSatellite = readPairedApps().some((a) => a.isSatellite === true);
  return (
    sources
      .flatMap((d) =>
        d.integration !== undefined &&
        !d.bridge &&
        (appHere(d) || (d.photos !== undefined && hasSatellite))
          ? [{ d, lines: linesFor(d), terms: d.integration }]
          : []
      )
      // A retired source shows only while on or while it still holds something of his.
      .filter(
        ({ d, lines }) =>
          d.retired !== true ||
          reads.on.has(d.name) ||
          lines.holds !== undefined
      )
      .map(({ d, lines, terms }) =>
        integrationOf({
          ...lines,
          ...(d.appearance ? { appearance: d.appearance } : {}),
          facts: integrationFactsOf(d, reads),
          group: d.kind === "voice" ? "voice" : "sources",
          icon: d.name,
          id: d.kind === "voice" ? "pendant" : `source:${d.name}`,
          isHiddenInSetup: isHiddenInSetupOf(d, reads),
          name: d.label,
          source: d.name,
          terms,
        })
      )
  );
};

/**
 * Each messaging network as an integration, in NETWORKS order. `sources`: a test's in place of this host's.
 */
export const networkIntegrationsOf = (
  reads: IntegrationReads,
  linesFor: (d: Descriptor) => {
    backfill?: string;
    holds?: string;
  } = () => ({}),
  sources: readonly Descriptor[] = SOURCES
) =>
  NETWORKS.flatMap((n: Network) =>
    sources
      .flatMap((d) =>
        d.bridge === n && appHere(d) && d.integration !== undefined
          ? [{ d, terms: d.integration }]
          : []
      )
      .map(({ d, terms }) => {
        const lines = linesFor(d);
        const b = reads.bridges.get(n.name);
        const facts = integrationFactsOf(d, reads);
        const setup = networkSetupOf({
          check: b,
          hasMessages: lines.holds !== undefined,
          isOn: facts.on,
          takesOwnKeys: takesOwnKeys(n),
        });
        return integrationOf({
          ...lines,
          ...(setup === "offered" && { canAddFromPhone: true }),
          ...(reads.bridgeFiles?.has(n.name) === true && { canRemove: true }),
          bridgeLinked: b?.signedIn === true,
          facts:
            setup === "offered" && facts.kind === "source"
              ? { ...facts, canAddFromPhone: true }
              : facts,
          group: "messaging",
          icon: n.name,
          id: `network:${n.name}`,
          isHomeserverMissing: reads.isHomeserverMissing,
          name: n.label,
          ...((facts.on || !n.hasOwnArchive) &&
            b?.needsSignIn && { needsSignIn: true }),
          setup,
          source: d.name,
          terms,
        });
      })
  );

export interface IntegrationsDeps {
  recheckGoogle?: boolean;
  readBridges?: typeof latestBridgeChecks;
  /** Optional read of what memory holds per source (default `readMemoryHoldings`). */
  readMemoryHoldings?: () => Map<string, Holding> | null;
  /** Optional AI engine readiness probe (default keeps cached `readEngineCheck`). */
  readEngineCheck?: typeof readEngineCheck;
  /** Optional voice status probe (default keeps cached `voiceStatus`). */
  voiceStatus?: typeof voiceStatus;
}

/** `target`'s check, asked at most once a minute whoever reads it. */
export const readEngineCheckFor = (
  target: Engine,
  deps: IntegrationsDeps = {}
): ReturnType<typeof readEngineCheck> =>
  deps.readEngineCheck === undefined
    ? cached(
        `engine check:${target}:${settings().aiDeferred === true}`,
        MIN,
        () => readEngineCheck(target)
      )
    : deps.readEngineCheck(target);

const readVoiceStatusFor = (
  deps: IntegrationsDeps
): ReturnType<typeof voiceStatus> =>
  deps.voiceStatus === undefined
    ? cached("voice", 15_000, () => voiceStatus())
    : deps.voiceStatus();

/** A turn has one second. Recheck Google outside its consent revision only on an explicit tool call. */
export const readAgentIntegrations = (reason: "turn" | "tool" = "turn") => {
  forgetCached("integration mac");
  return integrationsNow(clock(), {
    readBridges: bridgeChecksNow,
    recheckGoogle: reason === "tool",
    readEngineCheck,
    voiceStatus,
  });
};

/**
 * Every integration now, in the order a user meets them: the AI, voice, Google, each source on this system, payments
 * while they are on, then each messaging network. Served to the host app's setup window and the phone.
 */
export async function integrationsNow(
  now = clock(),
  deps: IntegrationsDeps = {}
): Promise<Integration[]> {
  const engine = readEngine();
  const portraitEngine = readPortraitEngine();
  const { integration: aiTerms, label } = providerStatusOf(engine);
  const today = localDate(now.toISOString());
  const from = settings().backfillFrom;
  const state = readBackfillState();
  const [reads, engineCheck, portraitCheck, paused, paymentsRead, v] =
    await Promise.all([
      readIntegrationReads(now, deps.readBridges, deps.recheckGoogle),
      readEngineCheckFor(engine, deps),
      portraitEngine === engine
        ? undefined
        : readEngineCheckFor(portraitEngine, deps),
      pausedImportsNow(),
      readPayments(now),
      readVoiceStatusFor(deps),
    ]);
  // Asked before the counts: a copy that ends in between holds the ranges for one more read, never prices a part.
  const isCopying = uncopiedSourcesOf(keptStores(), reads).length > 0;
  const { hasPendingHoldings, holdingSources } = holdingSourcesOf();
  const isStillCounting = hasPendingHoldings || isCopying;
  const facts = aiFactsOf(engineCheck, aiTerms);
  const portraits = portraitTermsOf(engine, portraitEngine, portraitCheck);
  const holding = new Map([
    ...offHoldingsOf(reads.on, deps.readMemoryHoldings),
    ...holdingSources.map((s) => [s.name, s.holding] as const),
  ]);
  const pausedNames = new Set(paused.map((p) => p.source));
  const linesFor = (d: Descriptor) => {
    const held = holding.get(d.name) ?? null;
    const isPaused = pausedNames.has(d.name);
    return sourceLinesOf(held, isPaused);
  };
  const memoryAi = integrationOf({
    backfill: backfillLineOf({
      engine,
      from,
      name: "ai",
      on: true,
      paused: false,
      sources: holdingSources,
      state,
      today,
    }),
    facts,
    group: "ai",
    howFarBack: isStillCounting
      ? pickedAloneOf(from)
      : howFarBackOf({ engine, picked: from, sources: holdingSources, today }),
    icon: engine,
    id: "ai",
    name: label,
    terms: aiTerms,
  });
  const ai: Integration = portraits
    ? {
        ...memoryAi,
        privacy: `${memoryAi.privacy} ${portraits.privacy}`,
        requirements: [...memoryAi.requirements, ...portraits.requirements],
      }
    : memoryAi;
  const voiceSource = SOURCES.find((d) => d.kind === "voice");
  const currentSettings = settings();
  const isPaired =
    pendantChoiceOf({
      hasPendant:
        reads.life.ok === true ? Boolean(pendantOf(reads)) : undefined,
      noPendant: currentSettings.phone?.noPendant,
    }) === "held";
  const speechNeedsSetup =
    isPaired && "speechNeedsSetup" in v ? v.speechNeedsSetup : undefined;
  const voiceAnswering = "answering" in v && v.answering === true;
  const voice = integrationOf({
    facts: {
      answering: voiceAnswering,
      kind: "voice",
      line: v.line,
      speechNeedsSetup,
      on: !!voiceSource && reads.on.has(voiceSource.name),
      requirements: [],
    },
    group: "voice",
    icon: "voice",
    id: "voice",
    name: "Voice",
    terms: VOICE_TERMS,
  });
  const google = integrationOf({
    facts: {
      kind: "google",
      ...googleProblemOf(reads.google, reads.accountsShortOfGrant),
      on: isGoogleSet(reads.on),
      requirements: GOOGLE_TERMS.requirements.map((x) =>
        requirementOf(x, "google", reads)
      ),
    },
    group: "sources",
    icon: "google",
    id: "google",
    name: "Google",
    terms: GOOGLE_TERMS,
  });
  const paymentsRow: Integration[] = hasPaymentsConflict()
    ? [
        {
          group: "sources",
          icon: "payments",
          id: "payments",
          isHiddenInSetup: true,
          name: "Payments",
          privacy: "",
          requirements: [],
          state: "broken",
          value: { answer: "", ask: "" },
          why: "More than one payments plugin is on. Keep just one on to read payments.",
        },
      ]
    : paymentsRead
      ? [
          integrationOf({
            ...paymentsRead,
            group: "sources",
            icon: "payments",
            id: "payments",
            isHiddenInSetup: true,
            name: paymentsBackendName() ?? "Payments",
          }),
        ]
      : [];
  return [
    currentSettings.aiDeferred
      ? {
          ...ai,
          ...(hostPlatform.setupPage("ai") && { openStep: "ai" }),
          name: "AI account",
          icon: "ai",
          state: "off",
          why: "Choose an AI account to start memory.",
          requirements: [],
          privacy: "No AI account selected.",
        }
      : ai,
    voice,
    google,
    ...sourceIntegrationsOf(reads, linesFor),
    ...paymentsRow,
    ...networkIntegrationsOf(reads, linesFor),
  ];
}

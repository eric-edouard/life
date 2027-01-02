// The integrations (`docs/glossary.md`), served to setup, `/status/integrations`, `read_integrations`, and `bun life bridge`.
// Nothing is stored here: every read is cached in process under the snapshot's keys.

import { existsSync } from "node:fs";

import {
  cached,
  cachedNonBlockingState,
  forgetCached,
} from "../../core/cached";
import { clock, daysBefore, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import {
  readAccountsShortOfGrant,
  readGoogleAccountsResult,
  readGoogleConsentRevision,
} from "../../core/gog";
import { isOn } from "../../core/outputs";
import { systemZone } from "../../core/platform";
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
import type {
  Descriptor,
  Holding,
  Newest,
} from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import { newestTurn } from "../../voice-server/voice-store";
import type {
  IntegrationAppearance,
  IntegrationTerms,
  Requirement,
} from "../../wire/integration";
import { FIXED_MAC_STEPS } from "../../wire/settings/mac-step-catalog";
import { takesOwnKeys } from "../bridges/app-keys";
import {
  bridgeChecksNow,
  latestBridgeChecks,
  onBridgeChecksForgotten,
  syncBridgeLinkStamp,
} from "../bridges/bridge-check";
import { hasBridgeFiles, isHomeserverInstalled } from "../bridges/bridges";
import { readPairedApps } from "../connector/oauth-store";
import { wantsSignIn } from "../health/networks-to-sign-in";
import { safe } from "../health/safe-read";
import { hostPlatform } from "../platform/host-platform";
import { readFullDiskAccess } from "../platform/mac-access";
import { archiveFailing } from "../processes/archive";
import { voiceStatus } from "../processes/voice";
import type { BackfillState, HoldingSource } from "./backfill-estimate";
import {
  backfillEstimateOf,
  backfillProgressOf,
  readBackfillState,
} from "./backfill-estimate";
import type {
  IntegrationFacts,
  IntegrationHealth,
  IntegrationState,
  MetRequirement,
} from "./integration-health";
import {
  archiveWhyOf,
  googleProblemOf,
  integrationHealthOf,
  PHONE_SILENT_MS,
  quietestAt,
  wokeAt,
} from "./integration-health";
import type { NetworkSetup } from "./network-setup";
import { networkSetupOf } from "./network-setup";
import { pausedImportsNow } from "./paused-imports";

/** Whether a pendant integration has a paired pendant (`device`/`pendant` requirement done). */
export const isPendantPaired = (
  integration: Pick<Integration, "requirements">,
  defaultWhenAbsent = false
): boolean => {
  const req = integration.requirements.find(
    (r) => r.kind === "device" && r.what === "pendant"
  );
  return req ? req.done : defaultWhenAbsent;
};

/** What keeps a source from being read. */
export const missingOf = (d: Descriptor) => d.missing?.();

/** Whether a source's first copy is done, by its own record or, without one, by its archive. */
const hasFirstCopyOf = (d: Descriptor) =>
  d.store?.hasFirstCopy?.() ?? missingOf(d) === undefined;

/**
 * Where a source's count is kept, and how long: an hour, but one taken before its first copy is done is kept apart and
 * for 10 s, so it never stands for the whole. Every reader of `Descriptor.holding` caches it here.
 */
export const holdingCacheOf = (d: Descriptor) =>
  d.store === undefined || hasFirstCopyOf(d)
    ? { key: `holding:${d.name}`, ms: 60 * MIN }
    : { key: `holding:${d.name}:first`, ms: 10_000 };

/** Every source's newest item (`Descriptor.newest`), each read by its own module. */
const newestOf = async () =>
  new Map(
    await Promise.all(
      enabledSources().map(
        async (d) =>
          [
            d.name,
            await cached(`newest:${d.name}`, 3000, () =>
              safe(
                async (): Promise<Newest> =>
                  (await d.newest?.()) ?? { at: null }
              )
            ),
          ] as const
      )
    )
  );

/**
 * What a messaging network's integration facts read, each cached: the bridge checks, the archive's failing stores and
 * each source's read state. No Google, voice server or AI reads, so a process that only needs the networks calls no
 * one else.
 */
export async function readNetworkIntegrationReads(
  now: Date,
  readBridges = latestBridgeChecks
) {
  const [failingStores, bridgeChecks, newest, mac] = await Promise.all([
    cached("failing", 15_000, async () => new Map(await archiveFailing())),
    readBridges(),
    newestOf(),
    // What each source still lacks and Full Disk Access: each a disk read, so read once per window.
    cached("integration mac", 5000, () => {
      const fullDiskAccess = readFullDiskAccess();
      const on = new Set(enabledSources().map((d) => d.name));
      const bridgeFiles = new Set(
        NETWORKS.filter((n) => hasBridgeFiles(n)).map((n) => n.name)
      );
      return {
        bridgeFiles,
        fullDiskAccess,
        missing: new Map(SOURCES.map((d) => [d.name, missingOf(d)])),
        on,
        storeAbsent: new Map(
          SOURCES.map((d) => [
            d.name,
            !d.bridge && on.has(d.name) ? (d.storeAbsent?.() ?? false) : false,
          ])
        ),
      };
    }),
  ]);
  return {
    ...mac,
    bridges: bridgeChecks,
    failingStores,
    isHomeserverMissing: !(await isHomeserverInstalled()) || undefined,
    newest,
    now,
    t: now.getTime(),
  };
}

/** What the integration facts read, each cached (the snapshot's reads hold the same, under the same cache keys). */
export async function readIntegrationReads(
  now: Date,
  readBridges = latestBridgeChecks
) {
  const revision = readGoogleConsentRevision();
  const [network, life, turn, google] = await Promise.all([
    readNetworkIntegrationReads(now, readBridges),
    cached("voice-server", 30_000, () => safe(readVoiceServerStatus)),
    cached("turn", 3000, () => safe(newestTurn)),
    // Never write `gog-accounts.json` from a read-only integrations probe.
    readGoogleAccountsResult(undefined, { persist: false }),
  ]);
  // Only while Google is set: one cheap read per service per working account proves Google granted what gog asked for
  // (his consent screen lets him untick any, #1667); its answers are dropped. Keep them 6 hours, unless the
  // accounts, validity or consent revision change.
  const accountsShortOfGrant = isGoogleSet(network.on)
    ? await readAccountsShortOfGrant(google.accounts, revision)
    : [];
  return {
    ...network,
    accountsShortOfGrant,
    google: google.accounts,
    ...(google.failed && { googleUnread: true as const }),
    life,
    turn,
  };
}
export type IntegrationReads = Omit<
  Awaited<ReturnType<typeof readIntegrationReads>>,
  "bridgeFiles"
> & {
  bridgeFiles?: ReadonlySet<Network["name"]>;
};
/**
 * What an integration's facts read: a messaging network's need only `readNetworkIntegrationReads`; Google's accounts
 * and the voice server's reads, absent there, read as not signed in and not heard.
 */
export type FactReads = Omit<
  Awaited<ReturnType<typeof readNetworkIntegrationReads>>,
  "bridgeFiles" | "storeAbsent"
> & {
  bridgeFiles?: ReadonlySet<Network["name"]>;
  storeAbsent?: Map<string, boolean>;
} & Partial<
    Pick<IntegrationReads, "google" | "googleUnread" | "life" | "turn">
  >;

/** What a source takes as an integration: its own terms', then its bridge's (its keys, its sign-in). */
export function requirementsOf(d: Descriptor): readonly Requirement[] {
  const n = d.bridge;
  return [
    ...(d.integration?.requirements ?? []),
    ...(n?.appKeys && takesOwnKeys(n)
      ? [{ kind: "key" as const, name: n.name, opens: n.appKeys.opens }]
      : []),
    ...(n ? [{ kind: "sign_in" as const, with: "network" as const }] : []),
  ];
}

/** Whether one of the AI's terms' requirements is met, by the engine check. */
function isEngineDoneOf(
  r: Requirement,
  e: Awaited<ReturnType<typeof readEngineCheck>>
) {
  switch (r.kind) {
    case "install": {
      return e.installed;
    }
    case "sign_in": {
      return e.signedIn;
    }
    case "credits": {
      return e.credits === null
        ? !e.online && e.keys.every((k) => k.set)
        : e.credits > 0;
    }
    default: {
      return true;
    }
  }
}

export type PendantChoice = "held" | "none" | "undecided";

/**
 * Whether this computer has a pendant: a held pendant on a paired phone beats a saved `phone.noPendant` choice
 * (another phone may have saved it), so only when no pendant is held does `phone.noPendant` mean `"none"`.
 */
export function pendantChoiceOf({
  hasPendant,
  noPendant,
}: {
  hasPendant: boolean | undefined;
  noPendant: boolean | undefined;
}): PendantChoice {
  if (hasPendant === true) {
    return "held";
  }
  return noPendant === true ? "none" : "undecided";
}

/** Whether one of integration `name`'s requirements is met, from the reads alone. */
export function isDoneOf(
  r: Requirement,
  name: string,
  reads: FactReads
): boolean {
  switch (r.kind) {
    case "permission": {
      return reads.fullDiskAccess === "done";
    }
    case "sign_in": {
      // Google is done once one of his accounts still works, or couldn't be tried; Claude's is the engine check's (`isEngineDoneOf`).
      return r.with === "google"
        ? reads.google?.some((a) => a.valid || a.isUnchecked === true) === true
        : r.with !== "network" || reads.bridges.get(name)?.signedIn !== false;
    }
    case "key": {
      return reads.bridges.get(name)?.needsKeys !== true;
    }
    case "device": {
      return r.what === "phone"
        ? !reads.missing.get(name)
        : pendantChoiceOf({
            hasPendant:
              reads.life?.ok === true
                ? Boolean(reads.life.value.pendant)
                : undefined,
            noPendant: settings().phone?.noPendant,
          }) === "held";
    }
    default: {
      return true;
    }
  }
}

/** Whether setup leaves a source out: one something else turns on (`setupBy`), an export not imported. */
export const isHiddenInSetupOf = (d: Descriptor, r: IntegrationReads) =>
  d.setupBy !== undefined ||
  ((d.imported === true || d.retired === true) && !r.on.has(d.name));

function requirementOf(
  r: Requirement,
  name: string,
  reads: FactReads
): MetRequirement {
  const done = isDoneOf(r, name, reads);
  return r.kind === "sign_in" && r.with === "google" && reads.googleUnread
    ? { ...r, done, isUnread: true }
    : { ...r, done };
}

interface BaseFacts {
  missing: string | undefined;
  on: boolean;
  requirements: MetRequirement[];
}

const pendantFactsOf = (
  base: BaseFacts,
  d: Descriptor,
  r: FactReads
): IntegrationFacts => {
  const livePendant = pendantOf(r);
  const choice = pendantChoiceOf({
    hasPendant: r.life?.ok === true ? Boolean(livePendant) : undefined,
    noPendant: settings().phone?.noPendant,
  });
  const pendant = choice === "held" ? livePendant : undefined;
  const paired = choice === "held";
  // Any phone's report: the one that has the Pendant may be put away while he uses another.
  const phoneAt =
    r.life?.ok === true
      ? r.life.value.phoneHeartbeats?.[0]?.observedAt
      : undefined;
  // Silence counts from the start of his waking hours at the earliest (a night is not silence).
  const woke = wokeAt(r.now, systemZone())?.toISOString();
  const spokeAt = r.turn?.ok ? (r.turn.value ?? null) : null;
  return {
    ...base,
    ...(paired ? {} : { missing: undefined }),
    heardAt: spokeAt && woke && woke > spokeAt ? woke : spokeAt,
    kind: "pendant",
    now: r.t,
    paired,
    phoneSilent:
      paired && !!phoneAt && r.t - Date.parse(phoneAt) > PHONE_SILENT_MS,
    readable: !paired || r.turn?.ok === true,
    recording:
      paired &&
      pendant?.connection === "ready" &&
      pendant.recording === "recording",
    silentAfter: paired && woke ? d.silentAfter : Number.POSITIVE_INFINITY,
  };
};

const sourceFactsOf = (
  base: BaseFacts,
  d: Descriptor,
  r: FactReads
): IntegrationFacts => {
  const read = r.newest.get(d.name) ?? {
    error: "not read",
    ok: false as const,
  };
  const bridge = r.bridges.get(d.name);
  const failing = r.failingStores.get(d.name);
  const hasOwnArchive = d.bridge?.hasOwnArchive === true;
  const archiveError = archiveWhyOf(d.label);
  return {
    ...base,
    bridgeDown:
      bridge && !bridge.ok && !bridge.needsKeys
        ? bridge.text
        : hasOwnArchive && !bridge
          ? `Checking the ${d.label} connection.`
          : undefined,
    canReconnectFromPhone:
      base.on || !hasOwnArchive ? bridge?.canReconnectFromPhone : undefined,
    isWhatsappLinked:
      hasOwnArchive && bridge?.ok === true && bridge.signedIn === true,
    imported: d.imported,
    ...(d.retired === true ? { retired: true } : {}),
    kind: "source",
    now: r.t,
    read: read.ok
      ? { at: quietestAt(read.value), ok: true as const }
      : {
          error: hasOwnArchive ? archiveError : read.error,
          ok: false as const,
        },
    silentAfter: d.silentAfter,
    storeAbsent: r.storeAbsent?.get(d.name) === true,
    storeFailing:
      failing &&
      (hasOwnArchive || d.bridge !== undefined
        ? archiveError
        : String(failing.error ?? "its copy fails")),
  };
};

/** An integration's facts, from its registry entry and the reads: the one builder the snapshot and the list share. */
export function integrationFactsOf(
  d: Descriptor,
  r: FactReads
): IntegrationFacts {
  const base: BaseFacts = {
    missing: r.missing.get(d.name),
    on: r.on.has(d.name),
    requirements: requirementsOf(d).map((x) => requirementOf(x, d.name, r)),
  };
  return d.kind === "voice"
    ? pendantFactsOf(base, d, r)
    : sourceFactsOf(base, d, r);
}

/** The Pendant, as the voice server last heard from the phone. */
const pendantOf = (r: FactReads) =>
  r.life?.ok ? r.life.value.pendant : undefined;

/** A range "How far back" offers the AI's integration: its first day, its label, and what reading from it costs. */
export interface HowFarBackChoice {
  from: string;
  hours: number;
  label: string;
  /** Life's recommended default range for setup. */
  pick?: true;
  tokens: number;
  usd?: number;
}

/**
 * "How far back" in the AI's integration: the ranges to read his history from (none while his sources are still
 * counted), and the day he picked.
 */
export interface HowFarBack {
  choices: HowFarBackChoice[];
  picked?: string;
}

/** An integration as every surface shows it: its terms, its state now, and why when it waits on him or is broken. */
export interface Integration {
  /** A settings link only navigates. A computer step opens through open_mac_setup_step on request. */
  fixAt?: string;
  openStep?: string;
  /** Optional visual metadata (accent colour and symbol) supplied by a built-in or plugin source. */
  appearance?: IntegrationAppearance;
  /** The backfill's line for a source: "reading 2019, about 3 hours left", or its paused import's. */
  backfill?: string;
  /** On a messaging integration: whether its bridge or linked device holds an active session; none where this host can link neither. */
  bridgeLinked?: boolean;
  /** On a messaging integration: true when his phone can add it (`reconnect_messaging_network`), nothing being there yet. */
  canAddFromPhone?: true;
  /** On a messaging integration: true when its added bridge needs signing in and can reconnect from his phone (`reconnect_messaging_network`). */
  canReconnectFromPhone?: true;
  /** On a messaging integration: true when its bridge folder exists on disk and can be removed from the app (`remove_messaging_network`). */
  canRemove?: true;
  group: "ai" | "voice" | "sources" | "messaging";
  /** What a source holds, as one line: "48,000 messages since 2014". */
  holds?: string;
  /** "How far back" the AI's integration offers: the ranges, and the one he picked. */
  howFarBack?: HowFarBack;
  icon: string;
  id: string;
  /** Setup never offers it: Gmail (Google's row turns it on), Apple Health (the phone does), Payments (its plugin switch), an export source not imported. */
  isHiddenInSetup?: true;
  /** On a messaging integration: true while the homeserver isn't installed, so its first sign-in downloads it first. */
  isHomeserverMissing?: true;
  /** One of the checks could not answer. No action was established. */
  isUnread?: true;
  name: string;
  /** On a messaging integration: true only when its bridge needs app keys or sign-in (never missing FDA or a down store). */
  needsSignIn?: true;
  privacy: string;
  requirements: MetRequirement[];
  /** On a messaging integration: what setting it up asks next (`network-setup.ts`); none when this host can't offer it. */
  setup?: NetworkSetup;
  state: IntegrationState;
  /** The source it reads (`SourceName`), a messaging network's its own: what Your data's Hide from memory names (`memory.hiddenSources`); none for the AI or payments. */
  source?: string;
  /** True when the underlying local store path itself is absent (`ENOENT`), distinct from missing Full Disk Access. */
  storeAbsent?: true;
  value: { answer: string; ask: string };
  why?: string;
}

type IntegrationInput = Omit<
  Integration,
  | "canReconnectFromPhone"
  | "fixAt"
  | "openStep"
  | "isHiddenInSetup"
  | "isUnread"
  | "privacy"
  | "requirements"
  | "state"
  | "storeAbsent"
  | "value"
  | "why"
> & {
  facts: IntegrationFacts;
  isHiddenInSetup?: boolean;
  terms: IntegrationTerms;
};

/** Only offer steps this computer can open. Older phones can all open the network list. */
function setupRouteOf(
  o: IntegrationInput,
  h: IntegrationHealth,
  setupPage: (page: string) => boolean
): Pick<Integration, "fixAt" | "openStep"> {
  if (h.isUnread || o.isHiddenInSetup === true) return {};
  if (h.remedy === "google")
    return { fixAt: "life://open?screen=settings/privacy/google-accounts" };
  if (h.remedy !== undefined && h.remedy !== "network") {
    const step = FIXED_MAC_STEPS.find((s) => s.id === h.remedy);
    return step && setupPage(step.page ?? "") ? { openStep: step.id } : {};
  }
  if (
    o.group !== "messaging" ||
    o.facts.kind !== "source" ||
    (h.remedy !== "network" && h.state !== "off")
  )
    return {};
  switch (o.setup) {
    case "unknown":
    case "off":
    case "connected":
      return {};
    case "offered":
    case "finish":
    case "sign_in_again":
      if (o.canAddFromPhone || o.facts.canReconnectFromPhone) {
        return {
          fixAt: "life://open?screen=settings/phone/messaging-networks",
        };
      }
      break;
    case "needs_keys":
    case undefined:
      break;
  }
  return o.needsSignIn &&
    !o.facts.canReconnectFromPhone &&
    setupPage("messaging")
    ? { openStep: o.id }
    : {};
}

/** One integration built from its terms and facts, its state decided once (`integrationHealthOf`). */
export function integrationOf(
  o: IntegrationInput,
  setupPage = hostPlatform.setupPage
): Integration {
  const h = integrationHealthOf(o.facts);
  return {
    ...setupRouteOf(o, h, setupPage),
    ...(o.appearance ? { appearance: o.appearance } : {}),
    ...(o.backfill ? { backfill: o.backfill } : {}),
    ...(o.bridgeLinked === undefined ? {} : { bridgeLinked: o.bridgeLinked }),
    ...(o.canAddFromPhone ? { canAddFromPhone: true } : {}),
    ...(o.canRemove ? { canRemove: true } : {}),
    ...(o.facts.kind === "source" && o.facts.canReconnectFromPhone
      ? { canReconnectFromPhone: true }
      : {}),
    group: o.group,
    ...(o.holds ? { holds: o.holds } : {}),
    ...(o.howFarBack ? { howFarBack: o.howFarBack } : {}),
    icon: o.icon,
    id: o.id,
    ...(o.isHiddenInSetup ? { isHiddenInSetup: true } : {}),
    ...(o.isHomeserverMissing ? { isHomeserverMissing: true } : {}),
    ...(h.isUnread === true && { isUnread: true as const }),
    name: o.name,
    ...(o.needsSignIn ? { needsSignIn: true } : {}),
    privacy: o.terms.privacy,
    requirements: [...o.facts.requirements],
    ...(o.setup === undefined ? {} : { setup: o.setup }),
    ...(o.source === undefined ? {} : { source: o.source }),
    state: h.state,
    ...(o.facts.kind === "source" && o.facts.storeAbsent === true
      ? { storeAbsent: true as const }
      : {}),
    value: o.terms.value,
    ...(h.why ? { why: h.why } : {}),
  };
}

/** Payments' facts and terms while they are on: its backend's last bank read, read once a minute; none while off. */
export async function readPayments(
  now: Date
): Promise<{ facts: IntegrationFacts; terms: IntegrationTerms } | undefined> {
  const backend = payments();
  if (!backend) {
    return;
  }
  const sync = await cached("payments sync", MIN, () =>
    safe(() => backend.readSync({ timeoutMs: 10_000 }))
  );
  if (payments() !== backend) return;
  const facts: IntegrationFacts = {
    kind: "payments",
    now: now.getTime(),
    on: true,
    requirements: [],
    sync: sync.ok ? { ok: true, ...sync.value } : sync,
  };
  return { facts, terms: backend.integration };
}

/** Voice's terms: it has no registry entry of its own. */
const VOICE_TERMS: IntegrationTerms = {
  privacy:
    "Speech is turned into text on this computer. If you turn on cloud transcription, audio goes to Microsoft Azure via OpenRouter with zero retention requested, billed by use, and vocabulary hints may include names.",
  requirements: [],
  value: {
    answer: "You and Sam agreed he'd send the quote by Friday.",
    ask: "What did Sam and I agree on yesterday?",
  },
};

/** Google's terms: his sign-in alone, under Life's OAuth client or one of his own (`connectGoogle`). */
const GOOGLE_TERMS: IntegrationTerms = {
  privacy:
    "Life asks to read and send Gmail, read Contacts and manage Calendar and Tasks. You approve each send. Your sign-in stays on this computer. What Life reads goes to your chosen AI.",
  requirements: [{ kind: "sign_in", with: "google" }],
  value: {
    answer: "Ana sent the quote on Friday and asked for an answer by Tuesday.",
    ask: "What did Ana send me by mail this week?",
  },
};

/** Whether anything of Life's reads Google: the Gmail source, his appointments calendar, a Google past calendar or a Google to-do list. */
export function isGoogleSet(on: ReadonlySet<string>) {
  const s = settings();
  return (
    SOURCES.some((g) => g.googleAccount && on.has(g.name)) ||
    !!s.appointmentsCalendar ||
    !!s.pastCalendar?.account ||
    s.todoList?.backend === "google"
  );
}

export const needsAccess = (d: Parameters<typeof requirementsOf>[0]) =>
  requirementsOf(d).some((r) => r.kind === "permission");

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
    ...(isGoogleSet(new Set(on.map((d) => d.name)))
      ? []
      : ["fix:broken/google"]),
    ...(on.some((d) => d.kind === "voice") ? [] : ["fix:broken/voice"]),
  ];
}

const COUNT = new Intl.NumberFormat("en-US");

/** A noun's final s, dropped for a count of one. */
const FINAL_S = /s$/;

/** A source's holding as one line: "48,000 messages since 2014", a count of one singular. Nothing when it holds nothing. */
export function holdsLineOf(holding: Holding | null) {
  if (!holding?.count) {
    return;
  }
  const noun =
    holding.count === 1 ? holding.noun.replace(FINAL_S, "") : holding.noun;
  const since = holding.earliest
    ? ` since ${holding.earliest.slice(0, 4)}`
    : "";
  return `${COUNT.format(holding.count)} ${noun}${since}`;
}

/** A paused import's line, the same for every source: Life offers its shape report. */
const PAUSED_LINE =
  "Import paused: Life is learning this format. It resumes by itself after an update";

/**
 * The backfill's line for a source: its paused import's first; else, while the backfill runs, the year it reads and the
 * hours left (the estimate's before a week is done); nothing when it is done. Pure: the state, the holding and the day.
 */
const readyBackfillSourcesOf = (o: {
  holding?: Holding | null;
  name: string;
  sources?: readonly HoldingSource[];
  today: string;
}): HoldingSource[] => {
  if (o.sources) {
    return o.sources.filter(
      (s) =>
        typeof s.holding?.earliest === "string" &&
        s.holding.earliest !== "" &&
        s.holding.earliest < o.today
    );
  }
  return o.holding?.earliest && o.holding.earliest < o.today
    ? [{ holding: o.holding, name: o.name }]
    : [];
};

export function backfillLineOf(o: {
  engine: Engine;
  from: string | undefined;
  holding?: Holding | null;
  name: string;
  on: boolean;
  paused: boolean;
  sources?: readonly HoldingSource[];
  state: BackfillState | undefined;
  today: string;
}) {
  if (o.paused) {
    return PAUSED_LINE;
  }
  const ready = readyBackfillSourcesOf(o);
  if (!(o.on && o.from && ready.length > 0)) {
    return;
  }
  const progress = backfillProgressOf(o.state, o.from, o.today);
  if (
    progress.hoursLeft === 0 &&
    progress.doneWeeks + progress.skippedWeeks === progress.totalWeeks
  ) {
    return;
  }
  const left = Math.max(
    1,
    Math.round(
      progress.hoursLeft > 0
        ? progress.hoursLeft
        : backfillEstimateOf(ready, o.from, o.engine, o.today).hours
    )
  );
  return `reading ${progress.reading}, about ${left} ${left === 1 ? "hour" : "hours"} left`;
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
      s.holding?.earliest && (!at || s.holding.earliest < at)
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
    ...(earliest ? [{ from: earliest.slice(0, 10), label: "Everything" }] : []),
  ].map((c) => {
    const { hours, tokens, usd } = backfillEstimateOf(
      o.sources,
      c.from,
      o.engine,
      o.today
    );
    return { ...c, hours, tokens, ...(usd === undefined ? {} : { usd }) };
  });
  return { choices, ...(o.picked ? { picked: o.picked } : {}) };
}

/** "How far back" while its sources are still counted: no range to price yet, but a day he picked stays picked. */
export const pickedAloneOf = (
  picked: string | undefined
): HowFarBack | undefined =>
  picked === undefined || picked === "" ? undefined : { choices: [], picked };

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

/** A source's own lines: its holding and, when its import is paused, its progress line (global backfill shows once on AI). */
const sourceLinesOf = (holding: Holding | null, isPaused: boolean) => {
  const holds = holdsLineOf(holding);
  return {
    ...(isPaused ? { backfill: PAUSED_LINE } : {}),
    ...(holds !== undefined && holds !== "" ? { holds } : {}),
  };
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
  const hasSatellite = readPairedApps().some((a) => a.isSatellite);
  return (
    sources
      .filter(
        (d) =>
          d.integration &&
          !d.bridge &&
          (appHere(d) || (d.photos !== undefined && hasSatellite))
      )
      .map((d) => ({ d, lines: linesFor(d) }))
      // A retired source shows only while on or while it still holds something of his.
      .filter(
        ({ d, lines }) =>
          d.retired !== true ||
          reads.on.has(d.name) ||
          lines.holds !== undefined
      )
      .map(({ d, lines }) =>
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
          terms: d.integration as IntegrationTerms,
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
      .filter((d) => d.bridge === n && appHere(d))
      .map((d) => {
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
          facts,
          group: "messaging",
          icon: n.name,
          id: `network:${n.name}`,
          isHomeserverMissing: reads.isHomeserverMissing,
          name: n.label,
          ...((facts.on || !n.hasOwnArchive) &&
            b?.needsSignIn && { needsSignIn: true }),
          setup,
          source: d.name,
          terms: d.integration as IntegrationTerms,
        });
      })
  );

/** The AI's facts, from its engine check and terms: the keys he makes first, then what its terms ask. */
export function aiFactsOf(
  check: Awaited<ReturnType<typeof readEngineCheck>>,
  terms: IntegrationTerms
): IntegrationFacts {
  return {
    host: check.host,
    ...(check.isUnavailable && {
      missing: "Choose an AI account in Settings.",
    }),
    isKeyRefused: check.isKeyRefused,
    kind: "ai",
    on: true,
    online: check.online,
    requirements: [
      ...check.keys.map(({ set, ...key }) => ({
        ...key,
        done: set && check.isKeyRefused !== true,
        kind: "key" as const,
      })),
      ...terms.requirements.map((r) => ({
        ...r,
        done: isEngineDoneOf(r, check),
        ...((r.kind === "install" || r.kind === "sign_in") &&
          check.isUnread && { isUnread: true as const }),
        ...(r.kind === "credits" &&
          check.credits === null &&
          check.isKeyRefused !== true &&
          check.keys.every((k) => k.set) && { isUnread: true as const }),
      })),
    ],
  };
}

export interface IntegrationsDeps {
  readBridges?: typeof latestBridgeChecks;
  /** Optional read of what memory holds per source (default `readMemoryHoldings`). */
  readMemoryHoldings?: () => Map<string, Holding> | null;
  /** Optional AI engine readiness probe (default keeps cached `readEngineCheck`). */
  readEngineCheck?: typeof readEngineCheck;
  /** Optional voice status probe (default keeps cached `voiceStatus`). */
  voiceStatus?: typeof voiceStatus;
}

/** What the portraits' own provider still needs, and what it is sent, when it isn't memory's: both join the AI's row. */
export function portraitTermsOf(
  engine: Engine,
  portraitEngine: Engine,
  check: Awaited<ReturnType<typeof readEngineCheck>> | undefined
) {
  if (portraitEngine === engine || check === undefined) {
    return undefined;
  }
  const { integration, label } = providerStatusOf(portraitEngine);
  return {
    privacy: check.isUnavailable
      ? "Choose a portrait provider in Settings."
      : `For the portraits on people’s pages, the summaries, quotes and descriptions Life holds of each person go to ${label}.`,
    // Only what is missing: memory works without it, so the AI's own state never waits on it.
    requirements: aiFactsOf(check, integration).requirements.filter(
      (r) => !r.done
    ),
  };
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

const CONNECTIONS = "computer-now.connections";
const KEEP_MS = 5 * MIN;
let lastConsent: string | undefined;
onBridgeChecksForgotten(() => forgetCached(CONNECTIONS));

/** Keep routine results, but never repeat setup advice without a new read. No turn waits on a probe. */
export const agentConnectionsNow = (read: () => Promise<Integration[]>) => {
  try {
    syncBridgeLinkStamp();
    const consent = readGoogleConsentRevision();
    if (consent !== lastConsent) {
      lastConsent = consent;
      forgetCached(CONNECTIONS);
    }
  } catch {
    forgetCached(CONNECTIONS);
    return null;
  }
  const { value } = cachedNonBlockingState({
    fallback: null,
    key: CONNECTIONS,
    ms: KEEP_MS,
    read: async () => ({
      at: clock().toISOString(),
      notWorking: (await read())
        .filter(
          (i) =>
            (i.id === "ai" && i.openStep === "ai") ||
            i.isUnread === true ||
            i.state === "broken" ||
            i.state === "waiting_on_user"
        )
        .map(({ fixAt, name, openStep, state, why }) => ({
          fixAt,
          name,
          openStep,
          state,
          why,
        })),
    }),
    retryNullAfter: 10_000,
  });
  // An expired entry is returned once during refresh. Never show an expired blocker.
  if (!value || clock().getTime() - Date.parse(value.at) >= KEEP_MS)
    return null;
  if (
    value.notWorking.some(
      (i) => i.fixAt !== undefined || i.openStep !== undefined
    )
  ) {
    forgetCached(CONNECTIONS);
  }
  return value;
};

/** Before advising on setup, bypass stale setup-window probes. Google checks already follow consent revisions. */
export const readAgentIntegrations = () =>
  integrationsNow(clock(), {
    readBridges: bridgeChecksNow,
    readEngineCheck,
    voiceStatus,
  });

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
  const [reads, engineCheck, portraitCheck, state, paused, paymentsRead, v] =
    await Promise.all([
      readIntegrationReads(now, deps.readBridges),
      readEngineCheckFor(engine, deps),
      portraitEngine === engine
        ? undefined
        : readEngineCheckFor(portraitEngine, deps),
      readBackfillState(),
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

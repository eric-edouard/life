// The integrations (`docs/glossary.md`), read once and served to every surface that shows them: the status snapshot's
// source cards (`status/snapshot.ts`), `/status/integrations` for the host app, the connector's `read_integrations` for
// the phone, and `bun life bridge`. An integration is anything a user turns on that needs something of them
// (`wire/integration.ts`); its terms live on the registry entry that already exists, and its state is
// `integrationHealthOf`'s. Nothing is stored here: every read is cached in process, and each holds what the snapshot
// reads hold under the same keys.

import { runtimeOf } from "../../agent-service-reads/agent-service-read";
import { cached } from "../../core/cached";
import { clock, daysBefore, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import {
  readAccountsShortOfGrant,
  readGoogleAccounts,
  readGoogleConsentRevision,
} from "../../core/gog";
import { isOwnLife, systemZone } from "../../core/platform";
import { readProgram } from "../../core/proc";
import { settings } from "../../core/settings";
import { localDate } from "../../memory/time/zone-store";
import {
  appHere,
  enabledSources,
  readySources,
  SOURCES,
} from "../../memory/units/sources";
import {
  engineOfRuntime,
  providerOf,
  readEngine,
  readEngineCheck,
} from "../../models/llm";
import { readCodexBlock } from "../../models/runtime-auth";
import { payments } from "../../payments/backend";
import type {
  Descriptor,
  Holding,
  Newest,
} from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { readVoiceServerStatus } from "../../sources/voice-server/voice-server-status";
import { newestTurn } from "../../sources/voice-server/voice-store";
import type { IntegrationTerms, Requirement } from "../../wire/integration";
import { latestBridgeChecks } from "../messaging/bridge-check";
import type { BackfillState, HoldingSource } from "../night/backfill";
import {
  backfillEstimateOf,
  backfillProgressOf,
  readBackfillState,
} from "../night/backfill";
import { archiveFailing } from "../processes/archive";
import { voiceStatus } from "../processes/voice";
import { readFullDiskAccess } from "../setup/mac-access";
import { safe } from "../status/safe-read";
import type {
  IntegrationFacts,
  IntegrationState,
  MetRequirement,
} from "./integration-health";
import {
  integrationHealthOf,
  PHONE_SILENT_MS,
  quietestAt,
  wokeAt,
} from "./integration-health";
import { pausedImportsNow } from "./paused-imports";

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
export async function readNetworkIntegrationReads(now: Date) {
  const [failingStores, bridgeChecks, newest, mac] = await Promise.all([
    cached("failing", 15_000, async () => new Map(await archiveFailing())),
    latestBridgeChecks(),
    newestOf(),
    // What each source still lacks and Full Disk Access: each a disk read, so read once per window.
    cached("integration mac", 5000, () => ({
      fullDiskAccess: readFullDiskAccess(),
      missing: new Map(SOURCES.map((d) => [d.name as string, d.missing?.()])),
      on: new Set(enabledSources().map((d) => d.name as string)),
    })),
  ]);
  return {
    ...mac,
    bridges: bridgeChecks,
    failingStores,
    newest,
    now,
    t: now.getTime(),
  };
}

/** What the integration facts read, each cached (the snapshot's reads hold the same, under the same cache keys). */
export async function readIntegrationReads(now: Date) {
  const revision = readGoogleConsentRevision();
  const [network, life, turn, google] = await Promise.all([
    readNetworkIntegrationReads(now),
    cached("voice-server", 30_000, () => safe(readVoiceServerStatus)),
    cached("turn", 3000, () => safe(newestTurn)),
    // Who is signed in with Google: gog's own list, read once per 5 minutes and no accounts when it fails.
    readGoogleAccounts(),
  ]);
  // Only while Google is set: one cheap read per service per working account proves Google granted what gog asked for
  // (his consent screen lets him untick any, #1667); its answers are dropped. Keep them 6 hours, unless the
  // accounts, validity or consent revision change.
  const accountsShortOfGrant = isGoogleSet(network.on)
    ? await readAccountsShortOfGrant(google, revision)
    : [];
  return { ...network, accountsShortOfGrant, google, life, turn };
}
export type IntegrationReads = Awaited<ReturnType<typeof readIntegrationReads>>;
/**
 * What an integration's facts read: a messaging network's need only `readNetworkIntegrationReads`; Google's accounts
 * and the voice server's reads, absent there, read as not signed in and not heard.
 */
export type FactReads = Awaited<
  ReturnType<typeof readNetworkIntegrationReads>
> &
  Partial<Pick<IntegrationReads, "google" | "life" | "turn">>;

/** What a source takes as an integration: its own terms', then its bridge's (its keys, its sign-in). */
export function requirementsOf(d: Descriptor): readonly Requirement[] {
  const n = d.bridge;
  return [
    ...(d.integration?.requirements ?? []),
    ...(n?.appKeys
      ? [{ kind: "key" as const, name: n.name, opens: n.appKeys.opens }]
      : []),
    ...(n && !n.readByItsApp
      ? [{ kind: "sign_in" as const, with: "network" as const }]
      : []),
  ];
}

/** Whether one of the AI's terms' requirements is met, by the engine check. */
function isEngineDoneOf(
  r: Requirement,
  e: Awaited<ReturnType<typeof readEngineCheck>>
) {
  switch (r.kind) {
    case "install":
      return e.installed;
    case "sign_in":
      return e.signedIn;
    case "credits":
      return e.credits === null
        ? !e.online && e.keys.every((k) => k.set)
        : e.credits > 0;
    default:
      return true;
  }
}

/** Whether one of integration `name`'s requirements is met, from the reads alone. */
export function isDoneOf(
  r: Requirement,
  name: string,
  reads: FactReads
): boolean {
  switch (r.kind) {
    case "permission":
      return reads.fullDiskAccess === "done";
    case "sign_in":
      // Google is done once one of his accounts still works; Claude's is the engine check's (`isEngineDoneOf`).
      return r.with === "google"
        ? reads.google?.some((a) => a.valid) === true
        : r.with !== "network" || reads.bridges.get(name)?.signedIn !== false;
    case "key":
      return reads.bridges.get(name)?.needsKeys !== true;
    case "device":
      return r.what === "phone"
        ? !reads.missing.get(name)
        : !reads.life?.ok || Boolean(reads.life.value.pendant);
    default:
      return true;
  }
}

/** Whether setup leaves a source out: one something else turns on (`setupBy`), an export not imported. */
export const isHiddenInSetupOf = (d: Descriptor, r: IntegrationReads) =>
  d.setupBy !== undefined || (d.imported === true && !r.on.has(d.name));

/** An integration's facts, from its registry entry and the reads: the one builder the snapshot and the list share. */
export function integrationFactsOf(
  d: Descriptor,
  r: FactReads
): IntegrationFacts {
  const base = {
    missing: r.missing.get(d.name),
    on: r.on.has(d.name),
    requirements: requirementsOf(d).map((x) => ({
      ...x,
      done: isDoneOf(x, d.name, r),
    })),
  };
  if (d.kind === "voice") {
    const pendant = pendantOf(r);
    // Silence counts from the start of his waking hours at the earliest (a night is not silence).
    const woke = wokeAt(r.now, systemZone())?.toISOString();
    const spokeAt = r.turn?.ok ? (r.turn.value ?? null) : null;
    return {
      ...base,
      heardAt: spokeAt && woke && woke > spokeAt ? woke : spokeAt,
      kind: "pendant",
      now: r.t,
      phoneSilent:
        !!pendant?.knownAt &&
        r.t - Date.parse(pendant.knownAt) > PHONE_SILENT_MS,
      readable: r.turn?.ok === true,
      recording: pendant?.recording === "recording",
      silentAfter: woke ? d.silentAfter : Number.POSITIVE_INFINITY,
    };
  }
  const read = r.newest.get(d.name) ?? {
    error: "not read",
    ok: false as const,
  };
  const bridge = r.bridges.get(d.name);
  const failing = r.failingStores.get(d.name);
  return {
    ...base,
    bridgeDown:
      bridge && !bridge.ok && !bridge.needsKeys ? bridge.text : undefined,
    imported: d.imported,
    kind: "source",
    now: r.t,
    read: read.ok
      ? { at: quietestAt(read.value), ok: true as const }
      : { error: read.error, ok: false as const },
    silentAfter: d.silentAfter,
    storeFailing: failing && String(failing.error ?? "its copy fails"),
  };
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

/** "How far back" in the AI's integration: the ranges to read his history from, and the day he picked. */
export interface HowFarBack {
  choices: HowFarBackChoice[];
  picked?: string;
}

/** An integration as every surface shows it: its terms, its state now, and why when it waits on him or is broken. */
export interface Integration {
  /** The backfill's line for a source: "reading 2019, about 3 hours left", or its paused import's. */
  backfill?: string;
  /** On a messaging integration: whether its bridge holds an active linked session (for WhatsApp, optional sending). */
  bridgeLinked?: boolean;
  group: "ai" | "voice" | "sources" | "messaging";
  /** What a source holds, as one line: "48,000 messages since 2014". */
  holds?: string;
  /** "How far back" the AI's integration offers: the ranges, and the one he picked. */
  howFarBack?: HowFarBack;
  icon: string;
  id: string;
  /** Setup never offers it: Gmail (Google's row turns it on), Apple Health (the phone does), Payments (its own setting), an export source not imported. */
  isHiddenInSetup?: true;
  name: string;
  /** On a messaging integration: true only when its bridge needs app keys or signing in on the Mac (never missing FDA or a down store). */
  needsSignIn?: true;
  privacy: string;
  requirements: MetRequirement[];
  state: IntegrationState;
  value: { answer: string; ask: string };
  why?: string;
}

/** One integration built from its terms and facts, its state decided once (`integrationHealthOf`). */
export function integrationOf(o: {
  backfill?: string;
  bridgeLinked?: boolean;
  facts: IntegrationFacts;
  group: Integration["group"];
  holds?: string;
  howFarBack?: HowFarBack;
  icon: string;
  id: string;
  isHiddenInSetup?: boolean;
  name: string;
  needsSignIn?: true;
  terms: IntegrationTerms;
}): Integration {
  const h = integrationHealthOf(o.facts);
  return {
    ...(o.backfill ? { backfill: o.backfill } : {}),
    ...(o.bridgeLinked === undefined ? {} : { bridgeLinked: o.bridgeLinked }),
    group: o.group,
    ...(o.holds ? { holds: o.holds } : {}),
    ...(o.howFarBack ? { howFarBack: o.howFarBack } : {}),
    icon: o.icon,
    id: o.id,
    ...(o.isHiddenInSetup ? { isHiddenInSetup: true } : {}),
    name: o.name,
    ...(o.needsSignIn ? { needsSignIn: true } : {}),
    privacy: o.terms.privacy,
    requirements: [...o.facts.requirements],
    state: h.state,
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
    "Speech is turned into text on this computer; a language outside its local set goes to ElevenLabs.",
  requirements: [],
  value: {
    answer: "You and Sam agreed he'd send the quote by Friday.",
    ask: "What did Sam and I agree on yesterday?",
  },
};

/** Google's terms: his sign-in alone, under Life's OAuth client or one of his own (`connectGoogle`). */
const GOOGLE_TERMS: IntegrationTerms = {
  privacy:
    "Gmail, Google Calendar, Google Tasks and Google Contacts are read by this computer with your own sign-in; the tokens stay on this computer; what Life reads goes to the AI you chose.",
  requirements: [{ kind: "sign_in", with: "google" }],
  value: {
    answer: "Ana sent the quote on Friday and asked for an answer by Tuesday.",
    ask: "What did Ana send me by mail this week?",
  },
};

/** Whether anything of Life's reads Google: the Gmail source, his appointments calendar, a Google past calendar or a Google to-do list. */
function isGoogleSet(on: ReadonlySet<string>) {
  const s = settings();
  return (
    SOURCES.some((g) => g.googleAccount && on.has(g.name)) ||
    !!s.appointmentsCalendar ||
    !!s.pastCalendar?.account ||
    s.todoList?.backend === "google"
  );
}

/** A source's holding, read once an hour: its "holds" line and "How far back" both use it. */
const holdingOf = (d: Descriptor) =>
  cached(
    `holding:${d.name}`,
    60 * MIN,
    () => {
      try {
        return d.holding?.() ?? null;
      } catch {
        return null;
      }
    },
    undefined,
    10_000
  );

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

/** A paused import's line, the same for every source: the caretaker offers its shape report. */
const PAUSED_LINE =
  "Import paused: Life is learning this format. It resumes by itself after an update";

/**
 * The backfill's line for a source: its paused import's first; else, while the backfill runs, the year it reads and the
 * hours left (the estimate's before a week is done); nothing when it is done. Pure: the state, the holding and the day.
 */
export function backfillLineOf(o: {
  engine: Engine;
  from: string | undefined;
  holding: Holding | null;
  name: string;
  on: boolean;
  paused: boolean;
  state: BackfillState | undefined;
  today: string;
}) {
  if (o.paused) {
    return PAUSED_LINE;
  }
  if (
    !(o.on && o.from && o.holding?.earliest && o.holding.earliest < o.today)
  ) {
    return;
  }
  const progress = backfillProgressOf(o.state, o.from, o.today);
  if (progress.hoursLeft === 0 && progress.doneWeeks === progress.totalWeeks) {
    return;
  }
  const hours =
    progress.hoursLeft > 0
      ? progress.hoursLeft
      : backfillEstimateOf(
          [{ holding: o.holding, name: o.name }],
          o.from,
          o.engine,
          o.today
        ).hours;
  const left = Math.max(1, Math.round(hours));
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

/** Every ready source's holding, read once an hour: "How far back" prices what each offers. */
const holdingSourcesOf = async (): Promise<HoldingSource[]> =>
  Promise.all(
    readySources().map(async (d) => ({
      holding: await holdingOf(d),
      name: d.name as string,
    }))
  );

/** A source's two lines, its holding's and the backfill's: what its integration adds to its facts. */
const linesOf = (o: {
  engine: Engine;
  from: string | undefined;
  holding: Holding | null;
  name: string;
  on: boolean;
  paused: boolean;
  state: BackfillState | undefined;
  today: string;
}) => {
  const holds = holdsLineOf(o.holding);
  const backfill = backfillLineOf(o);
  return { ...(backfill ? { backfill } : {}), ...(holds ? { holds } : {}) };
};

/** Each source read on the Mac as an integration (bridged ones are networks'): the voice source is the pendant. */
export const sourceIntegrationsOf = (
  reads: IntegrationReads,
  linesFor: (d: Descriptor) => {
    backfill?: string;
    holds?: string;
  } = () => ({})
) =>
  SOURCES.filter(
    (d) =>
      d.integration &&
      !d.bridge &&
      appHere(d) &&
      !(d.retired && !reads.on.has(d.name))
  ).map((d) =>
    integrationOf({
      ...linesFor(d),
      facts: integrationFactsOf(d, reads),
      group: d.kind === "voice" ? "voice" : "sources",
      icon: d.name,
      id: d.kind === "voice" ? "pendant" : `source:${d.name}`,
      isHiddenInSetup: isHiddenInSetupOf(d, reads),
      name: d.label,
      terms: d.integration as IntegrationTerms,
    })
  );

/** Each messaging network as an integration: each bridged source, in NETWORKS order, its terms its network's. */
export const networkIntegrationsOf = (
  reads: IntegrationReads,
  linesFor: (d: Descriptor) => {
    backfill?: string;
    holds?: string;
  } = () => ({})
) =>
  NETWORKS.flatMap((n: Network) =>
    SOURCES.filter((d) => d.bridge === n && appHere(d)).map((d) => ({ d, n }))
  ).map(({ d, n }) => {
    const bridge = reads.bridges.get(n.name);
    return integrationOf({
      ...linesFor(d),
      bridgeLinked: bridge?.signedIn === true,
      facts: integrationFactsOf(d, reads),
      group: "messaging",
      icon: n.name,
      id: `network:${n.name}`,
      name: n.label,
      ...(bridge?.needsSignIn ? { needsSignIn: true as const } : {}),
      terms: d.integration as IntegrationTerms,
    });
  });

/** The AI's facts, from its engine check and terms: the keys he makes first, then what its terms ask. */
export function aiFactsOf(
  check: Awaited<ReturnType<typeof readEngineCheck>>,
  terms: IntegrationTerms
): IntegrationFacts {
  return {
    host: check.host,
    kind: "ai",
    on: true,
    online: check.online,
    requirements: [
      ...check.keys.map(({ set, ...key }) => ({
        ...key,
        done: set,
        kind: "key" as const,
      })),
      ...terms.requirements.map((r) => ({
        ...r,
        done: isEngineDoneOf(r, check),
      })),
    ],
  };
}

/**
 * Every integration now, in the order a user meets them: the AI, voice, Google, each source on this system, payments
 * while they are on, then each messaging network. Served to the host app's setup window and the phone.
 */
export async function integrationsNow(now = clock()): Promise<Integration[]> {
  const engine = readEngine();
  const { integration: aiTerms, label } = providerOf(engine);
  const today = localDate(now.toISOString());
  const from = settings().backfillFrom;
  const runtime = runtimeOf({});
  const shouldCheckCodex = runtime === "codex" && !settings().desk?.off;
  const agentServiceEngine =
    shouldCheckCodex || settings().desk?.off
      ? undefined
      : engineOfRuntime(runtime);
  const needsAgentServiceEngine =
    agentServiceEngine && agentServiceEngine !== engine;
  const [
    reads,
    engineCheck,
    agentServiceCheck,
    codexBlock,
    state,
    holdingSources,
    paused,
    paymentsRead,
  ] = await Promise.all([
    readIntegrationReads(now),
    cached(`engine check:${engine}`, MIN, () => readEngineCheck(engine)),
    needsAgentServiceEngine
      ? cached(`engine check:${agentServiceEngine}`, MIN, () =>
          readEngineCheck(agentServiceEngine)
        )
      : Promise.resolve(undefined),
    shouldCheckCodex
      ? cached("agent service codex login", MIN, () =>
          readCodexBlock(readProgram("codex"), isOwnLife())
        )
      : Promise.resolve(undefined),
    readBackfillState(),
    holdingSourcesOf(),
    pausedImportsNow(),
    readPayments(now),
  ]);
  const facts = aiFactsOf(engineCheck, aiTerms);
  const requirements = [...facts.requirements];
  if (agentServiceCheck && agentServiceEngine) {
    requirements.push(
      ...aiFactsOf(
        agentServiceCheck,
        providerOf(agentServiceEngine).integration
      ).requirements
    );
  }
  if (shouldCheckCodex) {
    requirements.push({
      kind: "sign_in",
      with: "codexDesk",
      done: !codexBlock,
    });
  }
  const holding = new Map(holdingSources.map((s) => [s.name, s.holding]));
  const pausedNames = new Set(paused.map((p) => p.source));
  const linesFor = (d: Descriptor) =>
    linesOf({
      engine,
      from,
      holding: holding.get(d.name as string) ?? null,
      name: d.name as string,
      on: reads.on.has(d.name),
      paused: pausedNames.has(d.name),
      state,
      today,
    });
  const ai: Integration = integrationOf({
    facts: { ...facts, requirements },
    group: "ai",
    howFarBack: howFarBackOf({
      engine,
      picked: from,
      sources: holdingSources,
      today,
    }),
    icon: engine,
    id: "ai",
    name: label,
    terms: aiTerms,
  });
  const v = await cached("voice", 15_000, () => voiceStatus());
  const voiceSource = SOURCES.find((d) => d.kind === "voice");
  const voice = integrationOf({
    facts: {
      answering: "answering" in v && v.answering === true,
      kind: "voice",
      line: v.line,
      on: !!voiceSource && reads.on.has(voiceSource.name),
      requirements: [],
    },
    group: "voice",
    icon: "voice",
    id: "voice",
    name: "Voice",
    terms: VOICE_TERMS,
  });
  const short = reads.accountsShortOfGrant;
  let missing: string | undefined;
  if (short === null) {
    missing = "Could not check Google permissions. Life will try again.";
  } else if (short.length > 0) {
    missing = `Sign in with Google again for ${short.join(", ")} and tick every box.`;
  }
  const google = integrationOf({
    facts: {
      kind: "google",
      missing,
      on: isGoogleSet(reads.on),
      requirements: GOOGLE_TERMS.requirements.map((x) => ({
        ...x,
        done: isDoneOf(x, "google", reads),
      })),
    },
    group: "sources",
    icon: "google",
    id: "google",
    name: "Google",
    terms: GOOGLE_TERMS,
  });
  const paymentsRow = paymentsRead
    ? [
        integrationOf({
          ...paymentsRead,
          group: "sources",
          icon: "payments",
          id: "payments",
          isHiddenInSetup: true,
          name: "Payments",
        }),
      ]
    : [];
  return [
    ai,
    voice,
    google,
    ...sourceIntegrationsOf(reads, linesFor),
    ...paymentsRow,
    ...networkIntegrationsOf(reads, linesFor),
  ];
}

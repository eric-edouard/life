import { MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { providerStatusOf } from "../../models/llm";
import type { readEngineCheck } from "../../models/llm";
import type { Descriptor, Holding } from "../../sources/shared/contract";
import type { IntegrationTerms, Requirement } from "../../wire/integration";
import { FIXED_MAC_STEPS } from "../../wire/settings/mac-step-catalog";
import { takesOwnKeys } from "../bridges/app-keys";
import { hostPlatform } from "../platform/host-platform";
import type { BackfillState, HoldingSource } from "./backfill-estimate";
import { backfillEstimateOf, backfillProgressOf } from "./backfill-estimate";
import type { IntegrationFacts, IntegrationHealth } from "./integration-health";
import { integrationHealthOf } from "./integration-health";
import type { HowFarBack, Integration } from "./integration-types";

/** What keeps a source from being read. */
export const missingOf = (d: Descriptor) => d.missing?.();

/** Whether a source's first copy is done, by its own record or, without one, by its archive. */
export const hasFirstCopyOf = (d: Descriptor) =>
  d.store?.hasFirstCopy?.() ?? missingOf(d) === undefined;

/**
 * Where a source's count is kept, and how long: an hour, but one taken before its first copy is done is kept apart and
 * for 10 s, so it never stands for the whole. Every reader of `Descriptor.holding` caches it here.
 */
export const holdingCacheOf = (d: Descriptor) =>
  d.store === undefined || hasFirstCopyOf(d)
    ? { key: `holding:${d.name}`, ms: 60 * MIN }
    : { key: `holding:${d.name}:first`, ms: 10_000 };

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

export const needsAccess = (d: Parameters<typeof requirementsOf>[0]) =>
  requirementsOf(d).some((r) => r.kind === "permission");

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
    case "device":
    case "key":
    case "permission": {
      return true;
    }
  }
  return true;
}

/** Voice's terms: it has no registry entry of its own. */
export const VOICE_TERMS: IntegrationTerms = {
  privacy:
    "Speech is turned into text on this computer. If you turn on cloud transcription, audio goes to Microsoft Azure via OpenRouter with zero retention requested, billed by use, and vocabulary hints may include names.",
  requirements: [],
  value: {
    answer: "You and Sam agreed he'd send the quote by Friday.",
    ask: "What did Sam and I agree on yesterday?",
  },
};

/** Google's terms: his sign-in alone, under Life's OAuth client or one of his own (`connectGoogle`). */
export const GOOGLE_TERMS: IntegrationTerms = {
  privacy:
    "Life asks to read and send Gmail, read Contacts and manage Calendar and Tasks. You approve each send. Your sign-in stays on this computer. What Life reads goes to your chosen AI.",
  requirements: [{ kind: "sign_in", with: "google" }],
  value: {
    answer: "Ana sent the quote on Friday and asked for an answer by Tuesday.",
    ask: "What did Ana send me by mail this week?",
  },
};

const COUNT = new Intl.NumberFormat("en-US");

/** A noun's final s, dropped for a count of one. */
const FINAL_S = /s$/;

/** A source's holding as one line: "48,000 messages since 2014", a count of one singular. Nothing when it holds nothing. */
export function holdsLineOf(holding: Holding | null) {
  if (holding === null || holding.count === 0) {
    return undefined;
  }
  const noun =
    holding.count === 1 ? holding.noun.replace(FINAL_S, "") : holding.noun;
  const since =
    holding.earliest !== null && holding.earliest !== ""
      ? ` since ${holding.earliest.slice(0, 4)}`
      : "";
  return `${COUNT.format(holding.count)} ${noun}${since}`;
}

/** A paused import's line, the same for every source: Life offers its shape report. */
export const PAUSED_LINE =
  "Import paused: Life is learning this format. It resumes by itself after an update";

/** A source's own lines: its holding and, when its import is paused, its progress line (global backfill shows once on AI). */
export const sourceLinesOf = (holding: Holding | null, isPaused: boolean) => {
  const holds = holdsLineOf(holding);
  return {
    ...(isPaused ? { backfill: PAUSED_LINE } : {}),
    ...(holds !== undefined && holds !== "" ? { holds } : {}),
  };
};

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
  return o.holding?.earliest !== undefined &&
    o.holding.earliest !== null &&
    o.holding.earliest !== "" &&
    o.holding.earliest < o.today
    ? [{ holding: o.holding, name: o.name }]
    : [];
};

/**
 * The backfill's line for a source: its paused import's first; else, while the backfill runs, the year it reads and the
 * hours left (the estimate's before a week is done); nothing when it is done. Pure: the state, the holding and the day.
 */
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
  if (!(o.on && o.from !== undefined && o.from !== "" && ready.length > 0)) {
    return undefined;
  }
  const progress = backfillProgressOf(o.state, o.from, o.today);
  if (
    progress.hoursLeft === 0 &&
    progress.doneWeeks + progress.skippedWeeks === progress.totalWeeks
  ) {
    return undefined;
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

/** "How far back" while its sources are still counted: no range to price yet, but a day he picked stays picked. */
export const pickedAloneOf = (
  picked: string | undefined
): HowFarBack | undefined =>
  picked === undefined || picked === "" ? undefined : { choices: [], picked };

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

type IntegrationInput = Omit<
  Integration,
  | "brokenRetry"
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
    ...(o.backfill !== undefined && o.backfill !== ""
      ? { backfill: o.backfill }
      : {}),
    ...(o.bridgeLinked === undefined ? {} : { bridgeLinked: o.bridgeLinked }),
    ...(h.brokenRetry !== undefined ? { brokenRetry: h.brokenRetry } : {}),
    ...(o.canAddFromPhone ? { canAddFromPhone: true } : {}),
    ...(o.canRemove ? { canRemove: true } : {}),
    ...(o.facts.kind === "source" && o.facts.canReconnectFromPhone
      ? { canReconnectFromPhone: true }
      : {}),
    group: o.group,
    ...(o.holds !== undefined && o.holds !== "" ? { holds: o.holds } : {}),
    ...(o.howFarBack ? { howFarBack: o.howFarBack } : {}),
    icon: o.icon,
    id: o.id,
    ...(o.isHiddenInSetup === true ? { isHiddenInSetup: true } : {}),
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
    ...(h.why !== undefined && h.why !== "" ? { why: h.why } : {}),
  };
}

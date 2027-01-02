import { cached } from "../../core/cached";
import type { GogRunner } from "../../core/gog";
import {
  readAccountsShortOfGrant,
  readAccountsShortOfGrantAfresh,
  readGoogleAccountsAfresh,
  readGoogleAccountsResult,
  readGoogleConsentRevision,
} from "../../core/gog";
import { systemZone } from "../../core/platform";
import { exec } from "../../core/proc";
import { settings } from "../../core/settings";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import type { Descriptor, Newest } from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import { newestTurn } from "../../voice-server/voice-store";
import type { Requirement } from "../../wire/integration";
import { latestBridgeChecks } from "../bridges/bridge-check";
import { hasBridgeFiles, isHomeserverInstalled } from "../bridges/bridges";
import { safe } from "../health/safe-read";
import { readFullDiskAccess } from "../platform/mac-access";
import { archiveFailing } from "../processes/archive";
import { missingOf, requirementsOf } from "./integration-builders";
import type { IntegrationFacts, MetRequirement } from "./integration-health";
import {
  archiveWhyOf,
  PHONE_SILENT_MS,
  quietestAt,
  wokeAt,
} from "./integration-health";
import type { BrokenRetry } from "./integration-types";
import { pendantChoiceOf } from "./integration-types";

/** Whether anything of Life's reads Google: the Gmail source, his appointments calendar, a Google past calendar or a Google to-do list. */
export function isGoogleSet(on: ReadonlySet<string>) {
  const s = settings();
  return (
    SOURCES.some((g) => g.googleAccount === true && on.has(g.name)) ||
    Boolean(s.appointmentsCalendar) ||
    (s.pastCalendar?.account !== undefined && s.pastCalendar.account !== "") ||
    s.todoList?.backend === "google"
  );
}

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
        missingRetry: new Map(
          SOURCES.flatMap((d) => {
            const retry = d.missingRetry?.();
            return retry === undefined ? [] : ([[d.name, retry]] as const);
          })
        ),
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

/** An explicit check gets a short budget per command, like a destination check. */
const checkGoogle: GogRunner = (cmd, options) =>
  exec(cmd, { ...options, timeout: 2000 });

const readAccountsForSetup = async (recheck: boolean) => {
  if (recheck) {
    // Don't contact Google for an agent when none of Life's sources or destinations uses it.
    if (!isGoogleSet(new Set(settings().sources))) return undefined;
    return readGoogleAccountsAfresh(checkGoogle);
  }
  const held = await readGoogleAccountsResult(undefined, { persist: false });
  return held.failed ? undefined : held.accounts;
};

export async function readIntegrationReads(
  now: Date,
  readBridges = latestBridgeChecks,
  recheckGoogle = false
) {
  const revision = readGoogleConsentRevision();
  const [network, life, turn, google] = await Promise.all([
    readNetworkIntegrationReads(now, readBridges),
    cached("voice-server", 30_000, () => safe(readVoiceServerStatus)),
    cached("turn", 3000, () => safe(newestTurn)),
    // Never write `gog-accounts.json` from a read-only integrations probe.
    readAccountsForSetup(recheckGoogle),
  ]);
  // An account can keep working while a service loses access. Check only while Google is in use.
  const accountsShortOfGrant =
    google && isGoogleSet(network.on)
      ? await (recheckGoogle
          ? readAccountsShortOfGrantAfresh(google, checkGoogle)
          : readAccountsShortOfGrant(google, revision))
      : [];
  // A concurrent sign-in or removal makes this answer inconclusive.
  const unread =
    google === undefined || revision !== readGoogleConsentRevision();
  return {
    ...network,
    accountsShortOfGrant: unread ? [] : accountsShortOfGrant,
    google: unread ? [] : google,
    ...(unread && { googleUnread: true as const }),
    life,
    turn,
  };
}

export type IntegrationReads = Omit<
  Awaited<ReturnType<typeof readIntegrationReads>>,
  "bridgeFiles" | "missingRetry"
> & {
  bridgeFiles?: ReadonlySet<Network["name"]>;
  missingRetry?: Map<string, BrokenRetry>;
};

/**
 * What an integration's facts read: a messaging network's need only `readNetworkIntegrationReads`; Google's accounts
 * and the voice server's reads, absent there, read as not signed in and not heard.
 */
export type FactReads = Omit<
  Awaited<ReturnType<typeof readNetworkIntegrationReads>>,
  "bridgeFiles" | "missingRetry" | "storeAbsent"
> & {
  bridgeFiles?: ReadonlySet<Network["name"]>;
  missingRetry?: Map<string, BrokenRetry>;
  storeAbsent?: Map<string, boolean>;
} & Partial<
    Pick<IntegrationReads, "google" | "googleUnread" | "life" | "turn">
  >;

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
        ? (reads.missing.get(name) ?? "") === ""
        : pendantChoiceOf({
            hasPendant:
              reads.life?.ok === true
                ? Boolean(reads.life.value.pendant)
                : undefined,
            noPendant: settings().phone?.noPendant,
          }) === "held";
    }
    case "credits":
    case "install": {
      return true;
    }
  }
  return true;
}

/** Whether setup leaves a source out: one something else turns on (`setupBy`), an export not imported. */
export const isHiddenInSetupOf = (d: Descriptor, r: IntegrationReads) =>
  d.setupBy !== undefined ||
  ((d.imported === true || d.retired === true) && !r.on.has(d.name));

export function requirementOf(
  r: Requirement,
  name: string,
  reads: FactReads
): MetRequirement {
  const done = isDoneOf(r, name, reads);
  const isUnread =
    (r.kind === "sign_in" &&
      r.with === "google" &&
      reads.googleUnread === true) ||
    (r.kind === "permission" && reads.fullDiskAccess === undefined);
  return isUnread ? { ...r, done, isUnread: true } : { ...r, done };
}

interface BaseFacts {
  missing: string | undefined;
  on: boolean;
  requirements: MetRequirement[];
}

/** The Pendant, as the voice server last heard from the phone. */
export const pendantOf = (r: FactReads) =>
  r.life?.ok === true ? r.life.value.pendant : undefined;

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
  const spokeAt = r.turn?.ok === true ? (r.turn.value ?? null) : null;
  const wokeTime = woke !== undefined && woke !== "" ? woke : undefined;
  return {
    ...base,
    ...(paired ? {} : { missing: undefined }),
    heardAt:
      spokeAt !== null &&
      spokeAt !== "" &&
      wokeTime !== undefined &&
      wokeTime > spokeAt
        ? wokeTime
        : spokeAt,
    kind: "pendant",
    now: r.t,
    paired,
    phoneSilent:
      paired &&
      phoneAt !== undefined &&
      phoneAt !== null &&
      phoneAt !== "" &&
      r.t - Date.parse(phoneAt) > PHONE_SILENT_MS,
    readable: !paired || r.turn?.ok === true,
    recording:
      paired &&
      pendant?.connection === "ready" &&
      pendant.recording === "recording",
    silentAfter:
      paired && wokeTime !== undefined
        ? d.silentAfter
        : Number.POSITIVE_INFINITY,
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
  const missingRetry = r.missingRetry?.get(d.name);
  return {
    ...base,
    ...(missingRetry !== undefined ? { missingRetry } : {}),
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
        : typeof failing.error === "string"
          ? failing.error
          : "its copy fails"),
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

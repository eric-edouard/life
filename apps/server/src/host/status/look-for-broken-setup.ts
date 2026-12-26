import { existsSync } from "node:fs";

import { clock } from "../../core/clock";
import type { GoogleAccount } from "../../core/gog";
import { readGoogleAccounts, wasLastAccountsReadFailed } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { pushIdOf } from "../../core/push-id";
import { isOnlyWhatHeAsks } from "../../core/settings";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import { OBSERVATIONS } from "../../memory/store/memory-paths";
import { enabledSources } from "../../memory/units/sources";
import { providerOf, readEngine } from "../../models/llm";
import { notifyPhone } from "../../phone-push/voice-server-push";
import { NETWORKS } from "../../sources/shared/networks";
import { newestTurn } from "../../voice-server/voice-store";
import type { BridgeCheck } from "../bridges/bridge-check";
import { latestBridgeChecks } from "../bridges/bridge-check";
import { hasPairedPhone } from "../connector/oauth-store";
import { backupProblemOf, readBackup } from "../health/backup-status";
import type { Check, Part, SetupRead } from "../health/broken-setup";
import {
  keptAfter,
  LOOK_EVERY_MS,
  readKeptBroken,
  toTellOf,
  writeKeptBroken,
} from "../health/broken-setup";
import { readSignIns, wantsSignIn } from "../health/networks-to-sign-in";
import { readWatcherHealth, WATCHER_SILENT_MS } from "../health/watcher-health";
import {
  aiFactsOf,
  isGoogleSet,
  needsAccess,
  readEngineCheckFor,
} from "../integrations/integrations";
import { readFullDiskAccess } from "../platform/mac-access";
import { SPEECH_NEEDS_SETUP_WHY, voiceStatus } from "../processes/voice";

// The gateway's look at broken setup (`broken-setup.ts`): the gateway, not the watcher, so a stopped watcher is noticed
// too. One notification per problem (the signed-out networks share one), its words read by the phone from Life; with voice stopped no push can leave
// (the voice server carries it), so the phone's line alone says it, and the push goes once voice is back if it is still broken.

/** Why voice can't run before he sets speech up: a step of setup, never something broken. */
const NOT_SET_UP = new Set<string>(Object.values(SPEECH_NEEDS_SETUP_WHY));

/** His AI: one that didn't answer, or can't while offline, says nothing. Pure. */
export function aiCheckOf(
  check: Awaited<ReturnType<typeof readEngineCheckFor>>,
  terms: Parameters<typeof aiFactsOf>[1]
): Omit<SetupRead["ai"], "name"> {
  const { requirements } = aiFactsOf(check, terms);
  const lacks = requirements.filter((r) => !r.done && r.isUnread !== true);
  const isUnread =
    check.isUnread === true || (lacks.length === 0 && !check.online);
  return {
    check: isUnread ? "unread" : lacks.length > 0 ? "broken" : "works",
    isSignedOut: lacks.some((r) => r.kind === "sign_in"),
  };
}

/** His Google accounts: a refused sign-in is broken; one that couldn't be tried, or a failed read, says nothing. Pure. */
export function googleCheckOf(
  accounts: readonly GoogleAccount[],
  isReadFailed: boolean,
  isSet: boolean
): Check {
  // Nothing of Life's reads Google: an account left in `gog` is not his to repair.
  if (!isSet) {
    return "off";
  }
  if (isReadFailed) {
    return "unread";
  }
  if (accounts.length === 0) {
    return "off";
  }
  if (accounts.some((a) => !a.valid && a.isUnchecked !== true)) {
    return "broken";
  }
  return accounts.some((a) => a.isUnchecked === true) ? "unread" : "works";
}

/** The backup: one never made yet proves nothing. Pure. */
export function backupCheckOf(
  isBackupOn: boolean,
  copy: ReturnType<typeof readBackup>,
  now: Date
): SetupRead["backup"] {
  if (!isBackupOn) {
    return { check: "off" };
  }
  const problem = copy && backupProblemOf(copy, now);
  return problem
    ? { check: "broken", isNeverMade: copy.okAt === undefined, problem }
    : { check: copy?.okAt === undefined ? "unread" : "works" };
}

const voiceCheckOf = (
  isVoiceOn: boolean,
  voice: Awaited<ReturnType<typeof voiceStatus>>
): Check => {
  if (!isVoiceOn || NOT_SET_UP.has(voice.line)) {
    return "off";
  }
  // Its settings couldn't be read: the line alone says why.
  if (!("answering" in voice)) {
    return "unread";
  }
  return voice.answering === true ? "works" : "broken";
};

/** The watcher writes its record at least every few minutes, failed polls too: a voice server that doesn't answer is voice's own problem. */
const watcherCheckOf = (
  health: ReturnType<typeof readWatcherHealth>,
  now: Date
): Check => {
  if (health === null) {
    return "unread";
  }
  return now.getTime() - Date.parse(health.lastPollAt) > WATCHER_SILENT_MS
    ? "broken"
    : "works";
};

/** Enabled, linked messaging bridges whose latest check reports them down/unreachable (excluding ones already `signedOut`). Pure. */
export function bridgesDownOf(
  checks: ReadonlyMap<string, BridgeCheck>,
  signedOut: readonly { name: string }[],
  networks: readonly { label: string; name: string }[] = NETWORKS,
  isWanted: (n: { name: string }) => boolean = wantsSignIn
): { label: string; name: string }[] {
  const out = new Set(signedOut.map((s) => s.name));
  return networks.flatMap((n) => {
    if (!isWanted(n) || out.has(n.name)) {
      return [];
    }
    const c = checks.get(n.name);
    return c !== undefined &&
      c.isAdded === true &&
      !c.ok &&
      c.needsSignIn !== true &&
      c.needsKeys !== true
      ? [{ label: n.label, name: n.name }]
      : [];
  });
}

// Only small reads, each cached or a file's: the phone's live words pass through this process.

const readSetup = async (now: Date): Promise<SetupRead> => {
  const engine = readEngine();
  const { integration, label } = providerOf(engine);
  const on = enabledSources();
  const signedOut = readSignIns().filter((s) => s.state === "signed-out");
  const [check, google, voice, bridgeChecks] = await Promise.all([
    readEngineCheckFor(engine),
    readGoogleAccounts().then((accounts) =>
      googleCheckOf(
        accounts,
        wasLastAccountsReadFailed(),
        isGoogleSet(new Set(on.map((d) => d.name)))
      )
    ),
    voiceStatus(),
    latestBridgeChecks().catch(() => new Map<string, BridgeCheck>()),
  ]);
  return {
    access: on.some(needsAccess)
      ? readFullDiskAccess() === "done"
        ? "works"
        : "broken"
      : "off",
    ai: { ...aiCheckOf(check, integration), name: label },
    backup: backupCheckOf(isOn("backup"), readBackup(), now),
    bridgesDown: bridgesDownOf(bridgeChecks, signedOut),
    google,
    now: now.getTime(),
    signedOut,
    voice: voiceCheckOf(
      on.some((d) => d.kind === "voice"),
      voice
    ),
    watcher: watcherCheckOf(readWatcherHealth(), now),
  };
};

/** What worked before the first look, by what it left: one already broken then still reaches him, and a new install stays quiet. */
const readWorked = async (): Promise<Part[]> => {
  const held = readMemoryHoldings();
  return [
    ...(enabledSources().some(
      (d) => needsAccess(d) && (held?.get(d.name)?.count ?? 0) > 0
    )
      ? (["access"] as const)
      : []),
    ...(existsSync(OBSERVATIONS) ? (["ai"] as const) : []),
    ...((await newestTurn()) === null ? [] : (["voice"] as const)),
  ];
};

const local = {
  at: undefined as string | undefined,
  isPaired: () => hasPairedPhone(),
  now: clock,
  push: (ref: string) =>
    notifyPhone({
      kind: "requestForOwner.new",
      level: isOnlyWhatHeAsks() ? "passive" : "active",
      pushId: pushIdOf(ref),
    }),
  read: readSetup,
  readWorked,
};

/** One look: what is broken is kept, and each problem past Life's own repair is told once; a refused push is tried again at the next look. */
export async function lookForBrokenSetup(host = local) {
  const now = host.now();
  // A failed read throws before anything is written: it is never a change.
  const before = readKeptBroken(host.at) ?? {
    lookedAt: now.getTime(),
    problems: [],
    worked: await host.readWorked(),
  };
  const kept = keptAfter(before, await host.read(now));
  // Written first: the phone reads the words by the push's id.
  writeKeptBroken(kept, host.at);
  if (!host.isPaired()) {
    return;
  }
  for (const refs of toTellOf(kept)) {
    const [first] = refs;
    // One at a time, the most serious first: the phone shows them as they come.
    if (first !== undefined && (await host.push(first))) {
      for (const problem of kept.problems) {
        problem.isTold ||= refs.includes(problem.ref);
      }
      writeKeptBroken(kept, host.at);
    }
  }
}

/** Looks every `LOOK_EVERY_MS` while this process runs, never two at once. */
export function watchBrokenSetup() {
  let isLooking = false;
  setInterval(() => {
    if (isLooking) {
      return;
    }
    isLooking = true;
    lookForBrokenSetup()
      .finally(() => {
        isLooking = false;
      })
      .catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "broken-setup.look" })
      );
  }, LOOK_EVERY_MS).unref();
}

import { existsSync } from "node:fs";

import { cached } from "../../core/cached";
import { clock, HOUR } from "../../core/clock";
import type { GoogleAccount } from "../../core/gog";
import { readGoogleAccounts, wasLastAccountsReadFailed } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { pushIdOf } from "../../core/push-id";
import type { Settings } from "../../core/settings";
import { isOnlyWhatHeAsks, settings } from "../../core/settings";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import type { JobState } from "../../memory/runs/schedule";
import {
  isOutOfTries,
  readState,
  scheduleAt,
} from "../../memory/runs/schedule";
import { processingSince } from "../../memory/store/memory-lock";
import { OBSERVATIONS } from "../../memory/store/memory-paths";
import { enabledSources } from "../../memory/units/sources";
import {
  isModelProviderReachable,
  providerStatusOf,
  readEngine,
} from "../../models/llm";
import { payments } from "../../payments/backend";
import { notifyPhone } from "../../phone-push/voice-server-push";
import { NETWORKS } from "../../sources/shared/networks";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import { newestTurn } from "../../voice-server/voice-store";
import type { BridgeCheck } from "../bridges/bridge-check";
import { latestBridgeChecks } from "../bridges/bridge-check";
import { hasPairedPhone } from "../connector/oauth-store";
import { backupProblemOf, readBackup } from "../health/backup-status";
import type {
  Check,
  KeptBroken,
  Part,
  RedCard,
  SetupRead,
} from "../health/broken-setup";
import {
  keptAfter,
  LOOK_EVERY_MS,
  readConfirmedRed,
  readKeptBroken,
  redWordsOf,
  toTellOf,
  writeKeptBroken,
} from "../health/broken-setup";
import { isCrashLoopCard } from "../health/crash-card";
import { readJobStatuses } from "../health/job-status";
import { readSignIns, wantsSignIn } from "../health/networks-to-sign-in";
import { safe } from "../health/safe-read";
import { readWatcherHealth, WATCHER_SILENT_MS } from "../health/watcher-health";
import {
  aiFactsOf,
  isGoogleSet,
  needsAccess,
  pendantChoiceOf,
  readEngineCheckFor,
} from "../integrations/integrations";
import { alertKeyOf, markTold, unsent } from "../outputs/report";
import type { ReportDelivery } from "../outputs/report-delivery";
import { readReportDelivery } from "../outputs/report-delivery";
import { readFullDiskAccess } from "../platform/mac-access";
import { notifyHere } from "../platform/notify";
import { SPEECH_NEEDS_SETUP_WHY, voiceStatus } from "../processes/voice";

// The gateway's look at broken setup (`broken-setup.ts`): the gateway, not the watcher, so a stopped watcher is noticed
// too. One notification per problem (the signed-out networks share one), its words read by the phone from Life; with voice stopped no push can leave
// (the voice server carries it). Whenever the phone can't be told, or there is none, a notification on the computer says it once, and the push is still tried.

/** Why voice can't run before he sets speech up: a step of setup, never something broken. */
const NOT_SET_UP = new Set<string>(Object.values(SPEECH_NEEDS_SETUP_WHY));

export const accessCheckOf = (
  access: ReturnType<typeof readFullDiskAccess>
): Check =>
  access === undefined ? "unread" : access === "done" ? "works" : "broken";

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

/** The report's email: off with email off, or once he signed in again (`reportDeliveryOf`); one Gmail never answered says nothing. Pure. */
export const reportCheckOf = (
  last: ReportDelivery | undefined
): SetupRead["report"] => {
  if (last?.state === "failed") {
    return { check: "broken", needsSignIn: last.needsSignIn };
  }
  return {
    check:
      last === undefined ? "off" : last.state === "sent" ? "works" : "unread",
  };
};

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

/**
 * Remember the screen, by what its own job read. Broken only for a step of setup it names: any other failure is the
 * job's own (`jobCards`), and says nothing of the permission. Pure.
 */
export function screenCheckOf(
  screen: Settings["screen"],
  job: ReturnType<typeof readJobStatuses>[number] | undefined
): SetupRead["screen"] {
  if (screen?.remembersWords !== true || screen.source === "satellite") {
    return { check: "off" };
  }
  if (job?.state === "failed" && job.missingSetup !== undefined) {
    return { check: "broken", missing: job.missingSetup };
  }
  return { check: job?.state === "ok" ? "works" : "unread" };
}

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

/** A run holding memory this long is stuck: no night or backfill can start. */
const STUCK_MS = 3 * HOUR;

/** Last night's work. Offline, a long run is only waiting; a failed try with others left says nothing yet. */
export async function nightCheckOf(
  state: Pick<JobState, "attempts" | "status"> | undefined,
  held: Date | null | undefined,
  now: Date,
  isReachable: () => Promise<boolean> = isModelProviderReachable
): Promise<SetupRead["night"]> {
  if (held && now.getTime() - held.getTime() > STUCK_MS) {
    return (await isReachable())
      ? { check: "broken", problem: "stuck" }
      : { check: "unread" };
  }
  if (state?.status === "failed") {
    return isOutOfTries(state.attempts)
      ? { check: "broken", problem: "failed" }
      : { check: "unread" };
  }
  return { check: state ? "works" : "off" };
}

/** Life hears him through both: either one explains a red card about his recordings. */
const HEARS = ["fix:broken/voice", "fix:broken/watcher"];
const HEARING_CARDS = new Set([
  "pendant",
  "spoken-recording",
  "voice-server",
  "watcher",
]);

/** The red cards, each with what explains it while that lasts (its Google account, its access, its network, voice), and whether he turned it off since. */
const readRedCards = (
  on: ReturnType<typeof enabledSources>,
  hasPendant: boolean | undefined
): readonly RedCard[] =>
  readConfirmedRed().map((card) => {
    if (HEARING_CARDS.has(card.id)) {
      const isOff =
        !on.some((d) => d.kind === "voice") ||
        (card.id === "pendant" &&
          pendantChoiceOf({
            hasPendant,
            noPendant: settings().phone?.noPendant,
          }) === "none");
      return { ...card, coveredBy: HEARS, isOff };
    }
    if (card.id === "contacts") {
      return { ...card, coveredBy: ["fix:broken/access"] };
    }
    if (card.group !== "sources") {
      return {
        ...card,
        isOff:
          (card.id === "todo-list" && !isOn("todoList")) ||
          (card.id === "agents" && !isOn("agentService")),
      };
    }
    if (card.id === "payments") {
      return { ...card, isOff: !payments() };
    }
    const source = on.find((d) => d.name === card.id);
    return {
      ...card,
      coveredBy: [
        ...(source?.googleAccount === undefined ? [] : ["fix:broken/google"]),
        ...(source?.bridge === undefined
          ? []
          : [`fix:signed-out/${source.name}`]),
        ...(source && needsAccess(source) ? ["fix:broken/access"] : []),
      ],
      isOff: source === undefined,
    };
  });

// Only small reads, each cached or a file's: the phone's live words pass through this process.

const readSetup = async (now: Date): Promise<SetupRead> => {
  const engine = readEngine();
  const { integration, label } = providerStatusOf(engine);
  const on = enabledSources();
  const signedOut = readSignIns().filter((s) => s.state === "signed-out");
  const [check, google, voice, liveVoice, bridgeChecks, night] =
    await Promise.all([
      readEngineCheckFor(engine),
      readGoogleAccounts().then((accounts) =>
        googleCheckOf(
          accounts,
          wasLastAccountsReadFailed(),
          isGoogleSet(new Set(on.map((d) => d.name)))
        )
      ),
      voiceStatus(),
      cached("voice-server", 30_000, () => safe(readVoiceServerStatus)),
      latestBridgeChecks().catch(() => new Map<string, BridgeCheck>()),
      nightCheckOf(readState(scheduleAt(now)), processingSince(), now),
    ]);
  const hasPendant = liveVoice.ok
    ? Boolean(liveVoice.value.pendant)
    : undefined;
  return {
    access: on.some(needsAccess) ? accessCheckOf(readFullDiskAccess()) : "off",
    ai: { ...aiCheckOf(check, integration), name: label },
    backup: backupCheckOf(isOn("backup"), readBackup(), now),
    bridgesDown: bridgesDownOf(bridgeChecks, signedOut),
    google,
    night,
    now: now.getTime(),
    red: readRedCards(on, hasPendant),
    report: reportCheckOf(readReportDelivery(now)),
    screen: screenCheckOf(
      settings().screen,
      readJobStatuses(now.getTime()).find((job) => job.name === "screen-words")
    ),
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
  markTold: async (keys: string[]) => markTold(await unsent(keys)),
  now: clock,
  push: (ref: string) =>
    notifyPhone({
      kind: "requestForOwner.new",
      level: isOnlyWhatHeAsks() ? "passive" : "active",
      pushId: pushIdOf(ref),
    }),
  read: readSetup,
  readWorked,
  tellHere: notifyHere,
};

/** On the computer: one problem in its own words, several signed-out networks by their names. */
const wordsHereOf = (
  problems: readonly KeptBroken["problems"][number][]
): [title: string, body: string] => {
  const [first] = problems;
  return problems.length > 1
    ? [
        `${problems.length} apps are signed out`,
        problems.map((p) => p.title).join(", "),
      ]
    : [first?.title ?? "", first?.line ?? ""];
};

/** One look: what is broken is kept, and each problem past Life's own repair is told once, on the phone; with none, or a refused push, once on the computer, and the push is tried again at the next look. */
export async function lookForBrokenSetup(host = local) {
  const now = host.now();
  // A failed read throws before anything is written: it is never a change.
  const before = readKeptBroken(host.at) ?? {
    lookedAt: now.getTime(),
    problems: [],
    worked: await host.readWorked(),
  };
  const read = await host.read(now);
  const kept = keptAfter(before, read);
  // Written first: the phone reads the words by the push's id.
  writeKeptBroken(kept, host.at);
  const isPaired = host.isPaired();
  const toldNow = new Set<string>();
  for (const refs of toTellOf(kept)) {
    const problems = kept.problems.filter((p) => refs.includes(p.ref));
    const [first] = refs;
    // One at a time, the most serious first: the phone shows them as they come.
    if (isPaired && first !== undefined && (await host.push(first))) {
      for (const problem of problems) {
        problem.isTold = true;
        toldNow.add(problem.ref);
      }
      writeKeptBroken(kept, host.at);
      continue;
    }
    const news = problems.filter((p) => p.isToldHere !== true);
    if (news.length > 0) {
      try {
        await host.tellHere(...wordsHereOf(news));
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "broken-setup.tell" });
        continue;
      }
      for (const problem of news) {
        problem.isToldHere = true;
        toldNow.add(problem.ref);
      }
      writeKeptBroken(kept, host.at);
    }
  }
  // A crash loop he hears of while it lasts is not told again once over (`pastCards`). One that began under words he had
  // already read is.
  const loops = read.red.filter(
    (c) => isCrashLoopCard(c) && toldNow.has(redWordsOf(c).ref)
  );
  if (loops.length > 0) {
    await host.markTold(loops.map((c) => alertKeyOf(c, now)));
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

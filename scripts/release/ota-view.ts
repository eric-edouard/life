// What the install page says, decided here and only here: where each of his iPhones stands against the newest build, how an
// install goes, the next build on its way and what is new. Pure and tested; `ota-page.ts` draws it.
import type {
  InstallView,
  NextBuildView,
  PageBuild,
  PageStatus,
  PhoneReport,
  PhoneRow,
  ScreenMetrics,
} from "./ota-types";
import {
  BUILD_NUMBER,
  SECOND_MS,
  NO_START_MS,
  OPEN_NUDGE_MS,
  FOLLOW_MS,
  PERCENT,
  MEGABYTE,
  SECONDS_PER_MINUTE,
  SECONDS_PER_HOUR,
  SECONDS_PER_DAY,
  SILENT_MS,
  ASKING_DETAIL,
  buildInstantOf,
  buildLabelOf,
  changesSinceOf,
  instantOf,
  isPhoneStale,
  phoneHasBuild,
  hostBlockedViewOf,
  installActionOf,
  quietViewOf,
  busyViewOf,
  megabytesOf,
  downloadingViewOf,
  eventViewOf,
  downloadedViewOf,
  agoOf,
  oldestPhoneOf,
  phoneByModelOf,
  phoneNameOf,
  testFlightViewOf,
  focusedPhoneViewOf,
  oldestPhoneViewOf,
  phoneViewOf,
} from "./ota-view-state";

const isFoldableDuoDisplay = (
  screen: ScreenMetrics,
  short: number,
  long: number,
  dpr: number,
  hasCandidates: boolean
): boolean => {
  if (!(screen.isTouch === true || dpr >= 2)) {
    return false;
  }
  return (
    (short >= 500 && long <= 1100 && long / short < 1.65) ||
    (!hasCandidates && short <= 460 && long <= 1000)
  );
};

/** Matches the viewing browser's logical screen size against the iPhones reported by the Mac. */
const detectPhoneModelOf = (
  screen: ScreenMetrics | undefined,
  phones: PhoneReport[]
): string | undefined => {
  if (!screen || phones.length === 0) {
    return undefined;
  }
  const short = Math.round(Math.min(screen.width, screen.height));
  const long = Math.round(Math.max(screen.width, screen.height));
  const dpr = screen.dpr ?? 0;
  // Desktop / Mac screens are non-touch or low-DPR wide displays; never misclassify a laptop as a phone.
  if (
    short <= 0 ||
    long <= 0 ||
    screen.isTouch === false ||
    (long > 1100 && dpr <= 2)
  ) {
    return undefined;
  }
  const known: Record<string, string[]> = {
    "375x812": ["iPhone14,4", "iPhone13,1"],
    "390x844": ["iPhone15,2", "iPhone14,7", "iPhone14,5"],
    "393x852": ["iPhone17,3", "iPhone16,1", "iPhone15,4", "iPhone15,2"],
    "402x874": ["iPhone18,3", "iPhone18,1", "iPhone17,1"],
    "420x912": ["iPhone18,4"],
    "430x932": ["iPhone17,4", "iPhone16,2", "iPhone15,5", "iPhone15,3"],
    "440x956": ["iPhone18,2", "iPhone17,2"],
  };
  const candidates = known[`${short}x${long}`] ?? [];
  const matched = phones.filter((p) => candidates.includes(p.model));
  if (matched.length === 1) {
    return matched[0]?.model;
  }
  const hasDuo = phones.some((p) => p.model === "iPhone19,4");
  if (
    hasDuo &&
    isFoldableDuoDisplay(screen, short, long, dpr, candidates.length > 0)
  ) {
    return "iPhone19,4";
  }
  return undefined;
};

/** The page's list: each iPhone, the build it runs and whether that is the newest. Behind is flagged; silent or
 * older-than-download phones are never claimed to still run their old build. */
const phoneRowsOf = (
  latest: PageBuild | null | undefined,
  phones: PhoneReport[],
  now: number,
  currentModel?: string,
  selectedModel?: string,
  lastDownload?: PageStatus["lastDownload"]
): PhoneRow[] =>
  phones.map((p): PhoneRow => {
    const isThisPhone = currentModel !== undefined && p.model === currentModel;
    const isSelected = selectedModel !== undefined && p.model === selectedModel;
    const meta = {
      ...(isSelected ? { isSelected: true } : {}),
      ...(isThisPhone ? { isThisPhone: true } : {}),
      model: p.model,
    };
    if (isPhoneStale(p, lastDownload, now)) {
      return {
        ...meta,
        build: "Build unknown",
        name: phoneNameOf(p.model),
        note: `Last reported ${agoOf(p.seenAt, now)}`,
        tone: "quiet",
      };
    }
    const seen = `seen ${agoOf(p.seenAt, now)}`;
    if (p.isTestFlight === true) {
      return {
        ...meta,
        build: buildLabelOf(p.build),
        name: phoneNameOf(p.model),
        note: `From TestFlight · ${seen}`,
        tone: "quiet",
      };
    }
    if (!latest || p.build === latest.build) {
      return {
        ...meta,
        build: buildLabelOf(p.build),
        name: phoneNameOf(p.model),
        note: latest ? `Newest · ${seen}` : seen,
        tone: latest ? "ok" : "quiet",
      };
    }
    const isBehind = p.build < latest.build;
    const diff = isBehind ? changesSinceOf(latest, p.build) : "";
    const statusLabel = isBehind
      ? diff === ""
        ? "Behind"
        : `${diff} behind`
      : "Newer";
    return {
      ...meta,
      build: buildLabelOf(p.build),
      name: phoneNameOf(p.model),
      note: `${statusLabel} · ${seen}`,
      tone: isBehind ? "flag" : "quiet",
    };
  });

/**
 * Where his phone stands, from the server's status (none when unreachable), when he last tapped Install (0 for never)
 * and the time now. An install is followed from his tap or the server's own events: asked, downloading, downloaded;
 * then installed once his phone reports the new build after the download, or a nudge to open Life when it has not yet.
 */
const installViewOf = (
  status: PageStatus | undefined,
  tappedAt: number,
  now: number,
  currentModel?: string,
  selectedModel?: string
): InstallView => {
  if (status === undefined) {
    return {
      ...quietViewOf(
        "Can't reach your Mac",
        "This page comes from your Mac over Tailscale. Check that both are online.",
        "flag"
      ),
      action: { href: "/", label: "Try again", primary: true },
    };
  }
  const { latest } = status;
  if (!latest) {
    return quietViewOf(
      "No build yet",
      "A build appears here as soon as main changes the app."
    );
  }
  const isAsking = tappedAt !== 0 && now - tappedAt < NO_START_MS;
  const focusModel = selectedModel ?? currentModel;
  const active =
    eventViewOf(status, latest, tappedAt, now, currentModel, focusModel) ??
    downloadedViewOf(status, latest, now, currentModel, focusModel) ??
    (isAsking
      ? busyViewOf(
          currentModel !== undefined
            ? `Asking ${phoneNameOf(currentModel)}`
            : "Asking your iPhone",
          ASKING_DETAIL,
          0,
          0
        )
      : undefined);
  if (active !== undefined) {
    return active;
  }
  const isInspectingOther =
    currentModel !== undefined &&
    selectedModel !== undefined &&
    selectedModel !== currentModel;
  const phones = status.phones ?? [];
  const focused = phoneByModelOf(phones, focusModel);
  // A download it made since its last report: that copy was removed, and what it runs now is unknown.
  const hasDownloadedSince =
    focused !== undefined &&
    status.lastDownload?.model === focused.model &&
    instantOf(status.lastDownload.at) > instantOf(focused.seenAt);
  if (focused?.isTestFlight === true && !hasDownloadedSince) {
    return testFlightViewOf(latest, focused, isInspectingOther);
  }
  const hasBuild =
    focused !== undefined
      ? phoneHasBuild(latest, focused, status.lastDownload)
      : phones.length > 0 &&
        phones.every((p) => phoneHasBuild(latest, p, status.lastDownload));
  const blocked =
    status.host === undefined
      ? undefined
      : hostBlockedViewOf(latest, status.host, isInspectingOther, hasBuild);
  if (blocked !== undefined) {
    return blocked;
  }
  return phoneViewOf(
    latest,
    status.phones,
    status.lastDownload,
    now,
    currentModel,
    selectedModel
  );
};

const FAILED_SHOWN_MS = 3_600_000;
const BULLET = /^- /u;
/** What the notes say when nothing in a build shows (`tools/release-main.sh`). */
const POLISH = "Fixes and polish";

/** A length of time in whole minutes: "under a minute", "1 min", "7 min". */
const minutesOf = (ms: number): string => {
  const minutes = Math.floor(ms / SECOND_MS / SECONDS_PER_MINUTE);
  return minutes < 1 ? "under a minute" : `${minutes} min`;
};

/** The build being made now, or a try that stopped within the last hour and left the page's build in place. */
const makingViewOf = (
  status: PageStatus,
  now: number
): NextBuildView | undefined => {
  const { latest, making } = status;
  if (!making) {
    return undefined;
  }
  const steps = ["github", "download", "sign", "publish"];
  // A compile that isn't GitHub's (this Mac's, or the owner's command) is the first step too.
  const done = Math.max(0, steps.indexOf(making.step));
  const names = {
    download: "Downloading from GitHub",
    github: "Compiling on GitHub",
    mac: "Compiling on your Mac",
    publish: "Putting it on this page",
    remote: "Compiling",
    sign: "Signing on your Mac",
  };
  const name = names[making.step];
  if (!making.isRunning) {
    return now - instantOf(making.stepAt) > FAILED_SHOWN_MS
      ? undefined
      : {
          detail: `It stopped at "${name}", ${agoOf(making.stepAt, now)}.`,
          done,
          of: steps.length,
          title: "The next build stopped",
          tone: "flag",
        };
  }
  const last =
    latest?.tookMs === undefined
      ? ""
      : ` · last one took ${minutesOf(latest.tookMs)}`;
  return {
    detail: `Next build · ${minutesOf(now - instantOf(making.startedAt))} so far${last}`,
    done,
    of: steps.length,
    title: name,
    tone: "busy",
  };
};

/** What is new for him in plain words: the notes of every build after his iPhone's, newest first, each line once. */
const improvementsOf = (latest: PageBuild, phoneBuild: string): string[] => {
  const isBehind = phoneBuild !== "" && phoneBuild < latest.build;
  const earlier = isBehind
    ? (latest.earlier ?? []).filter((past) => past.build > phoneBuild)
    : [];
  const lines = [latest.notes ?? "", ...earlier.map((past) => past.notes)]
    .join("\n")
    .split("\n")
    .map((line) => line.replace(BULLET, "").trim())
    .filter((line) => line !== "");
  const unique = [...new Set(lines)];
  const named = unique.filter((line) => line !== POLISH);
  return named.length > 0 ? named : unique;
};

/** What the page's script holds of the above, in order: the constants, then the functions, as written. */
const EMBEDDED_CONSTANTS: [string, number | string][] = [
  ["ASKING_DETAIL", ASKING_DETAIL],
  ["FAILED_SHOWN_MS", FAILED_SHOWN_MS],
  ["FOLLOW_MS", FOLLOW_MS],
  ["MEGABYTE", MEGABYTE],
  ["NO_START_MS", NO_START_MS],
  ["OPEN_NUDGE_MS", OPEN_NUDGE_MS],
  ["PERCENT", PERCENT],
  ["POLISH", POLISH],
  ["SECOND_MS", SECOND_MS],
  ["SECONDS_PER_DAY", SECONDS_PER_DAY],
  ["SECONDS_PER_HOUR", SECONDS_PER_HOUR],
  ["SECONDS_PER_MINUTE", SECONDS_PER_MINUTE],
  ["SILENT_MS", SILENT_MS],
];
const EMBEDDED_FUNCTIONS: [string, (...args: never[]) => unknown][] = [
  ["agoOf", agoOf],
  ["buildInstantOf", buildInstantOf],
  ["buildLabelOf", buildLabelOf],
  ["busyViewOf", busyViewOf],
  ["changesSinceOf", changesSinceOf],
  ["detectPhoneModelOf", detectPhoneModelOf],
  ["downloadedViewOf", downloadedViewOf],
  ["downloadingViewOf", downloadingViewOf],
  ["eventViewOf", eventViewOf],
  ["focusedPhoneViewOf", focusedPhoneViewOf],
  ["hostBlockedViewOf", hostBlockedViewOf],
  ["improvementsOf", improvementsOf],
  ["installActionOf", installActionOf],
  ["installViewOf", installViewOf],
  ["instantOf", instantOf],
  ["isFoldableDuoDisplay", isFoldableDuoDisplay],
  ["isPhoneStale", isPhoneStale],
  ["megabytesOf", megabytesOf],
  ["minutesOf", minutesOf],
  ["makingViewOf", makingViewOf],
  ["oldestPhoneOf", oldestPhoneOf],
  ["oldestPhoneViewOf", oldestPhoneViewOf],
  ["phoneByModelOf", phoneByModelOf],
  ["phoneHasBuild", phoneHasBuild],
  ["phoneNameOf", phoneNameOf],
  ["phoneRowsOf", phoneRowsOf],
  ["phoneViewOf", phoneViewOf],
  ["quietViewOf", quietViewOf],
  ["testFlightViewOf", testFlightViewOf],
];
const EMBEDDED_SCRIPT = [
  `const BUILD_NUMBER = ${BUILD_NUMBER.toString()};`,
  `const BULLET = ${BULLET.toString()};`,
  ...EMBEDDED_CONSTANTS.map(
    ([name, value]: [string, number | string]): string =>
      `const ${name} = ${JSON.stringify(value)};`
  ),
  ...EMBEDDED_FUNCTIONS.map(
    ([name, fn]: [string, (...args: never[]) => unknown]): string =>
      `const ${name} = ${fn.toString()};`
  ),
].join("\n");

export type {
  HostCompatibility,
  HostCompatibilityState,
  InstallView,
  MakingStep,
  OtaHostConfig,
  PageBuild,
  PageMaking,
  PageStatus,
  PastNotes,
  PhoneReport,
  PhoneRow,
  ScreenMetrics,
} from "./ota-types";
export {
  agoOf,
  buildLabelOf,
  changesSinceOf,
  isPhoneStale,
  oldestPhoneOf,
  phoneByModelOf,
  phoneNameOf,
} from "./ota-view-state";
export {
  detectPhoneModelOf,
  EMBEDDED_SCRIPT,
  improvementsOf,
  installViewOf,
  makingViewOf,
  phoneRowsOf,
};

// What the install page says, decided here and only here: where each of his iPhones stands against the newest build, how an
// install goes, the next build on its way and what is new. Pure and tested; `ota-page.ts` draws it.

type InstallTone = "busy" | "flag" | "ok" | "quiet";

interface InstallAction {
  href: string;
  label: string;
  primary: boolean;
}

/** One iPhone as its own newest heartbeat names it (the voice server's `phones`): its model identifier, the build it
 * runs, when it last reported, and since when it runs that build. */
interface PhoneReport {
  build: string;
  model: string;
  runningSince: string;
  seenAt: string;
}

/** One line of the page's list of iPhones. */
interface PhoneRow {
  build: string;
  name: string;
  note: string;
  tone: "flag" | "ok" | "quiet";
}

interface PageChange {
  at: string;
  sha: string;
  subject: string;
}

/** What one earlier build brought, in plain words. */
interface PastNotes {
  build: string;
  notes: string;
}

interface PageBuild {
  build: string;
  builtAt: string;
  bytes: number;
  changes: PageChange[];
  commit: string;
  /** The notes of the builds before this one, newest first: his iPhone may be several behind. */
  earlier?: PastNotes[];
  installUrl: string;
  notes?: string;
  /** How long this build took to make. */
  tookMs?: number;
}

type MakingStep = "download" | "github" | "mac" | "publish" | "sign";

/** The build being made, as its own job last wrote it. */
interface PageMaking {
  /** Whether that job is still running; a job that died left its last step behind. */
  isRunning: boolean;
  startedAt: string;
  step: MakingStep;
  stepAt: string;
}

interface PageStatus {
  lastDownload?: { at: string; build: string; commit?: string } | null;
  latest?: PageBuild | null;
  making?: PageMaking;
  /** The page the server would send now: an open copy of another one loads itself again. */
  page?: string;
  /** Each iPhone heard from lately, newest report first, empty before any; absent when the voice server could not be
   * read. */
  phones?: PhoneReport[];
  progress?: {
    at: string;
    kind: "asked" | "cut" | "downloaded" | "downloading";
    sent?: number;
    total?: number;
  } | null;
}

/** What the page shows about the install, all of it decided here. */
interface InstallView {
  /** The button: an install link, or none while one runs. */
  action?: InstallAction;
  detail: string;
  /** The button's fill, 0 to 1, while the .ipa goes; none when nothing goes. */
  fill?: number;
  /** Whether the page should look again soon (an install under way). */
  isLive: boolean;
  /** The install's step under way, left to right: 0 download, 1 iOS installs, 2 Life reports it; 3 all done. None
   * outside an install. */
  step?: number;
  title: string;
  tone: InstallTone;
}

/** The next build on its way, or the try that stopped. */
interface NextBuildView {
  detail: string;
  /** Steps finished, and how many there are. */
  done: number;
  of: number;
  title: string;
  tone: InstallTone;
}

// Everything below runs in the page too: its script (`ota-page.ts`) embeds these constants and functions as written, so each stays plain, self-contained JavaScript once its types are stripped.
const BUILD_NUMBER =
  /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})\.(?<hour>\d{2})(?<minute>\d{2})$/u;
const SECOND_MS = 1000;
const NO_START_MS = 45_000;
const OPEN_NUDGE_MS = 180_000;
const FOLLOW_MS = 1_800_000;
const PERCENT = 100;
const MEGABYTE = 1_048_576;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;
const ASKING_DETAIL = "Tap Install on the alert if your iPhone shows one.";

/** When a build was made (`YYYYMMDD.HHMM`, UTC), in ms; 0 for any other build. */
const buildInstantOf = (build: string): number => {
  const groups = BUILD_NUMBER.exec(build)?.groups;
  if (!groups) {
    return 0;
  }
  const { year, month, day, hour, minute } = groups;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
};

/** A build number (`YYYYMMDD.HHMM`, UTC: `core/clock.ts`'s `buildNumber`) as when it was made, in the reader's
 * own time and words ("16 Dec, 19:32"); any other build as written. */
const buildLabelOf = (build: string): string => {
  const at = buildInstantOf(build);
  if (at === 0 || Number.isNaN(at)) {
    return build;
  }
  return new Date(at).toLocaleString("en-GB", {
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
  });
};

/** "3 changes", "1 change" or "" for the listed changes made after `build` (none when its time is unknown). */
const changesSinceOf = (latest: PageBuild, build: string): string => {
  const since = buildInstantOf(build);
  const count =
    since === 0
      ? 0
      : latest.changes.filter((c) => Date.parse(c.at) > since).length;
  if (count === 0) {
    return "";
  }
  return `${count} change${count === 1 ? "" : "s"}`;
};

/** An event's instant in ms, 0 for none. */
const instantOf = (iso: string | undefined): number =>
  iso === undefined || iso === "" ? 0 : Date.parse(iso);

const installActionOf = (
  latest: PageBuild,
  label: string,
  isPrimary: boolean
): InstallAction => ({ href: latest.installUrl, label, primary: isPrimary });

const quietViewOf = (
  title: string,
  detail: string,
  tone: InstallTone = "quiet"
): InstallView => ({ detail, isLive: false, title, tone });

const busyViewOf = (
  title: string,
  detail: string,
  step: number,
  fill?: number
): InstallView => ({ detail, fill, isLive: true, step, title, tone: "busy" });

const megabytesOf = (bytes: number): string => (bytes / MEGABYTE).toFixed(1);

/** The .ipa on its way, with its share once its size is known. */
const downloadingViewOf = (sent: number, total: number): InstallView => {
  const share = total > 0 ? sent / total : 0;
  return busyViewOf(
    `Downloading ${Math.floor(share * PERCENT)}%`,
    total > 0
      ? `${megabytesOf(sent)} of ${megabytesOf(total)} MB`
      : "Your iPhone is fetching the app",
    0,
    share
  );
};

/** The server's last step of an install followed now, if one is. */
const eventViewOf = (
  status: PageStatus,
  latest: PageBuild,
  tappedAt: number,
  now: number
): InstallView | undefined => {
  const event = status.progress;
  if (!event || instantOf(event.at) < now - FOLLOW_MS) {
    return undefined;
  }
  if (event.kind === "downloading") {
    return downloadingViewOf(event.sent ?? 0, event.total ?? 0);
  }
  if (event.kind === "asked") {
    return busyViewOf("Starting the download", ASKING_DETAIL, 0, 0);
  }
  if (event.kind !== "cut" || instantOf(event.at) < tappedAt) {
    return undefined;
  }
  return {
    ...quietViewOf(
      "Download stopped",
      "The download stopped before the end. Nothing changed on your iPhone.",
      "flag"
    ),
    action: installActionOf(latest, "Try again", true),
  };
};

/** After a recent download of the newest build: installed once a phone starts running it after the download, else
 * waiting on iOS or him. The download itself doesn't say which iPhone fetched it (iOS's installer names no model), so
 * only a phone's own switch to the build counts: one that already ran it never confirms another's install. */
const downloadedViewOf = (
  status: PageStatus,
  latest: PageBuild,
  now: number
): InstallView | undefined => {
  const downloaded = status.lastDownload;
  if (
    downloaded?.build !== latest.build ||
    now - instantOf(downloaded.at) >= FOLLOW_MS
  ) {
    return undefined;
  }
  const phones = status.phones ?? [];
  const installed = phones.find(
    (p) =>
      p.build === latest.build &&
      instantOf(p.runningSince) >= instantOf(downloaded.at)
  );
  if (installed) {
    return {
      ...quietViewOf(
        "Installed",
        phones.length === 1
          ? "Your iPhone reported the new build."
          : `${phoneNameOf(installed.model)} reported the new build.`,
        "ok"
      ),
      action: installActionOf(latest, "Reinstall", false),
      step: 3,
    };
  }
  // Every phone ran this build before the download: a reinstall, which no report can confirm.
  if (phones.length > 0 && phones.every((p) => p.build === latest.build)) {
    return undefined;
  }
  // iOS reports nothing while it installs: say what is known (the download, how long ago) and where to look.
  const since = now - instantOf(downloaded.at);
  const got = `Downloaded ${megabytesOf(latest.bytes)} MB ${agoOf(downloaded.at, now)}.`;
  return since > OPEN_NUDGE_MS
    ? busyViewOf(
        "Open Life to finish",
        `${got} When Life's icon is ready, open it once on that iPhone so this page sees the new build.`,
        2
      )
    : busyViewOf(
        "Installing",
        `${got} iOS shows its progress on Life's Home Screen icon.`,
        1
      );
};

/** Where his iPhones stand when no install is under way: up to date only when every one runs the newest build. */
const phoneViewOf = (
  latest: PageBuild,
  phones: PageStatus["phones"]
): InstallView => {
  if (phones === undefined) {
    return {
      ...quietViewOf(
        "Ready to install",
        "Your iPhone's current build is unknown right now."
      ),
      action: installActionOf(latest, "Install", true),
    };
  }
  if (phones.length === 0) {
    return {
      ...quietViewOf("Not installed", "Life hasn't heard from this iPhone."),
      action: installActionOf(latest, "Install Life", true),
    };
  }
  const oldest = oldestPhoneOf(phones);
  const isOne = phones.length === 1;
  if (oldest.build === latest.build) {
    return {
      ...quietViewOf(
        "Up to date",
        isOne
          ? "Your iPhone runs the newest build."
          : `All ${phones.length} iPhones run the newest build.`,
        "ok"
      ),
      action: installActionOf(latest, "Reinstall", false),
    };
  }
  if (oldest.build > latest.build) {
    return {
      ...quietViewOf(
        "Ahead of this page",
        isOne
          ? "Your iPhone runs a newer build than this page offers."
          : "Your iPhones run newer builds than this page offers."
      ),
      action: installActionOf(latest, "Install this build", false),
    };
  }
  const changes = changesSinceOf(latest, oldest.build);
  const whose = isOne ? "your iPhone's" : `${phoneNameOf(oldest.model)}'s`;
  return {
    ...quietViewOf(
      "Update ready",
      changes === ""
        ? `Newer than ${whose} build.`
        : `${changes} since ${whose} build.`
    ),
    action: installActionOf(latest, "Update", true),
  };
};

/** The phone furthest behind: the oldest build, ties to the one heard from first in the list. */
const oldestPhoneOf = (phones: PhoneReport[]): PhoneReport => {
  const [first, ...rest] = phones;
  if (first === undefined) {
    throw new Error("phones is empty");
  }
  let oldest = first;
  for (const phone of phones) {
    if (phone.build < oldest.build) {
      oldest = phone;
    }
  }
  return oldest;
};

/** A model identifier as people say it ("iPhone 17"); one not listed stays as iOS names it ("iPhone19,9"). */
const phoneNameOf = (model: string): string => {
  const names: Record<string, string> = {
    "iPhone18,1": "iPhone 17 Pro",
    "iPhone18,2": "iPhone 17 Pro Max",
    "iPhone18,3": "iPhone 17",
    "iPhone18,4": "iPhone Air",
    // The owner reads his foldable as "iPhone Duo"; it reports iPhone19,4 (19 Dec 2026).
    "iPhone19,4": "iPhone Duo",
  };
  if (model === "unknown" || model === "") {
    return "Unknown iPhone";
  }
  return names[model] ?? model;
};

/** The page's list: each iPhone, the build it runs and whether that is the newest. Behind is flagged. */
const phoneRowsOf = (
  latest: PageBuild | null | undefined,
  phones: PhoneReport[],
  now: number
): PhoneRow[] =>
  phones.map((p): PhoneRow => {
    const seen = `seen ${agoOf(p.seenAt, now)}`;
    if (!latest || p.build === latest.build) {
      return {
        build: buildLabelOf(p.build),
        name: phoneNameOf(p.model),
        note: latest ? `Newest · ${seen}` : seen,
        tone: latest ? "ok" : "quiet",
      };
    }
    const isBehind = p.build < latest.build;
    return {
      build: buildLabelOf(p.build),
      name: phoneNameOf(p.model),
      note: `${isBehind ? "Behind" : "Newer"} · ${seen}`,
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
  now: number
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
  return (
    eventViewOf(status, latest, tappedAt, now) ??
    downloadedViewOf(status, latest, now) ??
    (isAsking
      ? busyViewOf("Asking your iPhone", ASKING_DETAIL, 0, 0)
      : phoneViewOf(latest, status.phones))
  );
};

/** "3 min ago", "2 h ago", "4 d ago", "just now". */
const agoOf = (iso: string, now: number): string => {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / SECOND_MS));
  if (seconds < SECONDS_PER_MINUTE) {
    return "just now";
  }
  if (seconds < SECONDS_PER_HOUR) {
    return `${Math.round(seconds / SECONDS_PER_MINUTE)} min ago`;
  }
  if (seconds < SECONDS_PER_DAY) {
    return `${Math.round(seconds / SECONDS_PER_HOUR)} h ago`;
  }
  return `${Math.round(seconds / SECONDS_PER_DAY)} d ago`;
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
  const isOnMac = making.step === "mac";
  const steps = ["github", "download", "sign", "publish"];
  const done = isOnMac ? 0 : steps.indexOf(making.step);
  const names = {
    download: "Downloading from GitHub",
    github: "Compiling on GitHub",
    mac: "Compiling on your Mac",
    publish: "Putting it on this page",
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
];
const EMBEDDED_FUNCTIONS: [string, (...args: never[]) => unknown][] = [
  ["agoOf", agoOf],
  ["buildInstantOf", buildInstantOf],
  ["buildLabelOf", buildLabelOf],
  ["busyViewOf", busyViewOf],
  ["changesSinceOf", changesSinceOf],
  ["downloadedViewOf", downloadedViewOf],
  ["downloadingViewOf", downloadingViewOf],
  ["eventViewOf", eventViewOf],
  ["improvementsOf", improvementsOf],
  ["installActionOf", installActionOf],
  ["installViewOf", installViewOf],
  ["instantOf", instantOf],
  ["megabytesOf", megabytesOf],
  ["minutesOf", minutesOf],
  ["makingViewOf", makingViewOf],
  ["oldestPhoneOf", oldestPhoneOf],
  ["phoneNameOf", phoneNameOf],
  ["phoneRowsOf", phoneRowsOf],
  ["phoneViewOf", phoneViewOf],
  ["quietViewOf", quietViewOf],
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
  InstallView,
  MakingStep,
  PageBuild,
  PageMaking,
  PageStatus,
  PastNotes,
  PhoneReport,
  PhoneRow,
};
export {
  agoOf,
  buildLabelOf,
  changesSinceOf,
  EMBEDDED_SCRIPT,
  improvementsOf,
  installViewOf,
  makingViewOf,
  oldestPhoneOf,
  phoneNameOf,
  phoneRowsOf,
};

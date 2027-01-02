// Pure view helpers for OTA install states, build labels, events, and per-phone status.
// Embedded into the install page script by `ota-view.ts`: keep plain self-contained JS once types are stripped.
import type {
  HostCompatibility,
  InstallAction,
  InstallTone,
  InstallView,
  PageBuild,
  PageStatus,
  PhoneReport,
} from "./ota-types";

export const BUILD_NUMBER =
  /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})\.(?<hour>\d{2})(?<minute>\d{2})$/u;
export const SECOND_MS = 1000;
export const NO_START_MS = 45_000;
export const OPEN_NUDGE_MS = 180_000;
export const FOLLOW_MS = 1_800_000;
export const PERCENT = 100;
export const MEGABYTE = 1_048_576;
export const SECONDS_PER_MINUTE = 60;
export const SECONDS_PER_HOUR = 3600;
export const SECONDS_PER_DAY = 86_400;
/** A phone that has not reported for this long has gone silent (matches server `PHONE_SILENT_MS` = 12 h). */
export const SILENT_MS = 12 * SECONDS_PER_HOUR * SECOND_MS;
export const ASKING_DETAIL =
  "Tap Install on the alert if your iPhone shows one.";

export const oldestPhoneOf = (phones: PhoneReport[]): PhoneReport => {
  const [first] = phones;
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
export const phoneNameOf = (model: string): string => {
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

/** "3 min ago", "2 h ago", "4 d ago", "just now". */
export const agoOf = (iso: string, now: number): string => {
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

/** When a build was made (`YYYYMMDD.HHMM`, UTC), in ms; 0 for any other build. */
export const buildInstantOf = (build: string): number => {
  const groups = BUILD_NUMBER.exec(build)?.groups;
  if (!groups) {
    return 0;
  }
  const { year, month, day, hour, minute } = groups;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
};

/** A build number (`YYYYMMDD.HHMM`, UTC: `core/clock.ts`'s `buildNumber`) as when it was made, in the reader's
 * own time and words ("16 Dec, 19:32"); any other build as written. */
export const buildLabelOf = (build: string): string => {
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
export const changesSinceOf = (latest: PageBuild, build: string): string => {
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
export const instantOf = (iso: string | undefined): number =>
  iso === undefined || iso === "" ? 0 : Date.parse(iso);

/** Whether a phone's last report is too old to trust as its current build: older than its own recorded download, or
 * silent past `SILENT_MS`. A download without a recorded `model` is never tied to a phone. */
export const isPhoneStale = (
  phone: PhoneReport,
  lastDownload: PageStatus["lastDownload"],
  now: number
): boolean => {
  const seenAt = instantOf(phone.seenAt);
  if (seenAt === 0 || Number.isNaN(seenAt)) {
    return true;
  }
  const downloadAt =
    lastDownload !== null &&
    lastDownload !== undefined &&
    lastDownload.model === phone.model
      ? instantOf(lastDownload.at)
      : 0;
  return (downloadAt > 0 && seenAt < downloadAt) || now - seenAt >= SILENT_MS;
};

/** Whether a phone already reports `latest.build` or downloaded it since its last report (a later report of an
 * older build means that install failed). */
export const phoneHasBuild = (
  latest: PageBuild,
  phone: PhoneReport | undefined,
  lastDownload: PageStatus["lastDownload"]
): boolean =>
  phone !== undefined &&
  (phone.build === latest.build ||
    (lastDownload !== null &&
      lastDownload !== undefined &&
      lastDownload.model === phone.model &&
      lastDownload.build === latest.build &&
      instantOf(phone.seenAt) < instantOf(lastDownload.at)));

/** Stage view when the running Mac host is too old or could not be checked: plain words, quiet escape hatch only. */
export const hostBlockedViewOf = (
  latest: PageBuild,
  host: HostCompatibility,
  isInspectingOther: boolean,
  hasBuild: boolean
): InstallView | undefined => {
  if (host.state === "compatible") {
    return undefined;
  }
  const action =
    isInspectingOther || hasBuild
      ? undefined
      : installActionOf(latest, "Install anyway", false);
  if (host.state === "too_old") {
    const hasCurrent =
      host.currentVersion !== undefined && host.currentVersion !== "";
    const hasNeeded =
      host.neededVersion !== undefined && host.neededVersion !== "";
    if (hasBuild) {
      const need = hasNeeded
        ? `Life ${host.neededVersion} or newer`
        : "a newer version of Life";
      const detail = hasCurrent
        ? `Your iPhone already has this build, but your Mac runs Life ${host.currentVersion}. Your recordings wait on your iPhone until your Mac has ${need}.`
        : `Your iPhone already has this build. Your recordings wait on your iPhone until your Mac has ${need}.`;
      return quietViewOf("Waiting for your Mac", detail, "flag");
    }
    const lead = hasNeeded
      ? hasCurrent
        ? `Your Mac runs Life ${host.currentVersion}, and this build needs Life ${host.neededVersion} or newer.`
        : `This build needs Life ${host.neededVersion} or newer on your Mac.`
      : hasCurrent
        ? `Your Mac runs Life ${host.currentVersion}, which is too old for this build.`
        : "Life on your Mac is too old for this build.";
    return {
      ...quietViewOf(
        "Waiting for your Mac",
        `${lead} Install it now and your recordings wait on your iPhone. You don't need to do anything: the update shows here once your Mac is ready.`,
        "flag"
      ),
      ...(action === undefined ? {} : { action }),
    };
  }
  return {
    ...quietViewOf(
      "Couldn't check your Mac",
      hasBuild
        ? "Your iPhone already has this build, and this page can't tell which version of Life your Mac has. If it's too old for this build, your recordings wait on your iPhone until your Mac updates."
        : "This page can't tell which version of Life your Mac has. If it's too old for this build, your recordings wait on your iPhone until your Mac updates.",
      "flag"
    ),
    ...(action === undefined ? {} : { action }),
  };
};

export const installActionOf = (
  latest: PageBuild,
  label: string,
  isPrimary: boolean
): InstallAction => ({ href: latest.installUrl, label, primary: isPrimary });

export const quietViewOf = (
  title: string,
  detail: string,
  tone: InstallTone = "quiet"
): InstallView => ({ detail, isLive: false, title, tone });

export const busyViewOf = (
  title: string,
  detail: string,
  step: number,
  fill?: number
): InstallView => ({ detail, fill, isLive: true, step, title, tone: "busy" });

export const megabytesOf = (bytes: number): string =>
  (bytes / MEGABYTE).toFixed(1);

/** The .ipa on its way, with its share once its size is known. */
export const downloadingViewOf = (
  sent: number,
  total: number,
  model?: string
): InstallView => {
  const share = total > 0 ? sent / total : 0;
  const who = model !== undefined ? `${phoneNameOf(model)} · ` : "";
  return busyViewOf(
    `Downloading ${Math.floor(share * PERCENT)}%`,
    total > 0
      ? `${who}${megabytesOf(sent)} of ${megabytesOf(total)} MB`
      : model !== undefined
        ? `${phoneNameOf(model)} is fetching the app`
        : "Your iPhone is fetching the app",
    0,
    share
  );
};

/** The server's last step of an install followed now, if one is. */
export const eventViewOf = (
  status: PageStatus,
  latest: PageBuild,
  tappedAt: number,
  now: number,
  currentModel?: string,
  focusModel?: string
): InstallView | undefined => {
  const event = status.progress;
  if (!event || instantOf(event.at) < now - FOLLOW_MS) {
    return undefined;
  }
  const { model } = event;
  if (focusModel !== undefined && model !== undefined && model !== focusModel) {
    return undefined;
  }
  if (event.kind === "downloading") {
    return downloadingViewOf(event.sent ?? 0, event.total ?? 0, model);
  }
  if (event.kind === "asked") {
    return busyViewOf(
      model !== undefined
        ? `Starting on ${phoneNameOf(model)}`
        : "Starting the download",
      ASKING_DETAIL,
      0,
      0
    );
  }
  if (event.kind !== "cut" || instantOf(event.at) < tappedAt) {
    return undefined;
  }
  const retryLabel =
    currentModel === undefined
      ? "Try again"
      : `Try again on ${phoneNameOf(currentModel)}`;
  return {
    ...quietViewOf(
      "Download stopped",
      "The download stopped before the end. Nothing changed on your iPhone.",
      "flag"
    ),
    action: installActionOf(latest, retryLabel, true),
  };
};

/** After a recent download of the newest build: installed once a phone starts running it after the download, else
 * waiting on iOS or him. When the download recorded which iPhone started it, only that iPhone's switch confirms it;
 * otherwise any phone that switches after the download confirms it. */
export const downloadedViewOf = (
  status: PageStatus,
  latest: PageBuild,
  now: number,
  currentModel?: string,
  focusModel?: string
): InstallView | undefined => {
  const downloaded = status.lastDownload;
  if (
    downloaded?.build !== latest.build ||
    now - instantOf(downloaded.at) >= FOLLOW_MS
  ) {
    return undefined;
  }
  const targetModel = downloaded.model;
  if (
    focusModel !== undefined &&
    targetModel !== undefined &&
    targetModel !== focusModel
  ) {
    return undefined;
  }
  const expectedModel = targetModel ?? focusModel;
  const phones = status.phones ?? [];
  const installed = phones.find(
    (p) =>
      p.build === latest.build &&
      instantOf(p.runningSince) >= instantOf(downloaded.at) &&
      (expectedModel === undefined || p.model === expectedModel)
  );
  if (installed) {
    const reinstallLabel =
      currentModel === undefined
        ? "Reinstall"
        : `Reinstall on ${phoneNameOf(currentModel)}`;
    return {
      ...quietViewOf(
        "Installed",
        phones.length === 1
          ? "Your iPhone reported the new build."
          : `${phoneNameOf(installed.model)} reported the new build.`,
        "ok"
      ),
      action: installActionOf(latest, reinstallLabel, false),
      step: 3,
    };
  }
  // Every relevant phone ran this build before the download: a reinstall, which no report can confirm.
  const targetPhones =
    expectedModel !== undefined
      ? phones.filter((p) => p.model === expectedModel)
      : phones;
  if (
    targetPhones.length > 0 &&
    targetPhones.every((p) => p.build === latest.build)
  ) {
    return undefined;
  }
  // iOS reports nothing while it installs: say what is known (the download, how long ago) and where to look.
  const since = now - instantOf(downloaded.at);
  const targetName =
    targetModel !== undefined ? phoneNameOf(targetModel) : "that iPhone";
  const got = `Downloaded ${megabytesOf(latest.bytes)} MB ${agoOf(downloaded.at, now)}.`;
  return since > OPEN_NUDGE_MS
    ? busyViewOf(
        targetModel !== undefined
          ? `Open Life on ${targetName}`
          : "Open Life to finish",
        `${got} When Life's icon is ready, open it once on ${targetName} so this page sees the new build.`,
        2
      )
    : busyViewOf(
        targetModel !== undefined
          ? `Installing on ${targetName}`
          : "Installing",
        `${got} iOS shows its progress on Life's Home Screen icon.`,
        1
      );
};

/** Finds one reported iPhone by its model identifier. */
export const phoneByModelOf = (
  phones: PhoneReport[],
  model: string | undefined
): PhoneReport | undefined =>
  model === undefined ? undefined : phones.find((p) => p.model === model);

/** A phone whose copy came from TestFlight. iOS refuses this page there before any download, whatever the version or
 * signature (`appstored`, 27.3: "Must uninstall existing app"), so the page never offers an update it can't make.
 * Deleting that copy would lose its pairing and unsent recordings: only someone who already did is offered the install. */
export const testFlightViewOf = (
  latest: PageBuild,
  phone: PhoneReport,
  isInspectingOther: boolean
): InstallView => ({
  ...quietViewOf(
    "Updates come from TestFlight",
    `${phoneNameOf(phone.model)} got Life from TestFlight. iOS won't let this page install over it, so update it in TestFlight.`
  ),
  ...(isInspectingOther
    ? {}
    : {
        action: {
          href: "itms-beta://",
          label: "Open TestFlight",
          primary: true,
        },
        other: installActionOf(latest, "Life was removed? Install it", false),
      }),
});

export const focusedPhoneViewOf = (
  latest: PageBuild,
  focused: PhoneReport,
  isInspectingOther: boolean,
  lastDownload: PageStatus["lastDownload"],
  now: number
): InstallView => {
  const name = phoneNameOf(focused.model);
  if (isPhoneStale(focused, lastDownload, now)) {
    const seenAt = instantOf(focused.seenAt);
    const downloadAt =
      lastDownload !== null &&
      lastDownload !== undefined &&
      lastDownload.model === focused.model
        ? instantOf(lastDownload.at)
        : 0;
    const seenText = agoOf(focused.seenAt, now);
    const detail =
      downloadAt > 0 && seenAt < downloadAt
        ? `${name} last reported ${seenText}, before its last download. Open Life on ${name} to confirm what it runs.`
        : `${name} last reported ${seenText}, so this page can't tell which build it runs now.`;
    return {
      ...quietViewOf("Current build unknown", detail),
      ...(isInspectingOther
        ? {}
        : { action: installActionOf(latest, `Install on ${name}`, true) }),
    };
  }
  if (focused.build === latest.build) {
    return {
      ...quietViewOf("Up to date", `${name} runs the newest build.`, "ok"),
      ...(isInspectingOther
        ? {}
        : { action: installActionOf(latest, `Reinstall on ${name}`, false) }),
    };
  }
  if (focused.build > latest.build) {
    return {
      ...quietViewOf(
        "Ahead of this page",
        `${name} runs a newer build than this page offers.`
      ),
      ...(isInspectingOther
        ? {}
        : {
            action: installActionOf(latest, `Install on ${name}`, false),
          }),
    };
  }
  const changes = changesSinceOf(latest, focused.build);
  const detail =
    changes === ""
      ? `Newer than ${name}'s build.`
      : `${changes} since ${name}'s build.`;
  if (isInspectingOther) {
    return quietViewOf(
      `${name} is behind`,
      `${detail} Open this page on ${name} to update it.`,
      "flag"
    );
  }
  return {
    ...quietViewOf("Update ready", detail),
    action: installActionOf(latest, `Update ${name}`, true),
  };
};

export const oldestPhoneViewOf = (
  latest: PageBuild,
  phones: PhoneReport[],
  lastDownload: PageStatus["lastDownload"],
  now: number
): InstallView => {
  const fresh = phones.filter((p) => !isPhoneStale(p, lastDownload, now));
  const stale = phones.filter((p) => isPhoneStale(p, lastDownload, now));
  if (fresh.length === 0) {
    const oldest = oldestPhoneOf(phones);
    const who = phones.length === 1 ? "Your iPhone" : phoneNameOf(oldest.model);
    return {
      ...quietViewOf(
        "Current build unknown",
        `${who} last reported ${agoOf(oldest.seenAt, now)}, so this page can't tell which build it runs now.`
      ),
      action: installActionOf(latest, "Install", true),
    };
  }
  const oldest = oldestPhoneOf(fresh);
  const isOne = phones.length === 1;
  if (oldest.build < latest.build) {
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
  }
  if (stale.length > 0) {
    const firstStale = stale[0];
    const who =
      firstStale === undefined ? "Your iPhone" : phoneNameOf(firstStale.model);
    const seen = firstStale === undefined ? "" : agoOf(firstStale.seenAt, now);
    return {
      ...quietViewOf(
        "Current build unknown",
        `${who} last reported ${seen}, so this page can't tell which build it runs now.`
      ),
      action: installActionOf(latest, "Install", true),
    };
  }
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
  return {
    ...quietViewOf(
      "Ahead of this page",
      isOne
        ? "Your iPhone runs a newer build than this page offers."
        : "Your iPhones run newer builds than this page offers."
    ),
    action: installActionOf(latest, "Install this build", false),
  };
};

/** Where his iPhones stand when no install is under way. When viewing a specific phone (this iPhone or one he tapped
 * to inspect), focuses on that phone; otherwise falls back to the oldest phone so nothing behind is missed. */
export const phoneViewOf = (
  latest: PageBuild,
  phones: PageStatus["phones"],
  lastDownload: PageStatus["lastDownload"],
  now: number,
  currentModel?: string,
  selectedModel?: string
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
  const focused = phoneByModelOf(phones, selectedModel ?? currentModel);
  if (focused !== undefined) {
    const isInspectingOther =
      currentModel !== undefined && focused.model !== currentModel;
    return focusedPhoneViewOf(
      latest,
      focused,
      isInspectingOther,
      lastDownload,
      now
    );
  }
  return oldestPhoneViewOf(latest, phones, lastDownload, now);
};

/** The phone furthest behind: the oldest build, ties to the one heard from first in the list. */

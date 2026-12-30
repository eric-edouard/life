// Shared data types for the iOS OTA install page (`ota-view.ts`, `ota-page.ts`, `ota-server.ts`, `install-phone-ota.ts`).

export type InstallTone = "busy" | "flag" | "ok" | "quiet";

export type HostCompatibilityState = "compatible" | "too_old" | "unknown";

/** Whether the Life host currently running on the main Mac is new enough for the offered phone build. */
export interface HostCompatibility {
  /** The host version currently running on the main Mac, when known (e.g. "1.5.0" or "dev (abc1234)"). */
  currentVersion?: string;
  /** The oldest public Life release that contains the required commit, when one exists (e.g. "1.6.0"). */
  neededVersion?: string;
  state: HostCompatibilityState;
}

/** Read-only locations the OTA server uses to check the host running on the main Mac. */
export interface OtaHostConfig {
  infoPlistPath: string;
  repoDir: string;
  swappedPath?: string;
}

export interface InstallAction {
  href: string;
  label: string;
  primary: boolean;
}

/** One iPhone as its own newest heartbeat names it (the voice server's `phones`): its model identifier, the build it
 * runs, when it last reported, and since when it runs that build. */
export interface PhoneReport {
  build: string;
  /** Set when that build is one Life uploaded to TestFlight: iOS never lets this page install over such a copy. */
  isTestFlight?: true;
  model: string;
  runningSince: string;
  seenAt: string;
}

/** One line of the page's list of iPhones. */
export interface PhoneRow {
  build: string;
  isSelected?: boolean;
  isThisPhone?: boolean;
  model: string;
  name: string;
  note: string;
  tone: "flag" | "ok" | "quiet";
}

/** Browser screen metrics used to match which iPhone is viewing the install page. */
export interface ScreenMetrics {
  dpr?: number;
  height: number;
  isTouch?: boolean;
  width: number;
}

export interface PageChange {
  at: string;
  sha: string;
  subject: string;
}

/** What one earlier build brought, in plain words. */
export interface PastNotes {
  build: string;
  notes: string;
}

export interface PageBuild {
  build: string;
  builtAt: string;
  bytes: number;
  changes: PageChange[];
  commit: string;
  /** The notes of the builds before this one, newest first: his iPhone may be several behind. */
  earlier?: PastNotes[];
  installUrl: string;
  notes?: string;
  /** Oldest host commit this phone build requires, declared in `scripts/release/ota-host.ts`. */
  requiredHostCommit?: string;
  /** How long this build took to make. */
  tookMs?: number;
}

export type MakingStep =
  | "download"
  | "github"
  | "mac"
  | "publish"
  | "remote"
  | "sign";

/** The build being made, as its own job last wrote it. */
export interface PageMaking {
  /** Whether that job is still running; a job that died left its last step behind. */
  isRunning: boolean;
  startedAt: string;
  step: MakingStep;
  stepAt: string;
}

export interface PageStatus {
  /** Whether the host currently running on the main Mac satisfies `latest.requiredHostCommit`. */
  host?: HostCompatibility;
  lastDownload?: {
    at: string;
    build: string;
    commit?: string;
    model?: string;
  } | null;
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
    model?: string;
    sent?: number;
    total?: number;
  } | null;
}

/** What the page shows about the install, all of it decided here. */
export interface InstallView {
  /** The button: an install link, or none while one runs. */
  action?: InstallAction;
  detail: string;
  /** The button's fill, 0 to 1, while the .ipa goes; none when nothing goes. */
  fill?: number;
  /** Whether the page should look again soon (an install under way). */
  isLive: boolean;
  /** A second, quiet way on, under the button. */
  other?: InstallAction;
  /** The install's step under way, left to right: 0 download, 1 iOS installs, 2 Life reports it; 3 all done. None
   * outside an install. */
  step?: number;
  title: string;
  tone: InstallTone;
}

/** The next build on its way, or the try that stopped. */
export interface NextBuildView {
  detail: string;
  /** Steps finished, and how many there are. */
  done: number;
  of: number;
  title: string;
  tone: InstallTone;
}

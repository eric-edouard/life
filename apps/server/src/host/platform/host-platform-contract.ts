import type { LifeCommand } from "../../core/life-processes";
import type { AccessStatus, AccessStatuses } from "../../memory/asks/access";
import type { MacStep } from "../../wire/settings/mac-step-catalog";
import type { HostComputer, SpeechMode } from "./computer-facts";
import type { ComputerClipboardRead } from "./screen-clipboard";

/** What the host's power reads now; null where the OS gave no answer. */
export interface PowerNow {
  battery: number | null;
  /** Mac hardware evidence. Unknown power readings never offer a lid action. */
  hasBattery?: boolean | null;
  /** Seconds since his last keyboard or mouse input; null where the OS gave none. */
  idleSeconds: number | null;
  /** Never sleep can be held: macOS' one-time admin rule is in place (always true on Windows). */
  isGranted: boolean;
  /** Never sleep is held by the OS now (`SleepDisabled 1`, or the lid and standby set to stay on). */
  isHeld: boolean;
  isHot: boolean;
  isOnBattery: boolean | null;
}

/** The host's power operations, one implementation per platform (`never-sleep.ts` decides, these act). */
export interface HostPower {
  /** Puts the one-time admin rule in place (macOS asks for his password on the Mac); Windows needs none. */
  grant: () => Promise<boolean>;
  /** Holds (`true`) or lifts (`false`) never sleep; false when the OS refused or a value couldn't be read. */
  hold: (isOn: boolean) => Promise<boolean>;
  read: () => Promise<PowerNow>;
  /** Removes the admin rule after lifting (setting off or uninstall). */
  revoke: () => Promise<void>;
  sleepNow: () => Promise<void>;
  /** Keeps the Mac from sleeping by itself while its lid is open, without the admin rule; nothing on Windows, which needs none. */
  stayAwake: (isOn: boolean) => void;
}

/** How Claude Code is installed and signed in to on a host. */
export interface ClaudeSignIn {
  /** Whether a program must answer `auth status` before it counts as installed: an npm shim or an app alias can't sign in. */
  checksProgram: boolean;
  installArgs: string[];
  /** Whether the sign-in names Life's Claude login folder (`readClaudeLoginDir`); else Claude Code's own default. */
  isLoginDirNamed: boolean;
  /** Whether Claude Code's sign-in page is caught through `BROWSER` (a shell script), for setup to open and reopen. */
  isPageCaught: boolean;
  /** What `auth login` takes besides. */
  loginArgs: string[];
  /** A line the login printed: the page to open, and why it failed. None: its output is not read. */
  readLine?: (line: string) => { page?: string; problem?: string };
  stdin: "ignore" | "pipe";
}

/** The permissions behind his computer's screen on his phone and Remember the screen. */
export type ScreenCheck = "accessibility" | "screen_recording";

/** A process as a resource sample reads it. */
export interface ProcessReading {
  cmd: string;
  /** Processor seconds since it started; after `cpuSince`, % of one core. */
  cpu: number;
  pid: number;
  ppid: number;
  /** Its private memory, paged out or not, where the reading carries it (Windows). */
  privateKb?: number;
  rssKb: number;
}

/** The system's side of a resource sample: what couldn't be read, or the system doesn't have, is null. */
export interface SystemReading {
  battery: number | null;
  diskFreeGb: number | null;
  /** The whole size of the disk `diskFreeGb` is of. */
  diskTotalGb: number | null;
  load: number[] | null;
  memFree: number | null;
  /** macOS's own memory pressure level; null where the system says none. */
  memPressure: number | null;
  power: string | null | undefined;
  swapMb: number | null;
  thermal: string | null;
}

export interface ResourceReading {
  procs: ProcessReading[] | null;
  system: SystemReading;
}

/** What a setup command answers, line by line, and the last line of its errors. */
export type SetupRunner = (
  args: string[],
  input: string | undefined,
  onLine: (line: string) => void,
  signal?: AbortSignal
) => Promise<{ code: number; error?: string }>;

/** Host operations whose implementation belongs to the operating system. */
export interface HostPlatform {
  /** Whether this computer's apps are read only once he gives Life Full Disk Access, in System Settings. */
  asksFullDiskAccess: boolean;
  /**
   * The messaging programs: their suffix and the Python scripts folder in his data folder, whether a running one can be
   * replaced, the homeserver's version here, and the `uv` that installs it.
   */
  bridgeFiles: {
    canReplaceRunning: boolean;
    exe: string;
    scripts: string;
    synapse: string;
    uv: string;
  };
  /** Whether this computer can recognize a voice, transcribing or not. */
  canRecognizeHere: () => boolean;
  /** Installing Claude Code and signing in to it (`setup/provider-sign-in.ts`). */
  claudeSignIn: ClaudeSignIn;
  cloudFolders: (
    home: string,
    env: Record<string, string | undefined>
  ) => { name: string; path: string }[];
  /** What Life calls this computer on screen: "this Mac", "this PC". */
  computerWord: "Mac" | "PC";
  /** Ties what this process starts to its own life: however it ends, they end with it. False where that can't be had. */
  containChildren: () => boolean;
  defaultArgs: (args: string[]) => string[];
  /** Whether this computer can transcribe by itself: what every language and transcription choice reads. */
  isCapableHere: () => boolean;
  /** Whether this computer hears his dictation itself, so it keeps full speech even while the cloud transcribes. */
  hearsDictation: boolean;
  keepAppsOpen: () => Promise<void>;
  /** Who keeps the voice server running: launchd's jobs, or the host's own supervisor (`supervised`). */
  keepsVoice: "launchd" | "supervisor";
  launchd: Omit<typeof import("./launchd-mac").MAC_JOBS, "keepRunning"> & {
    /** `signal` ends the wait where keeping a job means waiting for it. */
    keepRunning: (
      job: string,
      dir: string,
      args: string[],
      signal?: AbortSignal
    ) => Promise<void>;
  };
  /** Whether local transcription waits for the languages he speaks to be written down. */
  localSpeechNeedsLanguages: boolean;
  localVoiceLaunch: <T>(make: () => T) => T | undefined;
  /** Whether Life's window here can import recordings: Windows' is a web page, which gives no folder, so its tray's Imports asks for it. */
  importsRecordings: boolean;
  /** Opens an https or loopback URL in the default browser. */
  openInBrowser: (url: string) => Promise<boolean>;
  openSetup: (step: MacStep, access?: AccessStatuses) => Promise<void>;
  /** Never sleep and Sleep now (`never-sleep.ts`). */
  power: HostPower;
  pairAddress: <T>(read: () => Promise<T>) => Promise<T | undefined>;
  /** Whether a phone here needs a public HTTPS address or the phone link; else it pairs over the Mac link. */
  phoneNeedsReachableAddress: boolean;
  readBackupPassword: (command: string) => Promise<string | undefined>;
  /** The clipboard's text (a copied request the bridge sign-in reads). */
  readClipboard: () => Promise<string>;
  readComputer: () =>
    | {
        capable: boolean;
        line: string;
        localLanguages: string[];
        suggestedName?: string;
      }
    | Promise<{
        capable: boolean;
        line: string;
        localLanguages: string[];
        suggestedName?: string;
      }>;
  /** What this computer looks like on the phone (laptop vs desktop/mini, and whether a screen is attached where known). */
  readHostComputer: () => Promise<HostComputer>;
  /** Whether the session is locked now; null when the OS gives no answer (never taken for unlocked). */
  readIsLocked: () => Promise<boolean | null>;
  resources: (helpers: string) => string;
  resticPlatform: "win32" | "darwin";
  runChild: (
    binary: string,
    args: string[],
    env: Record<string, string>
  ) => Promise<number>;
  /** Runs one Life CLI helper command, streaming stdout lines and returning exit code and last stderr line. */
  runHelper: SetupRunner;
  /** Whether searching by meaning runs here, on a model of its own (`syncEmbedderModel`). */
  runsEmbedder: boolean;
  /**
   * Life's processes and the system, read in this process for a resource sample; none where the sampler reads them from
   * the system's own tools (a Mac).
   */
  readResources: (() => ResourceReading) | undefined;
  /** What the screen on his phone and Remember the screen need from him here: read silently, and the one to turn on shown to him. */
  screenAccess: {
    ask: (check: ScreenCheck) => Promise<void>;
    read: () => Promise<Record<ScreenCheck, AccessStatus>>;
    /** Windows OCR language pack readiness (`{ ok: true }` on macOS). */
    ocrStatus?: () => Promise<{ language?: string; ok: boolean }>;
    /** Ask Windows to install a missing OCR language pack on the owner's tap (owner ruling, 25 Dec 2026). */
    installOcr?: (language: string) => Promise<"installed" | "opened-settings">;
  };
  /** `life-screen`, the computer's screen on his phone; undefined where this install has none. */
  screenHelper: () => string | undefined;
  /** Whether this host can create a temporary portrait virtual display for See my computer (macOS only). */
  supportsPhoneScreen: boolean;
  /** Reads and writes the computer's clipboard for See my computer (bounded, never logged). */
  screenClipboard: {
    read: (
      command: string[],
      timeoutMs: number
    ) => Promise<ComputerClipboardRead | "failed">;
    write: (
      command: string[],
      text: string,
      timeoutMs: number
    ) => Promise<"empty" | "failed" | "ok" | "too-large">;
  };
  /** `life-unlock`, one try at the lock screen for his phone; undefined where this install has none. */
  unlockHelper: () => string | undefined;
  sectionTitle: (id: string, title: string) => string;
  /** The terminal shows what he types again (`true`) or hides it (a pasted secret). */
  setTerminalEcho: (isOn: boolean) => void;
  setupPage: (page: string) => boolean;
  /**
   * Whether Life's own browser can be handed to him to pay in: only where "Remember the screen" can tell it from his own
   * browser and leave it out. On Windows both are `chrome.exe`.
   */
  handsBrowserToOwner: boolean;
  /** Whether a command he approves on his phone runs here as administrator (`host/acts/`). */
  runsAdminCommands: boolean;
  /** Whether Life's sign-in browser runs here (`site-sign-in/site-sign-in.ts`). */
  signsInToSites: boolean;
  /** The speech service, where it is a download Life installs. */
  speech?: {
    bundled: () => boolean;
    install: (model: string, report: (step: string) => void) => Promise<void>;
    installed: (
      mode: SpeechMode
    ) => { binary: string; env: Record<string, string> } | undefined;
  };
  startVoice: (
    job: string,
    dir: string,
    args: string[],
    ops: {
      keep: typeof import("./launchd-mac").MAC_JOBS.keepRunning;
      loaded: typeof import("./launchd-mac").isLoaded;
      stop: typeof import("./launchd-mac").stopRunning;
    }
  ) => Promise<string>;
  stopVoice: (
    job: string,
    stop: typeof import("./launchd-mac").stopRunning
  ) => Promise<void>;
  supervise: (runWindows: () => Promise<number>) => Promise<number>;
  supervised: (host: {
    agentService: boolean;
    canRunEmbedder?: boolean;
    canRunVoiceServer: boolean;
    /** Messaging is set up here: its homeserver has a config. */
    hasHomeserver?: boolean;
    speechMode?: SpeechMode;
  }) => LifeCommand[];
  /** Bundled Bun runtime executable (`bun` on macOS, `bun.exe` on Windows) used for `send-guard-hook`, `voice-server`, and `LIFE_BUN`. */
  bunExecutable: string;
  /** Compiled Life helper executable (`life` on macOS, `life.exe` on Windows). */
  lifeExecutable: string;
  /** Whether his phone can unlock this computer (`mac-unlock`). */
  unlocksFromPhone: boolean;
  /** Whether Life's own start clears an update that was parked (`clearParkedUpdate`); else the host's supervisor does, and knows as soon. */
  watcherClearsParkedUpdate: boolean;
  supportsLocalMacPairing: boolean;
  /** Which host this is, for picking the other one's answers in a test. A behaviour gets its own member instead. */
  windows: boolean;
  words: (text: string) => string;
}

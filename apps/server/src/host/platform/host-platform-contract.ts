import type { AccessStatuses } from "../../memory/asks/access";
import type { MacStep } from "../../wire/settings/mac-step-catalog";
import type { SpeechMode } from "./computer-facts";

/** What the host's power reads now; null where the OS gave no answer. */
export interface PowerNow {
  battery: number | null;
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

/** Host operations whose implementation belongs to the operating system. */
export interface HostPlatform {
  bridgeProblem?: { message: string; refusal: string };
  bridges: boolean;
  /** Whether this computer can recognize a voice, transcribing or not. */
  canRecognizeHere: () => boolean;
  cloudFolders: (
    home: string,
    env: Record<string, string | undefined>
  ) => { name: string; path: string }[];
  defaultArgs: (args: string[]) => string[];
  installClaudeArgs: string[];
  /** Whether this computer can transcribe by itself: what every language and transcription choice reads. */
  isCapableHere: () => boolean;
  /** Whether Claude Code's sign-in page is caught through `BROWSER` (a shell script), for setup to open and reopen. */
  isClaudePageCaught: boolean;
  keepAppsOpen: () => Promise<void>;
  launchd: typeof import("./launchd-mac").MAC_JOBS;
  listenForWhatsapp: (arrived: () => void) => (() => Promise<void>) | undefined;
  localVoiceLaunch: <T>(make: () => T) => T | undefined;
  openSetup: (step: MacStep, access?: AccessStatuses) => Promise<void>;
  /** Never sleep and Sleep now (`never-sleep.ts`). */
  power: HostPower;
  pairAddress: <T>(read: () => Promise<T>) => Promise<T | undefined>;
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
  /** Whether the session is locked now; null when the OS gives no answer (never taken for unlocked). */
  readIsLocked: () => Promise<boolean | null>;
  resources: (helpers: string) => string;
  resticPlatform: "win32" | "darwin";
  runChild: (
    binary: string,
    args: string[],
    env: Record<string, string>
  ) => Promise<number>;
  sampleResources: boolean;
  /** `life-screen`, the computer's screen on his phone; undefined where this install has none. */
  screenHelper: () => string | undefined;
  sectionTitle: (id: string, title: string) => string;
  /** The terminal shows what he types again (`true`) or hides it (a pasted secret). */
  setTerminalEcho: (isOn: boolean) => void;
  setupPage: (page: string) => boolean;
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
      keep: typeof import("./launchd-mac").keepRunning;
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
    canRunVoiceServer: boolean;
    speechMode?: SpeechMode;
  }) => string[][];
  /** Compiled Life helper executable (`life` on macOS, `life.exe` on Windows), also used via `BUN_BE_BUN=1` to run the bundled voice server. */
  lifeExecutable: string;
  windows: boolean;
  words: (text: string) => string;
}

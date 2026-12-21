import type { AccessStatuses } from "../../memory/asks/access";
import type { MacStep } from "../../wire/settings/mac-step-catalog";
import type { HostPower } from "./never-sleep";

/** Host operations whose implementation belongs to the operating system. */
export interface HostPlatform {
  bridgeProblem?: { message: string; refusal: string };
  bridges: boolean;
  cloudFolders: (
    home: string,
    env: Record<string, string | undefined>
  ) => { name: string; path: string }[];
  defaultArgs: (args: string[]) => string[];
  installClaudeArgs: string[];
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
      }
    | Promise<{ capable: boolean; line: string; localLanguages: string[] }>;
  resources: (helpers: string) => string;
  resticPlatform: "win32" | "darwin";
  runChild: (
    binary: string,
    args: string[],
    env: Record<string, string>
  ) => Promise<number>;
  sampleResources: boolean;
  sectionTitle: (id: string, title: string) => string;
  /** The terminal shows what he types again (`true`) or hides it (a pasted secret). */
  setTerminalEcho: (isOn: boolean) => void;
  setupPage: (page: string) => boolean;
  speech?: {
    bundled: () => boolean;
    install: (model: string, report: (step: string) => void) => Promise<void>;
    installed: () =>
      | { binary: string; env: Record<string, string> }
      | undefined;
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
    useLocalSpeech?: boolean;
  }) => string[][];
  /** Compiled Life helper executable (`life` on macOS, `life.exe` on Windows), also used via `BUN_BE_BUN=1` to run the bundled voice server. */
  lifeExecutable: string;
  windows: boolean;
  words: (text: string) => string;
}

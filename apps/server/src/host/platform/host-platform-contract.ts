import type { AccessStatuses } from "../../memory/asks/access";
import type { MacStep } from "../../wire/settings/mac-step-catalog";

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
  keepAppsOpen: () => Promise<void>;
  launchd: typeof import("./launchd-mac").MAC_JOBS;
  localVoiceLaunch: <T>(make: () => T) => T | undefined;
  openSetup: (step: MacStep, access?: AccessStatuses) => Promise<void>;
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
  supervised: (host: { desk: boolean; hasVoiceKey: boolean }) => string[][];
  voiceExecutable: string;
  windows: boolean;
  words: (text: string) => string;
}

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { LifeCommand } from "../../core/life-processes";
import { SYNAPSE_WINDOWS_VERSION } from "../../core/pinned";
import { SETUP_PAGE_FILE } from "../../core/platform";
import { notDone } from "../../core/refused";
import { powershellCommandOf } from "../../core/windows-powershell";
import { windowsCloudFolders } from "./backup-windows";
import { restartBridgeRunner } from "./bridge-restart";
import { openInBrowser, runHelper, setupPageUrlOf } from "./children";
import {
  claudeLoginProblemOf,
  windowsClaudePageOf,
} from "./claude-login-windows";
import {
  readComputerOnWindows,
  readHostComputerOnWindows,
} from "./computer-windows";
import type { HostPlatform } from "./host-platform-contract";
import { windowsJob } from "./job-object";
import { MAC_JOBS } from "./launchd-mac";
import {
  openMicrophoneSettings,
  readMicrophoneOnWindows,
} from "./microphone-windows";
import { hasPhoneLink } from "./phone-link";
import { WINDOWS_POWER } from "./power-windows";
import { readWindowsResources } from "./resource-windows";
import type { ComputerClipboardRead } from "./screen-clipboard";
import {
  helperBesideLife,
  readClipboardOnWindows,
  readIsLockedOnWindows,
  readOcrStatusOnWindows,
  screenHelperOnWindows,
  writeClipboardOnWindows,
  installOcrOnWindows,
} from "./screen-windows";
import {
  hasSpeechBundle,
  installedSpeech,
  installSpeech,
  readSpeechModel,
} from "./speech-windows";

/** Pages implemented by the Windows setup application. */
const WINDOWS_PAGES = new Set([
  "address",
  "ai",
  "agents",
  "computer_screen",
  "langs",
  "messaging",
  "move",
  "sources",
  "backup",
  "pair",
  "voice",
]);
/** Extracts plain text from a bounded Windows clipboard read, returning `""` for non-text or failures (pure). */
export const clipboardTextOf = (
  result: ComputerClipboardRead | "failed"
): string => (result !== "failed" && result.kind === "text" ? result.text : "");

export const WINDOWS_HOST: HostPlatform = {
  asksFullDiskAccess: false,
  bridgeFiles: {
    canReplaceRunning: false,
    exe: ".exe",
    scripts: "Scripts",
    synapse: SYNAPSE_WINDOWS_VERSION,
    // Beside `life.exe`, never on the PATH.
    uv: join(dirname(process.execPath), "uv.exe"),
  },
  containChildren: () => windowsJob().add(process.pid) === "contained",
  callListener: () => helperBesideLife("life-listen.exe"),
  callsNotAllowed:
    "Life can't hear calls: this PC keeps the microphone from apps. In Windows Settings, open Privacy & security, then Microphone, and turn on Let desktop apps access your microphone",
  cloudFolders: windowsCloudFolders,
  computerWord: "PC",
  defaultArgs: (args) => (args.length === 0 ? ["supervise"] : args),
  claudeSignIn: {
    checksProgram: true,
    installArgs: powershellCommandOf(
      "irm https://claude.ai/install.ps1 | iex",
      ["-ExecutionPolicy", "Bypass"]
    ),
    isLoginDirNamed: true,
    isPageCaught: false,
    loginArgs: ["--claudeai"],
    readLine: (line) => ({
      page: windowsClaudePageOf(line),
      problem: claudeLoginProblemOf(line),
    }),
    stdin: "pipe",
  },
  hearsDictation: true,
  keepsVoice: "supervisor",
  localSpeechNeedsLanguages: true,
  importsRecordings: false,
  phoneNeedsReachableAddress: true,
  runsEmbedder: true,
  runsAdminCommands: false,
  signsInToSites: true,
  unlocksFromPhone: false,
  watcherClearsParkedUpdate: false,
  canRecognizeHere: () => hasSpeechBundle(),
  isCapableHere: () => !!readSpeechModel(),
  speech: {
    bundled: hasSpeechBundle,
    install: installSpeech,
    installed: installedSpeech,
  },
  keepAppsOpen: () => Promise.resolve(),
  launchd: {
    ...MAC_JOBS,
    isLoaded: () => Promise.resolve(false),
    // The bridges are the one job kept this way here: the supervisor keeps everything else of Life's itself.
    keepRunning: (_job, _dir, _args, signal) => restartBridgeRunner({ signal }),
    readJobState: () => Promise.resolve(undefined),
    stopRunning: () => Promise.resolve(),
  },
  localVoiceLaunch: (make) => make(),
  openInBrowser,
  openSetup: async (step) => {
    if (!existsSync(SETUP_PAGE_FILE)) {
      throw notDone("Life's setup page is not running here.");
    }
    const page = readFileSync(SETUP_PAGE_FILE, "utf-8").trim();
    await openInBrowser(setupPageUrlOf(page, step.page));
  },
  pairAddress: async (read) =>
    (await hasPhoneLink()) ? await read() : undefined,
  power: WINDOWS_POWER,
  readBackupPassword: () => Promise.resolve(undefined),
  readClipboard: async () => clipboardTextOf(await readClipboardOnWindows()),
  readComputer: readComputerOnWindows,
  readHostComputer: readHostComputerOnWindows,
  readIsLocked: readIsLockedOnWindows,
  resources: (helpers) => join(helpers, "resources"),
  resticPlatform: "win32",
  runChild: (binary, args, env) =>
    Bun.spawn([binary, ...args], {
      env,
      stderr: "inherit",
      stdout: "inherit",
      windowsHide: true,
    }).exited,
  runHelper,
  readResources: readWindowsResources,
  screenAccess: {
    ask: openMicrophoneSettings,
    installOcr: installOcrOnWindows,
    ocrStatus: readOcrStatusOnWindows,
    // Windows asks for neither the screen nor the hands.
    read: async () => ({
      accessibility: "done",
      microphone: await readMicrophoneOnWindows(),
      screen_recording: "done",
    }),
  },
  screenHelper: screenHelperOnWindows,
  supportsPhoneScreen: false,
  screenClipboard: {
    read: (_command, timeoutMs) => readClipboardOnWindows(timeoutMs),
    write: (_command, text, timeoutMs) =>
      writeClipboardOnWindows(text, timeoutMs),
  },
  unlockHelper: () => undefined,
  sectionTitle: (id, title) => (id === "host" ? "Your computer" : title),
  // shortcut: a password typed into `life bridge link` shows in the terminal here; setup and the phone hide it. Hide it once someone links by command.
  setTerminalEcho: () => undefined,
  setupPage: (page) => WINDOWS_PAGES.has(page),
  startVoice: () => Promise.resolve("running"),
  stopVoice: () => Promise.resolve(),
  supervise: (runWindows) => runWindows(),
  supervised: (host) => [
    ["archive"],
    ["gateway"],
    ["watch"],
    ...(host.hasHomeserver === true
      ? ([["bridge", "run"], ["chat-sync"]] satisfies LifeCommand[])
      : []),
    ...(host.callSound === true
      ? ([["call-sound"]] satisfies LifeCommand[])
      : []),
    ...(host.agentService ? ([["agent-service"]] satisfies LifeCommand[]) : []),
    ...(host.canRunVoiceServer &&
    host.speechMode &&
    installedSpeech(host.speechMode)
      ? ([["voice", "run", "identity"]] satisfies LifeCommand[])
      : []),
    ...(host.canRunVoiceServer
      ? ([["voice", "run", "server"]] satisfies LifeCommand[])
      : []),
    ...(host.canRunEmbedder === true
      ? ([["voice", "run", "embedder"]] satisfies LifeCommand[])
      : []),
  ],
  bunExecutable: "bun.exe",
  lifeExecutable: "life.exe",
  supportsLocalMacPairing: false,
  windows: true,
  words: (text) =>
    text.replaceAll("your Mac", "your computer").replaceAll("Mac", "Computer"),
};

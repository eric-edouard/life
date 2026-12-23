import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { LifeCommand } from "../../core/life-processes";
import { SETUP_PAGE_FILE } from "../../core/platform";
import { notDone } from "../../core/refused";
import { powershellCommandOf } from "../../core/windows-powershell";
import { windowsCloudFolders } from "./backup-windows";
import { openInBrowser, setupPageUrlOf } from "./children";
import {
  claudeLoginProblemOf,
  windowsClaudePageOf,
} from "./claude-login-windows";
import { readComputerOnWindows } from "./computer-windows";
import type { HostPlatform } from "./host-platform-contract";
import { MAC_JOBS } from "./launchd-mac";
import {
  openMicrophoneSettings,
  readMicrophoneOnWindows,
} from "./microphone-windows";
import { hasPhoneLink } from "./phone-link";
import { WINDOWS_POWER } from "./power-windows";
import {
  helperBesideLife,
  readIsLockedOnWindows,
  screenHelperOnWindows,
} from "./screen-windows";
import {
  hasSpeechBundle,
  installedSpeech,
  installSpeech,
  readSpeechModel,
} from "./speech-windows";
import { listenForWhatsapp } from "./whatsapp-live";

/** Pages implemented by the Windows setup application. */
const WINDOWS_PAGES = new Set([
  "address",
  "ai",
  "agents",
  "computer_screen",
  "langs",
  "messaging",
  "sources",
  "backup",
  "pair",
  "voice",
]);
const NO_BRIDGES_ON_WINDOWS = "messaging bridges don't run on Windows yet";
export const WINDOWS_HOST: HostPlatform = {
  asksFullDiskAccess: false,
  bridgeProblem: {
    message: NO_BRIDGES_ON_WINDOWS,
    refusal: `Not done: ${NO_BRIDGES_ON_WINDOWS}.`,
  },
  bridges: false,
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
  hearsDictation: false,
  keepsVoice: "supervisor",
  localSpeechNeedsLanguages: true,
  importsRecordings: false,
  phoneNeedsReachableAddress: true,
  runsEmbedder: false,
  signsInToSites: false,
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
    keepRunning: () => Promise.resolve(),
    readJobState: () => Promise.resolve(undefined),
    stopRunning: () => Promise.resolve(),
  },
  listenForWhatsapp,
  localVoiceLaunch: () => undefined,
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
  readClipboard: () => Promise.resolve(""),
  readComputer: readComputerOnWindows,
  readIsLocked: readIsLockedOnWindows,
  // The seam for Windows: its `life-screen` has no `words` yet. True once it does.
  readsScreenWords: false,
  resources: (helpers) => join(helpers, "resources"),
  resticPlatform: "win32",
  runChild: (binary, args, env) =>
    Bun.spawn([binary, ...args], {
      env,
      stderr: "inherit",
      stdout: "inherit",
      windowsHide: true,
    }).exited,
  sampleResources: false,
  screenAccess: {
    ask: openMicrophoneSettings,
    // Windows asks for neither the screen nor the hands.
    read: async () => ({
      accessibility: "done",
      microphone: await readMicrophoneOnWindows(),
      screen_recording: "done",
    }),
  },
  screenHelper: screenHelperOnWindows,
  sectionTitle: (id, title) => (id === "host" ? "Your computer" : title),
  // Bridges don't run on Windows (`bridges: false`): nothing asks it for a sign-in's paste.
  setTerminalEcho: () => undefined,
  setupPage: (page) => WINDOWS_PAGES.has(page),
  startVoice: () => Promise.resolve("running"),
  stopVoice: () => Promise.resolve(),
  supervise: (runWindows) => runWindows(),
  supervised: (host) => [
    ["archive"],
    ["gateway"],
    ["watch"],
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
  ],
  lifeExecutable: "life.exe",
  windows: true,
  words: (text) =>
    text.replaceAll("your Mac", "your computer").replaceAll("Mac", "Computer"),
};

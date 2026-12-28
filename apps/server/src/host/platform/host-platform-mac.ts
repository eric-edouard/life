import { dirname, join, resolve } from "node:path";

import type { LifeCommand } from "../../core/life-processes";
import { linesFrom } from "../../core/line-stream";
import { selfCommandOf } from "../../core/paths";
import { SYNAPSE_VERSION } from "../../core/pinned";
import { isMac, permissionsHelperPath } from "../../core/platform";
import { allowlistEnv, exec, execOk } from "../../core/proc";
import { keepAppsOpen } from "./archive-mac";
import { macCloudFolders } from "./backup-mac";
import {
  canRecognizeHere,
  isCapableHere,
  readComputerOnMac,
  readHostComputerOnMac,
} from "./computer-mac";
import type { HostPlatform, SetupRunner } from "./host-platform-contract";
import { MAC_JOBS } from "./launchd-mac";
import { readAccessNow, showAccessStepOnMac } from "./mac-access";
import { MAC_POWER } from "./power-mac";
import {
  CLIPBOARD_MAX_BYTES,
  parseClipboardReadOutput,
} from "./screen-clipboard";
import { readIsLocked } from "./unlock-mac";

const MAC_CLIPBOARD_ENV = ["HOME", "PATH", "TMPDIR", "USER"];
const MAC_CLIPBOARD_STDOUT_MAX_BYTES = 256 * 1024;

const SETUP_LINK = "life-setup";

/**
 * How a setup page opens (pure): in the Life.app this helper runs from, never whichever copy macOS picks for the link;
 * outside the app, by the link alone.
 */
export const openSetupOf = (
  page: string,
  helper: string | undefined,
  row?: string
) => {
  const app = helper?.match(/^(?<app>.+\.app)\/Contents\//u)?.groups?.["app"];
  const query =
    row !== undefined && row.length > 0
      ? `?row=${encodeURIComponent(row)}`
      : "";
  return [
    "open",
    ...(app === undefined ? [] : ["-a", app]),
    `${SETUP_LINK}://${page}${query}`,
  ];
};

/** Beside the permissions helper in Life.app; none outside it. */
const helperInApp = (name: string) => {
  const helper = permissionsHelperPath();
  return helper === undefined ? undefined : join(dirname(helper), name);
};

const BROWSER_URL = /^https:\/\/|^http:\/\/127\.0\.0\.1:\d+\//u;

const openInBrowserOnMac = async (url: string): Promise<boolean> => {
  if (!BROWSER_URL.test(url)) {
    return false;
  }
  const { code } = await exec(["open", url]);
  return code === 0;
};

const runHelperOnMac: SetupRunner = async (args, input, onLine, signal) => {
  if (signal?.aborted === true) {
    return { code: 1, error: "Cancelled." };
  }
  const child = Bun.spawn(selfCommandOf(args), {
    env: process.env,
    stderr: "pipe",
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
  });
  const aborted = { value: false };
  const onAbort = (): void => {
    aborted.value = true;
    child.kill();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (input !== undefined && child.stdin) {
      void child.stdin.write(input);
      await child.stdin.end();
    }
    let error = "";
    const errors = (async () => {
      for await (const line of linesFrom(child.stderr)) {
        if (line.trim()) {
          error = line;
        }
      }
    })();
    for await (const line of linesFrom(child.stdout)) {
      onLine(line);
    }
    await errors;
    const code = await child.exited;
    if (aborted.value) {
      return { code: code === 0 ? 1 : code, error: "Cancelled." };
    }
    return { code, ...(error ? { error } : {}) };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
};

export const MAC_HOST: HostPlatform = {
  asksFullDiskAccess: true,
  // launchd ends a job's programs with it, and nothing here runs them any other way.
  containChildren: () => false,
  bridgeFiles: {
    canReplaceRunning: true,
    exe: "",
    scripts: "bin",
    synapse: SYNAPSE_VERSION,
    // Life.app puts its own first on the PATH (`Helper.swift`).
    uv: "uv",
  },
  callListener: () => helperInApp("life-listen"),
  callsNotAllowed:
    "Life can't hear calls: Screen & System Audio Recording is off for Life in System Settings",
  canRecognizeHere,
  cloudFolders: macCloudFolders,
  computerWord: "Mac",
  defaultArgs: (args) => args,
  claudeSignIn: {
    checksProgram: false,
    installArgs: [
      "bash",
      "-c",
      "curl -fsSL https://claude.ai/install.sh | bash",
    ],
    isLoginDirNamed: false,
    isPageCaught: true,
    loginArgs: [],
    stdin: "ignore",
  },
  hearsDictation: true,
  keepsVoice: "launchd",
  localSpeechNeedsLanguages: false,
  importsRecordings: true,
  phoneNeedsReachableAddress: false,
  runsEmbedder: true,
  runsAdminCommands: true,
  signsInToSites: true,
  // A checkout on Linux takes this host too.
  unlocksFromPhone: isMac,
  watcherClearsParkedUpdate: isMac,
  isCapableHere,
  keepAppsOpen,
  launchd: MAC_JOBS,
  localVoiceLaunch: (make) => make(),
  openInBrowser: openInBrowserOnMac,
  openSetup: async (step) => {
    if (step.permission) {
      await execOk(
        openSetupOf("permissions", permissionsHelperPath(), step.permission)
      );
      return;
    }
    await execOk(openSetupOf(step.page, permissionsHelperPath()));
  },
  pairAddress: (read) => read(),
  power: MAC_POWER,
  readBackupPassword: async (command) => {
    const result = await exec(["sh", "-c", command]);
    return result.code === 0 ? result.stdout.trim() || undefined : undefined;
  },
  readClipboard: () => execOk(["pbpaste"]),
  readComputer: readComputerOnMac,
  readHostComputer: readHostComputerOnMac,
  readIsLocked,
  resources: (helpers) => resolve(helpers, "..", "Resources"),
  resticPlatform: "darwin",
  runChild: (binary, args, env) => {
    (process.execve as NonNullable<typeof process.execve>)(
      binary,
      [binary, ...args],
      env
    );
    return Promise.resolve(1);
  },
  runHelper: runHelperOnMac,
  readResources: undefined,
  screenAccess: {
    ask: async (check) => {
      const { statuses } = await readAccessNow();
      await showAccessStepOnMac(check, statuses[check] ?? "missing");
    },
    read: async () => {
      const {
        statuses: {
          accessibility = "missing",
          microphone = "missing",
          screen_recording = "missing",
        },
      } = await readAccessNow();
      return { accessibility, microphone, screen_recording };
    },
  },
  screenHelper: () => helperInApp("life-screen"),
  supportsPhoneScreen: true,
  screenClipboard: {
    read: async (command, timeoutMs) => {
      try {
        const child = Bun.spawn([...command, "clipboard-read"], {
          env: allowlistEnv(MAC_CLIPBOARD_ENV),
          killSignal: "SIGKILL",
          stderr: "ignore",
          stdin: "ignore",
          stdout: "pipe",
          timeout: timeoutMs,
          windowsHide: true,
        });
        const chunks: Uint8Array[] = [];
        let total = 0;
        for await (const chunk of child.stdout) {
          total += chunk.length;
          if (total > MAC_CLIPBOARD_STDOUT_MAX_BYTES) {
            child.kill("SIGKILL");
            return { kind: "too-large" };
          }
          chunks.push(chunk);
        }
        const code = await child.exited;
        return parseClipboardReadOutput({
          code,
          stdout: Buffer.concat(chunks).toString("utf8"),
        });
      } catch {
        return "failed";
      }
    },
    write: async (command, text, timeoutMs) => {
      if (text.length === 0) {
        return "empty";
      }
      if (Buffer.byteLength(text, "utf8") > CLIPBOARD_MAX_BYTES) {
        return "too-large";
      }
      try {
        const child = Bun.spawn([...command, "clipboard-write"], {
          env: allowlistEnv(MAC_CLIPBOARD_ENV),
          killSignal: "SIGKILL",
          stderr: "ignore",
          stdin: Buffer.from(text, "utf8"),
          stdout: "ignore",
          timeout: timeoutMs,
          windowsHide: true,
        });
        const code = await child.exited;
        if (code === 0) {
          return "ok";
        }
        return code === 2 ? "too-large" : "failed";
      } catch {
        return "failed";
      }
    },
  },
  unlockHelper: () => helperInApp("life-unlock"),
  sectionTitle: (_id, title) => title,
  setTerminalEcho: (isOn: boolean): void => {
    Bun.spawnSync(["stty", isOn ? "echo" : "-echo"], { stdin: "inherit" });
  },
  setupPage: () => true,
  startVoice: async (job, dir, args, ops) => {
    if (await MAC_JOBS.isKeptAs(job, dir, args, ops.loaded)) {
      return "running";
    }
    await ops.keep(job, dir, args);
    return "restarted";
  },
  stopVoice: (job, stop) => stop(job),
  supervise: () => Promise.resolve(2),
  supervised: (host) => [
    ["archive"],
    ["gateway"],
    ["watch"],
    ["chat-sync"],
    ...(host.callSound === true
      ? ([["call-sound"]] satisfies LifeCommand[])
      : []),
    ...(host.agentService ? ([["agent-service"]] satisfies LifeCommand[]) : []),
  ],
  bunExecutable: "bun",
  lifeExecutable: "life",
  supportsLocalMacPairing: true,
  windows: false,
  words: (text) => text,
};

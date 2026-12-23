import { mkdirSync } from "node:fs";

import { Command } from "commander";
import { z } from "zod";

import { SECOND } from "../../core/clock";
import { checkCodexHome, voiceCodexHome } from "../../core/codex-login";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { isMac } from "../../core/platform";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { ensureManagedCodex } from "../../models/runtime-auth";
import {
  confirmOwnerVoice,
  readOwnerVoiceClip,
} from "../../voice-server/teach-owner-voice";
import { readBackupTarget } from "../platform/backup-target";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import {
  hasVoiceJobs,
  passedWith,
  removeRetiredVoiceJob,
  VOICE_CHILDREN,
  voiceRun,
  voiceStart,
  voiceStatus,
  voiceStop,
} from "../processes/voice";
import { readVoiceRecognition } from "../processes/voice-recognition";
import {
  exportRecordings,
  RECORDINGS_OCCUPIED,
} from "../processes/voice-recordings-export";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import {
  readOwnerVoiceKnown,
  readOwnerVoiceStep,
} from "../setup/owner-voice-step";
import type { ExitSlot } from "./cli-output";
import {
  printJson,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";

const USAGE = `usage: life voice start [--refresh] | stop | status | backup-password | sign-in-chatgpt | owner-state | owner-turns <since> | owner-clip <jobId> <turnIndex> | owner-confirm <json> | export <folder> | import <folder> | run <${VOICE_CHILDREN.join("|")}>`;

/**
 * Whether `voice start --refresh` should ensure voice jobs are running: always when jobs already exist, and on a
 * capable Mac whose settings already enable local-only voice (`init` seeds this so pendant audio enters memory without
 * first visiting `langs`). Pure.
 */
export const shouldStartVoiceOnRefreshOf = (
  current: Pick<Settings, "sources" | "voice">,
  capable: boolean,
  windows: boolean,
  hasJobs: boolean
): boolean =>
  hasJobs ||
  (hostPlatformFor(windows).keepsVoice === "launchd" &&
    capable &&
    SOURCES.some(
      (d) => d.kind === "voice" && current.sources.includes(d.name)
    ) &&
    effectiveVoiceTranscriberOf(current.voice?.transcriber, capable) ===
      "local");

async function startCommand(refresh: boolean): Promise<number> {
  // Before the early return: a Mac may hold only the retired job.
  await removeRetiredVoiceJob();
  if (
    refresh &&
    !shouldStartVoiceOnRefreshOf(
      settings(),
      hostPlatform.isCapableHere(),
      hostPlatform.windows,
      hasVoiceJobs()
    )
  ) {
    console.log("voice: no jobs to refresh");
    return 0;
  }
  const states = await voiceStart();
  if (states.server === "running" || states.server === "restarted") {
    await reconcileVoiceSwitches(settings(), { tries: 5, waitMs: SECOND });
  }
  console.log(JSON.stringify(states, undefined, 2));
  return 0;
}

function isCompiledHelper(): boolean {
  if (IS_COMPILED_HELPER) {
    return true;
  }
  console.error(
    "voice runs from Life.app's helper only: its programs are in the app"
  );
  return false;
}

const EXIT_FAILED = 1;
type FailedExit = typeof EXIT_FAILED;

const writeStderr = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

/**
 * Ensures Life's managed Codex binary first, then becomes `codex login` in the browser so Life.app's Cancel stops it;
 * uses voice's own `CODEX_HOME` login directory.
 */
const signInVoiceChatgpt = async ({
  codexHome = voiceCodexHome(),
  ensureCodex = ensureManagedCodex,
  execve = process.execve,
  mkdir = mkdirSync,
  onError = writeStderr,
}: {
  codexHome?: string;
  ensureCodex?: () => Promise<string>;
  execve?: (path: string, args: string[], env: Record<string, string>) => void;
  mkdir?: typeof mkdirSync;
  onError?: (message: string) => void;
} = {}): Promise<FailedExit> => {
  const codex = await ensureCodex().then(
    (path: string): string => {
      const trimmed = path.trim();
      if (!trimmed) {
        onError("Managed Codex binary path is unavailable.");
      }
      return trimmed;
    },
    (error: unknown): string => {
      onError(error instanceof Error ? error.message : String(error));
      return "";
    }
  );
  if (!codex) {
    return EXIT_FAILED;
  }
  mkdir(codexHome, { mode: 0o700, recursive: true });
  if (isMac) checkCodexHome(codexHome);
  if (!execve) {
    onError("process.execve is unavailable on this platform.");
    return EXIT_FAILED;
  }
  execve(
    codex,
    [codex, "login"],
    passedWith(Object.fromEntries([["CODEX_HOME", codexHome]]))
  );
  return EXIT_FAILED;
};

const VOICE_ACTIONS: readonly [
  string,
  string,
  (...args: never[]) => number | Promise<number>,
][] = [
  [
    "stop",
    "Stop voice launchd jobs",
    async (): Promise<number> => {
      await voiceStop();
      return 0;
    },
  ],
  [
    "status",
    "Show voice status JSON",
    async (): Promise<number> => {
      const [status, recognition] = await Promise.all([
        voiceStatus(),
        // Secrets others can read stop it, as they stop voice: the status line says so.
        readVoiceRecognition().catch(() => null),
      ]);
      console.log(JSON.stringify({ ...status, recognition }));
      return 0;
    },
  ],
  [
    "backup-password",
    "Print the backup password for Life.app",
    async (): Promise<0 | 1> => {
      const target = await readBackupTarget();
      if (!target) {
        console.error("no backup set: bun life backup start <folder>");
        return 1;
      }
      console.log(target.password);
      return 0;
    },
  ],
  [
    "sign-in-chatgpt",
    "Run codex login in the browser",
    (): Promise<FailedExit> => signInVoiceChatgpt(),
  ],
];

const OwnerTurn = z.strictObject({
  end: z.number().min(0),
  jobId: z.uuid(),
  start: z.number().min(0),
  turnIndex: z.int().min(0),
});

/** Teaching the owner's voice, for both setups: each prints JSON, or why it could not on stderr with exit 2. */
const OWNER_VOICE_ACTIONS: readonly [
  string,
  string,
  (...args: string[]) => Promise<unknown>,
][] = [
  ["owner-state", "Whether Life knows the owner's voice", readOwnerVoiceKnown],
  [
    "owner-turns <since>",
    "What was heard since an instant that could teach the owner's voice, and what the step says",
    (since = "") =>
      readOwnerVoiceStep(
        Date.parse(z.iso.datetime({ offset: true }).parse(since))
      ),
  ],
  [
    "owner-clip <jobId> <turnIndex>",
    "The clip of one offered turn, a WAV in base64",
    (jobId = "", turnIndex = "") =>
      readOwnerVoiceClip(
        z.uuid().parse(jobId),
        z.coerce.number().int().min(0).parse(turnIndex)
      ),
  ],
  [
    "owner-confirm <json>",
    "Save an offered turn as the owner's voice, on his word",
    (raw = "") => confirmOwnerVoice(OwnerTurn.parse(JSON.parse(raw))),
  ],
];

export function buildVoiceCommand(slot: ExitSlot): Command {
  const cmd = new Command("voice").description(
    "Voice processes, keys and recordings for Life.app"
  );
  const run = (fn: (...args: never[]) => number | Promise<number>) =>
    setExit(slot, (...args: never[]) => (isCompiledHelper() ? fn(...args) : 2));
  const add = (
    spec: string,
    desc: string,
    fn: (...args: never[]) => number | Promise<number>
  ) => cmd.command(spec).description(desc).action(run(fn));

  cmd
    .command("start")
    .description("Start voice launchd jobs")
    .option("--refresh", "refresh plists and restart")
    .action(
      run((o: { refresh?: boolean }): Promise<number> =>
        startCommand(Boolean(o.refresh))
      )
    );
  for (const [spec, description, action] of VOICE_ACTIONS) {
    add(spec, description, action);
  }

  for (const [spec, description, action] of OWNER_VOICE_ACTIONS) {
    cmd
      .command(spec)
      .description(description)
      .action(
        setExit(slot, (...args: string[]) =>
          refusingCommand(async () => printJson(await action(...args)))
        )
      );
  }

  for (const verb of ["export", "import"] as const) {
    add(
      `${verb} <path>`,
      `${verb} voice recordings archive`,
      async (path: string): Promise<number> => {
        const r = await exportRecordings(verb, path);
        console.log(r.line);
        if (r.occupied === true) {
          return RECORDINGS_OCCUPIED;
        }
        return r.ok ? 0 : 1;
      }
    );
  }
  add(
    "run <child>",
    "Run one voice launchd child process",
    async (child: string): Promise<number> => {
      const name = VOICE_CHILDREN.find((candidate) => candidate === child);
      if (!name) {
        console.error(USAGE);
        return 2;
      }
      const result = await voiceRun(name);
      if (result.state === "refused") {
        console.error(`voice ${child}: ${result.reason}`);
        return 1;
      }
      return result.code;
    }
  )
    .option("--build <hash>", "launchd's plist stamp: the Life build")
    .option("--launch <digest>", "launchd's plist stamp: what it runs with");
  return cmd;
}

export function voiceCommand(args: string[]): Promise<number> {
  return runCommander(buildVoiceCommand, args);
}

export { signInVoiceChatgpt };

import { Command } from "commander";
import { z } from "zod";

import { SECOND } from "../../core/clock";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import {
  confirmOwnerVoice,
  readOwnerVoiceClip,
} from "../../voice-server/teach-owner-voice";
import { checkHostTakeover, isMoveParked } from "../backups/move-lease";
import { stopBridges } from "../bridges/bridges";
import { readBackupTarget } from "../platform/backup-target";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { nonHostRole } from "../platform/host-role";
import {
  hasVoiceJobs,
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

const USAGE = `usage: life voice start [--refresh] | stop | status | backup-password | owner-state | owner-turns <since> | owner-clip <jobId> <turnIndex> | owner-confirm <json> | export <folder> | import <folder> | run <${VOICE_CHILDREN.join("|")}>`;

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

export async function startCommand(refresh: boolean): Promise<number> {
  // Before the early return: a Mac may hold only the retired job.
  await removeRetiredVoiceJob();
  const isParked = checkHostTakeover().stopped || isMoveParked();
  if (isParked || nonHostRole() !== undefined) {
    if (hasVoiceJobs()) {
      await voiceStop();
    }
    if (isParked || nonHostRole() === "parked") {
      await stopBridges().catch((e: unknown) => {
        log("run.error", { ...errorOf(e), step: "voice.takeover" });
      });
    }
    process.stdout.write("voice: parked for move\n");
    return 0;
  }
  if (
    refresh &&
    !shouldStartVoiceOnRefreshOf(
      settings(),
      hostPlatform.isCapableHere(),
      hostPlatform.windows,
      hasVoiceJobs()
    )
  ) {
    process.stdout.write("voice: no jobs to refresh\n");
    return 0;
  }
  const states = await voiceStart();
  if (states.server === "running" || states.server === "restarted") {
    await reconcileVoiceSwitches(settings(), { tries: 5, waitMs: SECOND });
  }
  process.stdout.write(`${JSON.stringify(states, undefined, 2)}\n`);
  return 0;
}

function isCompiledHelper(): boolean {
  if (IS_COMPILED_HELPER) {
    return true;
  }
  process.stderr.write(
    "voice runs from Life.app's helper only: its programs are in the app\n"
  );
  return false;
}

const VOICE_ACTIONS: readonly [
  string,
  string,
  () => number | Promise<number>,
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
      process.stdout.write(`${JSON.stringify({ ...status, recognition })}\n`);
      return 0;
    },
  ],
  [
    "backup-password",
    "Print the backup password for Life.app",
    async (): Promise<0 | 1> => {
      const target = await readBackupTarget();
      if (!target) {
        process.stderr.write("no backup set: bun life backup start <folder>\n");
        return 1;
      }
      process.stdout.write(`${target.password}\n`);
      return 0;
    },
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
  const run = <A extends readonly unknown[]>(
    fn: (...args: A) => number | Promise<number>
  ) => setExit(slot, (...args: A) => (isCompiledHelper() ? fn(...args) : 2));
  const add = <A extends readonly unknown[]>(
    spec: string,
    desc: string,
    fn: (...args: A) => number | Promise<number>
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
        process.stdout.write(`${r.line}\n`);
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
        process.stderr.write(`${USAGE}\n`);
        return 2;
      }
      const result = await voiceRun(name);
      if (result.state === "refused") {
        process.stderr.write(`voice ${child}: ${result.reason}\n`);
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

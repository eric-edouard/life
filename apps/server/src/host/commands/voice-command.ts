import { mkdirSync } from "node:fs";
import { Command } from "commander";
import { SECOND } from "../../core/clock";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { settings } from "../../core/settings";
import { readBackupTarget } from "../backups/backup";
import {
  CODEX_HOME,
  exportRecordings,
  hasVoiceJobs,
  OWNER_KEYS,
  passedWith,
  setVoiceKey,
  VOICE_CHILDREN,
  voicePathsHere,
  voiceRun,
  voiceStart,
  voiceStatus,
  voiceStop,
} from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import type { ExitSlot } from "./cli-output";
import { runCommander, setExit } from "./cli-output";

const USAGE = `usage: life voice start [--refresh] | stop | status | key <${OWNER_KEYS.join("|")}> (value on stdin) | backup-password | sign-in-chatgpt | export <folder> | import <folder> | run <${VOICE_CHILDREN.join("|")}>`;

async function startCommand(refresh: boolean): Promise<number> {
  if (refresh && !hasVoiceJobs()) {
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
      console.log(JSON.stringify(await voiceStatus()));
      return 0;
    },
  ],
  [
    "key <name>",
    "Read an owner voice API key from stdin",
    async (name: string): Promise<0 | 2> => {
      if (!OWNER_KEYS.includes(name)) {
        console.error(USAGE);
        return 2;
      }
      setVoiceKey(name, await Bun.stdin.text());
      await voiceStart();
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
    (): number => {
      // Becomes `codex login` in the browser, so Life.app's Cancel stops it; the helper reads the login on every call.
      const { codex } = voicePathsHere();
      mkdirSync(CODEX_HOME, { mode: 0o700, recursive: true });
      (process.execve as NonNullable<typeof process.execve>)(
        codex,
        [codex, "login"],
        passedWith({ CODEX_HOME })
      );
      return 1;
    },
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
      run(
        (o: { refresh?: boolean }): Promise<number> =>
          startCommand(Boolean(o.refresh))
      )
    );
  for (const [spec, description, action] of VOICE_ACTIONS) {
    add(spec, description, action);
  }

  for (const verb of ["export", "import"] as const) {
    add(
      `${verb} <path>`,
      `${verb} voice recordings archive`,
      async (path: string): Promise<0 | 1> => {
        const r = await exportRecordings(verb, path);
        console.log(r.line);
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

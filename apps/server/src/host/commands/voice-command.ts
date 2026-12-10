import { Command } from "commander";

import { readBackupTarget } from "../backups/backup";
import type { VoiceChild } from "../processes/voice";
import {
  exportRecordings,
  OWNER_KEYS,
  requireCompiledHelper,
  setVoiceKey,
  signInVoiceChatgpt,
  startVoice,
  VOICE_CHILDREN,
  voiceRun,
  voiceStart,
  voiceStatus,
  voiceStop,
} from "../processes/voice";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";

const USAGE = `usage: life voice start [--refresh] | stop | status | key <${OWNER_KEYS.join("|")}> (value on stdin) | backup-password | sign-in-chatgpt | export <folder> | import <folder> | run <${VOICE_CHILDREN.join("|")}>`;

/** Builds `bun life voice` (`start|stop|status|key|backup-password|sign-in-chatgpt|export|import|run`). Zero options on `voice` itself. */
export function buildVoiceCommand(slot: ExitSlot): Command {
  const cmd = new Command("voice").description(
    "Voice processes, keys and recordings for Life.app"
  );
  const run = (
    fn: (...args: never[]) => number | Promise<number>
  ): ReturnType<typeof setExit> =>
    setExit(slot, (...args: never[]) =>
      requireCompiledHelper() ? fn(...args) : 2
    );
  const add = (
    spec: string,
    desc: string,
    fn: (...args: never[]) => number | Promise<number>
  ) => cmd.command(spec).description(desc).action(run(fn));

  cmd
    .command("start")
    .description("Start voice launchd jobs")
    .option("--refresh", "refresh plists and restart")
    .action(run((o: { refresh?: boolean }) => startVoice(Boolean(o.refresh))));
  add("stop", "Stop voice launchd jobs", async () => {
    await voiceStop();
    return 0;
  });
  add("status", "Show voice status JSON", async () => {
    console.log(JSON.stringify(await voiceStatus()));
    return 0;
  });
  add(
    "key <name>",
    "Read an owner voice API key from stdin",
    async (name: string) => {
      if (!OWNER_KEYS.includes(name)) {
        console.error(USAGE);
        return 2;
      }
      setVoiceKey(name, await Bun.stdin.text());
      await voiceStart();
      return 0;
    }
  );
  add("backup-password", "Print the backup password for Life.app", async () => {
    const target = await readBackupTarget();
    if (!target) {
      console.error("no backup set: bun life backup start <folder>");
      return 1;
    }
    console.log(target.password);
    return 0;
  });
  add("sign-in-chatgpt", "Run codex login in the browser", signInVoiceChatgpt);
  for (const verb of ["export", "import"] as const) {
    add(
      `${verb} <path>`,
      `${verb} voice recordings archive`,
      async (path: string) => {
        const r = await exportRecordings(verb, path);
        console.log(r.line);
        return r.ok ? 0 : 1;
      }
    );
  }
  add("run <child>", "Run one voice launchd child process", (child: string) => {
    if (!VOICE_CHILDREN.includes(child as VoiceChild)) {
      console.error(USAGE);
      return 2;
    }
    return voiceRun(child as VoiceChild);
  });
  return cmd;
}

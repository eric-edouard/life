import { Command } from "commander";

import { hold } from "../../core/lock";
import { runCallSound } from "../processes/call-sound";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

/** Builds the `call-sound` command: the host's process that keeps the calls heard on this computer. */
export function buildCallSoundCommand(slot: ExitSlot): Command {
  const cmd = new Command("call-sound");
  addSub(
    cmd,
    "run",
    slot,
    async () => {
      await hold("call-sound");
      await runCallSound();
      return 0;
    },
    { cmd: { hidden: true, isDefault: true } }
  );
  return cmd;
}

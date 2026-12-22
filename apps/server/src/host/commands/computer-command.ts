import { Command } from "commander";
import { z } from "zod";

import { readComputer, setupLanguageModeOf } from "../platform/computer";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";
/** Builds `bun life computer` (`[--languages <json> --capable <true|false>]`). */
export function buildComputerCommand(slot: ExitSlot): Command {
  return new Command("computer")
    .description("What this computer is, as JSON for setup")
    .option("--languages <json>", "JSON array of setup language names")
    .option("--capable <bool>", "whether the computer supports local speech")
    .action(
      setExit(
        slot,
        async (
          opts: { capable?: string; languages?: string },
          cmd: Command
        ) => {
          if (opts.languages === undefined && opts.capable === undefined) {
            console.log(JSON.stringify(await readComputer()));
            return 0;
          }
          if (
            opts.languages !== undefined &&
            (opts.capable === "true" || opts.capable === "false")
          ) {
            const names = z.array(z.string()).parse(JSON.parse(opts.languages));
            console.log(
              JSON.stringify(
                setupLanguageModeOf(names, opts.capable === "true")
              )
            );
            return 0;
          }
          cmd.outputHelp({ error: true });
          return 2;
        }
      )
    );
}

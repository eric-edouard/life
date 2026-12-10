import { existsSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { hold } from "../../core/lock";
import { ARCHIVED } from "../../memory/units/sources";
import { printDeleted, runArchive } from "../processes/archive";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
/** Builds `bun life archive` (`[--once] | deleted [days] | whatsapp <folder>`). Zero options on `archive` itself. */
export function buildArchiveCommand(slot: ExitSlot): Command {
  const cmd = new Command("archive");
  addSub(
    cmd,
    "run",
    slot,
    (opts: { once?: boolean }) => runArchive(Boolean(opts.once)),
    { cmd: { hidden: true, isDefault: true }, options: ["--once"] }
  );
  addSub(cmd, "deleted [days]", slot, (days = "7") => {
    printDeleted(Number(days));
    return 0;
  });
  for (const fullSource of ARCHIVED) {
    const { copyFull, fullStoreFile } = fullSource.store;
    if (!copyFull) {
      continue;
    }
    addSub(cmd, `${fullSource.name} <folder>`, slot, async (folder: string) => {
      if (fullStoreFile && !existsSync(join(folder, fullStoreFile))) {
        console.error(
          `usage: bun life archive ${fullSource.name} <folder containing ${fullStoreFile}>`
        );
        return 2;
      }
      await hold("archive");
      console.log(
        `${copyFull(folder).messages} new ${fullSource.label} message versions`
      );
      return 0;
    });
  }
  return cmd;
}

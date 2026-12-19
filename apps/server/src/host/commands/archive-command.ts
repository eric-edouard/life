import { existsSync } from "node:fs";
import { join } from "node:path";

import { Command } from "commander";

import { clock, DAY } from "../../core/clock";
import { hold } from "../../core/lock";
import { ARCHIVED } from "../../memory/units/sources";
import { ARCHIVE } from "../../sources/archive/archived";
import { deletedIn, runArchive } from "../processes/archive";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

function printDeleted(days: number): void {
  const since = new Date(clock().getTime() - days * DAY).toISOString();
  const rows = ARCHIVED.flatMap(({ name, store }) =>
    store.deleted ? deletedIn(name, since, store.deleted.media) : []
  ).sort((a, b) => a.at.localeCompare(b.at));
  for (const r of rows) {
    const media = r.media ? ` [${join(ARCHIVE, "media", r.media)}]` : "";
    console.log(
      `${r.at}  ${r.chatName ?? "?"}${r.senderName ? ` · ${r.senderName}` : ""}: ${r.text.replaceAll("\n", " ")}${media}`
    );
  }
}

export function buildArchiveCommand(slot: ExitSlot): Command {
  const cmd = new Command("archive");
  addSub(
    cmd,
    "run",
    slot,
    async (opts: { once?: boolean }) => {
      const result = await runArchive(Boolean(opts.once));
      if (result.state === "restarting") {
        console.log(`${clock().toISOString()} new code or sources: restarting`);
      }
      return 0;
    },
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

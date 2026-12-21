import { join } from "node:path";

import { Command } from "commander";

import { clock, DAY } from "../../core/clock";
import { ARCHIVED, enabledSources } from "../../memory/units/sources";
import { ARCHIVE } from "../../sources/archive/archived";
import { whatsappHistory } from "../../sources/whatsapp/whatsapp-history";
import { deletedIn, runArchive } from "../processes/archive";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson } from "./cli-output";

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
  addSub(cmd, "whatsapp-history <action>", slot, (action: string) => {
    if (action !== "start" && action !== "status") return 2;
    if (!enabledSources().some((s) => s.name === "whatsapp" && s.bridge)) {
      return printJson({ phase: "disconnected", added: 0 });
    }
    return printJson(whatsappHistory(action));
  });
  addSub(cmd, "deleted [days]", slot, (days = "7") => {
    printDeleted(Number(days));
    return 0;
  });
  return cmd;
}

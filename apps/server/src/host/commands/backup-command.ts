import { Command } from "commander";

import {
  backup,
  cloudFoldersOf,
  isBackupReady,
  readUnsavedKey,
  saidKeySaved,
  startBackup,
} from "../backups/backup";
import { mustSetupShowKey } from "../backups/setup-key-page";
import { stopWaitingForPairing } from "../platform/backup-target";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand } from "./cli-output";

const printKey = (keyOf: () => string) =>
  refusingCommand(() => {
    console.log(keyOf());
    return 0;
  });

export const buildBackupCommand = (slot: ExitSlot): Command => {
  const cmd = new Command("backup");
  addSub(
    cmd,
    "run",
    slot,
    async () => {
      const result = await backup();
      if (result.state !== "off") {
        console.error(result.at, result.error ?? "ok");
      }
      return Number(result.state === "failed");
    },
    {
      cmd: { hidden: true, isDefault: true },
    }
  );
  // Prints the key for him to save, or an empty line when a phone keeps it.
  addSub(
    cmd,
    "start <folder>",
    slot,
    (folder: string, options: { untilPaired?: true }) =>
      printKey(() => {
        const key = startBackup(folder, "terminal", options.untilPaired);
        return mustSetupShowKey() ? key : "";
      }),
    {
      // Setup pairs a phone next, which keeps the key.
      options: ["--until-paired"],
    }
  );
  // Setup's window on this computer alone: refused to agents (`OWNER_WRITES`), and no connector tool reaches them.
  addSub(cmd, "unsaved-key", slot, () =>
    printKey(() => {
      // Asked for while it waits for a phone: he left pairing for later, and setup shows it from now on.
      stopWaitingForPairing();
      return readUnsavedKey();
    })
  );
  addSub(cmd, "key-saved", slot, () => {
    saidKeySaved();
    return 0;
  });
  addSub(cmd, "folders", slot, () => {
    console.log(JSON.stringify(cloudFoldersOf()));
    return 0;
  });
  addSub(cmd, "check", slot, async () => {
    console.log(JSON.stringify({ ready: await isBackupReady() }));
    return 0;
  });
  return cmd;
};

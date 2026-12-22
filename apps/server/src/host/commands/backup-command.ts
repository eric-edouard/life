import { Command } from "commander";

import {
  backup,
  cloudFoldersOf,
  isBackupReady,
  readUnsavedKey,
  saidKeySaved,
  startBackup,
} from "../backups/backup";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand } from "./cli-output";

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
  addSub(cmd, "start <folder>", slot, (folder: string) =>
    refusingCommand(() => {
      console.log(startBackup(folder));
      return 0;
    })
  );
  // Setup's window on this computer alone: refused to agents (`OWNER_WRITES`), and no connector tool reaches them.
  addSub(cmd, "unsaved-key", slot, () =>
    refusingCommand(() => {
      console.log(readUnsavedKey());
      return 0;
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

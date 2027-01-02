import { describe, expect, test as it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import * as backups from "../backups/backup";
import { mustSetupShowKey } from "../setup/setup-key-page";
import { buildBackupCommand } from "./backup-command";
import { runCommander } from "./cli-output";

describe("commands backup-command", (): void => {
  it("host-backup-command-protocol: stderr preserves time then status, and paused backup stays quiet", async (): Promise<void> => {
    const run = spyOn(backups, "backup");
    const output = spyOn(process.stderr, "write").mockReturnValue(true);
    const at = "2026-12-10T03:00:00.000Z";
    try {
      run.mockResolvedValue({ state: "off" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(0);
      expect(output).not.toHaveBeenCalled();
      run.mockResolvedValue({ at, state: "ok" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(0);
      expect(output.mock.calls).toStrictEqual([[`${at} ok\n`]]);
      run.mockResolvedValue({ at, error: "staging: failed", state: "failed" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(1);
      expect(output.mock.calls.at(-1)).toStrictEqual([
        `${at} staging: failed\n`,
      ]);
    } finally {
      run.mockRestore();
      output.mockRestore();
    }
  });

  it("backup start --until-paired prints no key, and asking for it makes setup show it from then on", async (): Promise<void> => {
    const before = settings().backup;
    const folder = mkdtempSync(join(tmpdir(), "life-backup-command-"));
    const output = spyOn(process.stdout, "write").mockReturnValue(true);
    setSettings({ backup: null });
    const run = async (...args: string[]) => {
      expect(await runCommander(buildBackupCommand, args)).toBe(0);
      return String(output.mock.calls.at(-1)?.[0]).replace(/\n$/u, "");
    };
    try {
      expect(await run("start", folder, "--until-paired")).toBe("");
      expect(mustSetupShowKey()).toBe(false);
      expect(await run("unsaved-key")).toHaveLength(43);
      expect(mustSetupShowKey()).toBe(true);
    } finally {
      output.mockRestore();
      backups.saidKeySaved();
      rmSync(SECRETS.backupKey, { force: true });
      rmSync(folder, { force: true, recursive: true });
      setSettings({ backup: before ?? null });
    }
  });
});

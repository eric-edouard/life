import { describe, expect, test as it, spyOn } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: test the real adapter with deterministic domain outcomes
import * as backups from "../backups/backup";
import { buildBackupCommand } from "./backup-command";
import { runCommander } from "./cli-output";

describe("commands backup-command", (): void => {
  it("host-backup-command-protocol: stderr preserves time then status, and paused backup stays quiet", async (): Promise<void> => {
    const run = spyOn(backups, "backup");
    const output = spyOn(console, "error").mockImplementation(() => undefined);
    const at = "2026-12-10T03:00:00.000Z";
    try {
      run.mockResolvedValue({ state: "off" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(0);
      expect(output).not.toHaveBeenCalled();
      run.mockResolvedValue({ at, state: "ok" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(0);
      expect(output.mock.calls).toStrictEqual([[at, "ok"]]);
      run.mockResolvedValue({ at, error: "staging: failed", state: "failed" });
      expect(await runCommander(buildBackupCommand, ["run"])).toBe(1);
      expect(output.mock.calls.at(-1)).toStrictEqual([at, "staging: failed"]);
    } finally {
      run.mockRestore();
      output.mockRestore();
    }
  });
});

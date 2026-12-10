import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a frozen copy runs no desk: its deadlines would never come", () => {
  const dir = mkdtempSync(join(tmpdir(), "frozen-desk-"));
  mkdirSync(join(dir, "state"));
  writeFileSync(join(dir, "state", "settings.json"), '{"desk":{}}');
  const r = Bun.spawnSync(
    [
      "bun",
      "-e",
      'require("../../core/platform"); require("../../host/commands/cli-output").runCommander((slot) => require("../../host/commands/desk-command").buildDeskCommand(slot, {run: require("../desk-helper").runDeskDaemon, reportLine: require("../desk-helper").postDeskReportLine}), []).then((c) => process.exit(c))',
    ],
    {
      cwd: import.meta.dir,
      // Out of test mode, where the data folder is always a test copy.
      env: {
        ...process.env,
        LIFE_MACHINE_DIR: join(dir, "machine"),
        LIFE_NOW: "2026-03-01T09:30:00.000Z",
        LIFE_OWNER_DATA_DIR: join(dir, "life"),
        LIFE_STATE_DIR: join(dir, "state"),
        NODE_ENV: "",
      },
    }
  );
  rmSync(dir, { force: true, recursive: true });
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("a frozen copy runs no desk");
});

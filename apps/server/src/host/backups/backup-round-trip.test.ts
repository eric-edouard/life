import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readJson } from "../../core/files";
import { selfCommandOf } from "../../core/paths";
import { exec } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { backup, readBackup, startBackup } from "./backup";
import { linesIn } from "./export";
import { restore } from "./restore";

// A backup's whole way, with the real restic, on this computer's own paths (Windows' drive letters included): setup's
// `backup start`, the nightly's snapshot, then the restore `use/backup.md` gives him: `restic restore` and an import
// into a new install. Synthetic data only (`bun test`'s own copy). Runs where restic is on the PATH: the Windows job puts
// the packaged one there.

const temp = (name: string) => mkdtempSync(join(tmpdir(), `life-${name}-`));

/** The export inside a restored snapshot: restic puts it back at its original path, under `target`. */
const restoredExportIn = (target: string) => {
  const manifest = readdirSync(target, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name))
    .find((path) => path.endsWith("manifest.json"));
  if (!manifest) {
    throw new Error("no export in the restored snapshot");
  }
  return dirname(manifest);
};

test.skipIf(!Bun.which("restic"))(
  "a backup restic snapshotted comes back whole into a new install",
  async () => {
    const before = settings().backup;
    setSettings({ backup: null });
    const folder = temp("cloud");
    const staging = join(temp("staging"), "backup-staging");
    const target = temp("restored");
    const newInstall = temp("to");
    try {
      startBackup(folder);
      expect(await backup({ staging })).toMatchObject({ state: "ok" });
      const env = {
        ...process.env,
        RESTIC_PASSWORD_FILE: SECRETS.backupKey,
        RESTIC_REPOSITORY: join(folder, "Life backup", "restic"),
      };
      const list = () =>
        exec(
          [
            "restic",
            "snapshots",
            "--json",
            "--host",
            "life",
            "--tag",
            "daily,life,complete",
          ],
          { env, timeout: 120_000 }
        );
      const listed = await list();
      expect(listed).toMatchObject({ code: 0 });
      const snapshots = JSON.parse(listed.stdout) as { id: string }[];
      expect(snapshots.length).toBe(1);
      expect(readBackup()).toMatchObject({
        snapshot: snapshots[0]?.id.slice(0, 8),
        verifiedSnapshot: snapshots[0]?.id,
      });
      const restored = await exec(
        ["restic", "restore", String(snapshots[0]?.id), "--target", target],
        { env, timeout: 120_000 }
      );
      expect(restored).toMatchObject({ code: 0 });
      const to = {
        archive: join(newInstall, "archive"),
        data: join(newInstall, "data"),
        state: join(newInstall, "state"),
      };
      const r = await restore(restoredExportIn(target), to);
      expect(r.files).toBeGreaterThan(0);
      const lines = linesIn(join(staging, "data"));
      expect(Object.keys(lines).length).toBeGreaterThan(0);
      expect(linesIn(to.data)).toEqual(lines);
      // The recovery key lives outside the export. Supply it to the restored install.
      copyFileSync(SECRETS.backupKey, join(to.state, "backup.key"));
      const next = await exec(selfCommandOf(["backup"]), {
        env: {
          ...process.env,
          HOME: newInstall,
          USERPROFILE: newInstall,
          LIFE_MACHINE_DIR: join(newInstall, "machine"),
          LIFE_OWNER_DATA_DIR: to.data,
          LIFE_STATE_DIR: to.state,
          NODE_ENV: "",
        },
        timeout: 120_000,
      });
      expect(next.code).toBe(0);
      const after = await list();
      expect(after.code).toBe(0);
      const status = readJson<{ verifiedSnapshot: string }>(
        join(to.state, "backup.json")
      );
      expect(status?.verifiedSnapshot).toBeString();
      expect(status?.verifiedSnapshot).not.toBe(snapshots[0]?.id);
      expect(JSON.parse(after.stdout)).toContainEqual(
        expect.objectContaining({ id: status?.verifiedSnapshot })
      );
    } finally {
      rmSync(SECRETS.backupKey, { force: true });
      setSettings({ backup: before ?? null });
      for (const dir of [folder, dirname(staging), target, newInstall]) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  },
  300_000
);

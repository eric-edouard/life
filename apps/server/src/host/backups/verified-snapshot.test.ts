import { Database } from "bun:sqlite";
import { describe, expect, it, setSystemTime } from "bun:test";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { sha256Of } from "../../core/hash";
import { exec } from "../../core/proc";
import { setSettings, settings } from "../../core/settings";
import { readBackup } from "../health/backup-status";
import { BACKUP_STAGING, backup } from "./backup";
import type { Manifest } from "./export";
import { rowsIn, stage } from "./export";
import { restore } from "./restore";

const RESTIC = Bun.which("restic") ?? "/opt/homebrew/bin/restic";

const run: typeof exec = (args, options) =>
  exec(args[0] === "restic" ? [RESTIC, ...args.slice(1)] : args, options);

const writeSyntheticArchive = (archive: string): void => {
  const db = new Database(join(archive, "whatsapp.sqlite"));
  db.run("create table messages (id text)");
  db.run("insert into messages values ('made-up-1')");
  db.close();
};
const resticFixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "life-restic-restore-"));
  const archive = join(root, "archive");
  await mkdir(archive);
  writeSyntheticArchive(archive);
  const staging = join(root, "staging");
  await cp(
    new URL("../../test-data/restic-empty", import.meta.url),
    join(root, "repo"),
    { recursive: true }
  );
  await Promise.all(
    ["data", "index", "locks", "snapshots"].map((dir) =>
      mkdir(join(root, "repo", dir), { recursive: true })
    )
  );
  await Promise.all(
    Array.from({ length: 256 }, (_, n) =>
      mkdir(join(root, "repo", "data", n.toString(16).padStart(2, "0")))
    )
  );

  return { root, archive, staging };
};

describe("encrypted backup", (): void => {
  it("host-restic-restore-copy, host-backup-real-restic-restore: encrypted verified snapshot restores and production restore checks the copy", async (): Promise<void> => {
    const { root, archive, staging } = await resticFixture();
    const before = settings().backup;
    setSettings({
      backup: {
        password: "printf made-up-restore-password",
        repository: join(root, "repo"),
      },
    });
    try {
      // Exercise a normal daily snapshot. backup-results tests the Sunday prune separately.
      setSystemTime(new Date("2026-10-27T12:00:00Z"));
      const result = await backup({
        exec: run,
        stage: (path, _archive, previous) => stage(path, archive, previous),
        staging,
      });
      expect(result).toMatchObject({ state: "ok" });
      expect(readBackup()?.verifiedSnapshot).toBeTruthy();
      const restored = join(root, "restored");
      const output = await run(
        ["restic", "restore", "latest", "--target", restored],
        {
          env: {
            ...process.env,
            RESTIC_PASSWORD: "made-up-restore-password",
            RESTIC_REPOSITORY: join(root, "repo"),
          },
        }
      );
      expect(output.code).toBe(0);
      const copy = join(restored, staging);
      const manifest = readJson<Manifest>(join(copy, "manifest.json"));
      if (manifest === undefined) {
        throw new Error("Expected manifest.json");
      }
      expect(
        await Promise.all(
          manifest.files.map(
            async (file): Promise<boolean> =>
              (await sha256Of(join(copy, file.path))) === file.sha256
          )
        )
      ).not.toContain(false);
      const to = {
        archive: join(root, "new-archive"),
        data: join(root, "new-data"),
        state: join(root, "new-state"),
      };
      const imported = await restore(copy, to);
      expect(imported.files).toBe(manifest.files.length);
      expect(rowsIn(join(to.archive, "whatsapp.sqlite"))).toStrictEqual({
        messages: 1,
      });
    } finally {
      setSystemTime();
      setSettings({ backup: before ?? null });
      await rm(root, { force: true, recursive: true });
      await rm(BACKUP_STAGING, { force: true, recursive: true });
    }
  });
});

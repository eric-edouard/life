import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Of } from "../../core/hash";
import { exec } from "../../core/proc";
import { setSettings, settings } from "../../core/settings";
import { BACKUP_STAGING, backup, readBackup } from "./backup";
import { type Manifest, rowsIn, stage } from "./export";
import { restore } from "./restore";

test("host-restic-restore-copy, host-backup-real-restic-restore: encrypted verified snapshot restores and production restore checks the copy", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-restic-restore-"));
  const archive = join(root, "archive");
  mkdirSync(archive);
  const db = new Database(join(archive, "whatsapp.sqlite"));
  db.run("create table messages (id text)");
  db.run("insert into messages values ('made-up-1')");
  db.close();
  const staging = join(root, "staging");
  cpSync(
    new URL("../../test-data/restic-empty", import.meta.url),
    join(root, "repo"),
    { recursive: true }
  );
  for (const dir of ["data", "index", "locks", "snapshots"]) {
    mkdirSync(join(root, "repo", dir), { recursive: true });
  }
  for (let n = 0; n < 256; n += 1) {
    mkdirSync(join(root, "repo", "data", n.toString(16).padStart(2, "0")));
  }
  const before = settings().backup;
  setSettings({
    backup: {
      password: "printf made-up-restore-password",
      repository: join(root, "repo"),
    },
  });
  const run: typeof exec = (args, options) =>
    exec(
      args[0] === "restic"
        ? ["/opt/homebrew/bin/restic", ...args.slice(1)]
        : args,
      options
    );
  try {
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
    const manifest = JSON.parse(
      readFileSync(join(copy, "manifest.json"), "utf8")
    ) as Manifest;
    expect(
      await Promise.all(
        manifest.files.map(
          async (file) =>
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
    expect(rowsIn(join(to.archive, "whatsapp.sqlite"))).toEqual({
      messages: 1,
    });
  } finally {
    setSettings({ backup: before ?? null });
    rmSync(root, { force: true, recursive: true });
    rmSync(BACKUP_STAGING, { force: true, recursive: true });
  }
});

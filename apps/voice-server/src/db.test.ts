import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connect, holdArchive, MIGRATIONS, migrateDb } from "@voice/db";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";

test("a second server on the same archive stops before it touches it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-lock-"));
  try {
    const file = join(dir, "archive.sqlite");
    const first = holdArchive(file);
    expect(() => holdArchive(file)).toThrow("another server holds");
    first.close();
    holdArchive(file).close();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("an archive lock dies with its process: one killed during an import never keeps the server out", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-lock-"));
  try {
    const file = join(dir, "archive.sqlite");
    const importer = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { holdArchive } = await import(process.env.DB_MODULE);
globalThis.lock = holdArchive(process.env.ARCHIVE);
console.log("held");
setInterval(() => undefined, 1000);`,
      ],
      {
        env: {
          ...process.env,
          ARCHIVE: file,
          DB_MODULE: import.meta.resolve("@voice/db"),
        },
        stdout: "pipe",
      }
    );
    try {
      const { value } = await importer.stdout.getReader().read();
      expect(new TextDecoder().decode(value).trim()).toBe("held");
      expect(() => holdArchive(file)).toThrow("another server holds");
    } finally {
      importer.kill("SIGKILL");
      await importer.exited;
    }
    const lock = holdArchive(file);
    const db = connect(file);
    migrateDb(db);
    db.$client.close(true);
    lock.close();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

// Each old journal prefix is a real Drizzle DB; no hand-written reverse migration.
test("voice-migration-recovery-deleted-or-tested: every journal prefix preserves source rows and upgrades once", () => {
  const journal = z
    .looseObject({
      entries: z.array(z.looseObject({ tag: z.string() })),
    })
    .parse(
      JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8"))
    );
  const dir = mkdtempSync(join(tmpdir(), "voice-prefixes-"));
  try {
    mkdirSync(join(dir, "meta"));
    for (const entry of journal.entries) {
      symlinkSync(
        join(MIGRATIONS, `${entry.tag}.sql`),
        join(dir, `${entry.tag}.sql`)
      );
    }
    for (let prefix = 0; prefix < journal.entries.length; prefix += 1) {
      writeFileSync(
        join(dir, "meta/_journal.json"),
        JSON.stringify({
          ...journal,
          entries: journal.entries.slice(0, prefix),
        })
      );
      const db = connect(":memory:");
      try {
        migrate(db, { migrationsFolder: dir });
        const hasQuick = Boolean(
          db.$client
            .query(
              "select 1 from sqlite_master where name='quick_transcriptions'"
            )
            .get()
        );
        if (hasQuick) {
          db.$client.run(
            "insert into quick_transcriptions (id,created_at,duration_seconds,billable_seconds) values ('fixture-quick',1,2,3)"
          );
        }
        migrateDb(db);
        expect(db.$client.query("pragma integrity_check").get()).toEqual({
          integrity_check: "ok",
        });
        expect(
          db.$client
            .query(
              "select name from sqlite_master where name='quick_transcriptions'"
            )
            .get()
        ).toEqual({ name: "quick_transcriptions" });
        expect(
          hasQuick
            ? db.$client
                .query(
                  "select id,created_at,duration_seconds,billable_seconds from quick_transcriptions where id='fixture-quick'"
                )
                .get()
            : null
        ).toEqual(
          hasQuick
            ? {
                billable_seconds: 3,
                created_at: 1,
                duration_seconds: 2,
                id: "fixture-quick",
              }
            : null
        );
        const count = db.$client
          .query("select count(*) as n from __drizzle_migrations")
          .get();
        migrateDb(db);
        expect(
          db.$client
            .query("select count(*) as n from __drizzle_migrations")
            .get()
        ).toEqual(count);
        expect(
          db.$client
            .query(
              "select name from sqlite_master where name='transcription_jobs_claim_due'"
            )
            .get()
        ).not.toBeNull();
      } finally {
        db.$client.close(true);
      }
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("the recording privacy tables refuse a row that can't be acted on, and clips go with their job or person", () => {
  const db = connect(":memory:");
  try {
    migrateDb(db);
    const run = (sql: string) => db.$client.run(sql);
    const clip = (id: string, person: string, job: string) =>
      `insert into voice_clips (id, person_id, job_id, audio, created_at, duration_seconds, embeddings, model_id, model_revision)
       values ('${id}', '${person}', '${job}', x'00', 1, 9, '[[1]]', 'm', 'r')`;
    run(
      "insert into people (id, aliases, created_at, is_owner, name, updated_at) values ('p1', '[]', 1, 0, 'Clara', 1)"
    );
    const job = `insert into transcription_jobs (id, admitted_at, audio_sha256, billable_seconds, created_at, prepared_duration_seconds, settings, settings_hash, updated_at)
       values ('j1', 1, 'a', 1, 1, 1, '{}', 'h', 1)`;
    run(job);
    const clips = () => db.$client.query("select id from voice_clips").values();
    run(clip("c1", "p1", "j1"));
    // One clip per person.
    expect(() => run(clip("x", "p1", "j1"))).toThrow("UNIQUE");
    run("delete from transcription_jobs where id = 'j1'");
    expect(clips()).toEqual([]);
    run(job);
    run(clip("c2", "p1", "j1"));
    run("delete from people where id = 'p1'");
    expect(clips()).toEqual([]);

    expect(() =>
      run(
        "insert into held_pages (id, pages, received_at, source_id, settled_at) values ('h', '[[1,2]]', 1, 's', 2)"
      )
    ).toThrow("CHECK");
  } finally {
    db.$client.close(true);
  }
});

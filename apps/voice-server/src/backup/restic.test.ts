// The daily restic backup (restic.ts) against a fake restic: the calls, Sunday's retention, the
// day's three tries, and what `GET /status` reads.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

import { testConfig, testDb } from "../../test-support/testing";
import { resticKeptOn } from "../store/index";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";
import { resticFor } from "./restic";

let env: ReturnType<typeof testDb>;
let dir: string;
let prevMachineDirEnv: string | undefined;
beforeAll(async () => {
  env = testDb();
  // A space, as in "Application Support".
  dir = await mkdtemp(join(tmpdir(), "voice-restic-"));
  prevMachineDirEnv = process.env.LIFE_MACHINE_DIR;
  process.env.LIFE_MACHINE_DIR = dir;
  await writeFile(join(dir, "host-id"), "voice-test-host-1234\n");
  const fake = join(import.meta.dir, "../../fixtures/fake-restic.ts");
  await $`${process.execPath} build --compile ${fake} --outfile ${join(dir, "restic")}`.quiet();
  await mkdir(join(dir, "audio/blocks"), { recursive: true });
  await writeFile(join(dir, "audio/blocks/1-a.ogg"), "speech");
});
afterAll(async () => {
  if (prevMachineDirEnv === undefined) {
    delete process.env.LIFE_MACHINE_DIR;
  } else {
    process.env.LIFE_MACHINE_DIR = prevMachineDirEnv;
  }
  env.drop();
  await rm(dir, { force: true, recursive: true });
});

const calls = async () => {
  const text = await Bun.file(join(dir, "calls"))
    .text()
    .catch(() => "");
  await rm(join(dir, "calls"), { force: true });
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" ")[0]);
};

test("without the three settings there is no restic backup", () => {
  expect(
    resticFor(
      env.db,
      testConfig("http://x", { RESTIC_REPOSITORY: "/r" }),
      ARCHIVE_COPY_WORKER_URL
    )
  ).toBeNull();
});

test("voice-restic-round-trip: a snapshot a day, the repository made once, Sunday's forget and check", async () => {
  const restic = resticFor(
    env.db,
    testConfig("http://x", {
      AUDIO_DIR: join(dir, "audio"),
      DATABASE_PATH: join(dir, "archive.sqlite"),
      RESTIC_BINARY: join(dir, "restic"),
      RESTIC_PASSWORD: "hunter2",
      RESTIC_REPOSITORY: join(dir, "repo"),
    }),
    ARCHIVE_COPY_WORKER_URL
  );
  if (!restic) {
    throw new Error("restic is set");
  }
  // Readers see it: no repository, no password.
  expect(restic.status()).toEqual({ lastError: null, lastSnapshotAt: null });
  // Monday 19 October 2026, noon.
  const monday = new Date(2026, 9, 19, 12);
  expect(await restic.daily(monday)).toBe(true);
  const voiceBackup: unknown = JSON.parse(
    await Bun.file(join(dir, "voice-backup.json")).text()
  );
  expect(voiceBackup).toEqual({
    verifiedAt: monday.toISOString(),
    verifiedHostId: "voice-test-host-1234",
    verifiedSnapshot: "9a8b7c6d5e",
  });
  expect(resticKeptOn(env.db, "2026-10-19")?.key).toBe("restic/9a8b7c6d5e");
  const log = await Bun.file(join(dir, "calls")).text();
  expect(log).toContain("pw=hunter2");
  expect(log).toContain(
    "backup --quiet --tag daily --tag voice --host voice --ignore-inode --ignore-ctime"
  );
  expect(log).toContain("tag --add complete 5f2d0e1c9a");
  expect(await calls()).toEqual(["cat", "init", "backup", "check", "tag"]);
  expect(existsSync(join(dir, "restic-staging"))).toBe(false);
  expect(restic.status().lastSnapshotAt).not.toBeNull();
  // Taken today: nothing more.
  expect(await restic.daily(monday)).toBe(false);
  expect(await calls()).toEqual([]);

  const sunday = new Date(2026, 9, 25, 12);
  expect(await restic.daily(sunday)).toBe(true);
  const sundayLog = await Bun.file(join(dir, "calls")).text();
  expect(sundayLog).toContain(
    "forget --host voice --tag daily,voice,complete --group-by host,tags"
  );
  expect(await calls()).toEqual(["cat", "backup", "check", "tag", "forget"]);

  // A failing day: three tries, then none until tomorrow; the last error is shown.
  await writeFile(join(dir, "fail"), "");
  const next = new Date(2026, 9, 26, 12);
  for (let i = 0; i < 4; i += 1) {
    expect(await restic.daily(next)).toBe(false);
  }
  expect(await calls()).toEqual([
    "cat",
    "backup",
    "cat",
    "backup",
    "cat",
    "backup",
  ]);
  expect(restic.status().lastError).toBe(
    "restic backup: Fatal: repository is locked"
  );
  expect(
    JSON.parse(await Bun.file(join(dir, "voice-backup.json")).text())
  ).toEqual({
    error: "restic backup: Fatal: repository is locked",
    verifiedAt: sunday.toISOString(),
    verifiedHostId: "voice-test-host-1234",
    verifiedSnapshot: "9a8b7c6d5e",
  });

  // Exit 3 (partial) on a Sunday: never marked taken, never tagged complete, never runs forget --prune, stays retryable.
  await rm(join(dir, "fail"));
  await rm(join(dir, "inited"));
  await writeFile(join(dir, "old"), "");
  await writeFile(join(dir, "partial"), "");
  const nextSunday = new Date(2026, 10, 1, 12);
  expect(await restic.daily(nextSunday)).toBe(false);
  expect(await calls()).toEqual(["cat", "init", "backup"]);
  expect(restic.status().lastError).toBe(
    "restic backup: the snapshot is incomplete, some files could not be read"
  );

  expect(existsSync(join(dir, "restic-staging/archive.sqlite"))).toBe(true);
  const staged = statSync(join(dir, "restic-staging/archive.sqlite"));

  // Same Sunday after partial condition clears: retries, tags complete, and runs Sunday forget + check.
  await rm(join(dir, "partial"));
  expect(statSync(join(dir, "restic-staging/archive.sqlite")).ino).toBe(
    staged.ino
  );
  expect(await restic.daily(nextSunday)).toBe(true);
  expect(await calls()).toEqual(["cat", "backup", "check", "tag", "forget"]);
  expect(restic.status().lastError).toBeNull();
  expect(existsSync(join(dir, "restic-staging"))).toBe(false);

  // Permanent cold-pack snapshot: tagged `cold-packs` (never `daily`), tagged `complete` (new ID), verified via `snapshots`.
  await mkdir(join(dir, "audio/raw/dev1"), { recursive: true });
  await writeFile(join(dir, "audio/raw/dev1/0001-abc.pack"), "rawpack");
  const snapId = await restic.archiveColdPacks(["raw/dev1/0001-abc.pack"]);
  expect(snapId).toBe("9a8b7c6d5e");
  const coldLog = await Bun.file(join(dir, "calls")).text();
  expect(coldLog).toContain(
    "backup --quiet --tag cold-packs --tag voice --host voice --ignore-inode --ignore-ctime"
  );
  expect(coldLog).not.toContain("--tag daily");
  expect(coldLog).toContain("tag --add complete 5f2d0e1c9a");
  expect(coldLog).toContain("snapshots 9a8b7c6d5e");
  expect(await calls()).toEqual(["cat", "backup", "tag", "snapshots"]);
  expect(existsSync(join(dir, "restic-cold-packs-staging"))).toBe(false);

  // If snapshot verification does not find the snapshot, archiveColdPacks rejects cleanly.
  await writeFile(join(dir, "missing-snapshot"), "");
  await expect(
    restic.archiveColdPacks(["raw/dev1/0001-abc.pack"])
  ).rejects.toThrow("not listed");
  await rm(join(dir, "missing-snapshot"));
  await calls();

  // JSON config refusal and cold backup refusal both recover through the shared path.
  const locks = join(dir, "repo", "locks");
  await mkdir(locks, { recursive: true });
  for (const command of ["cat", "backup"]) {
    await writeFile(join(locks, Bun.SHA256.hash("lock", "hex")), "lock");
    await writeFile(join(dir, `locked-${command}`), "");
    expect(await restic.archiveColdPacks(["raw/dev1/0001-abc.pack"])).toBe(
      "9a8b7c6d5e"
    );
    expect(await calls()).toEqual([
      "cat",
      command,
      "cat",
      "backup",
      "tag",
      "snapshots",
    ]);
    await rm(join(dir, `locked-${command}`));
  }

  // Timeout is ambiguous. Do not retry the write or unlock the whole repository.
  const boundedRestic = resticFor(
    env.db,
    {
      ...testConfig("http://x", {
        AUDIO_DIR: join(dir, "audio"),
        DATABASE_PATH: join(dir, "archive.sqlite"),
        RESTIC_BINARY: join(dir, "restic"),
        RESTIC_PASSWORD: "hunter2",
        RESTIC_REPOSITORY: join(dir, "repo"),
      }),
      coldPacksTimeoutMs: 150,
    },
    ARCHIVE_COPY_WORKER_URL
  );
  if (!boundedRestic) {
    throw new Error("boundedRestic is set");
  }
  await writeFile(join(dir, "hang-backup"), "");
  try {
    await expect(
      boundedRestic.archiveColdPacks(["raw/dev1/0001-abc.pack"])
    ).rejects.toThrow(/timed out/i);
    expect(await calls()).toEqual(["cat", "backup"]);
  } finally {
    await rm(join(dir, "hang-backup"), { force: true });
  }

  // Failed verification check on Sunday must never tag `complete` or run `forget --prune`,
  // and must record `verifyError` while preserving the last verified snapshot.
  await writeFile(join(dir, "fail-check"), "");
  try {
    const failedSunday = new Date(2026, 10, 8, 12);
    expect(await restic.daily(failedSunday)).toBe(false);
    expect(await calls()).toEqual(["cat", "backup", "check"]);
    expect(restic.status().lastError).toContain("damaged pack");
    expect(
      JSON.parse(await Bun.file(join(dir, "voice-backup.json")).text())
    ).toEqual({
      error: "restic check: Fatal: damaged pack in repository",
      verifiedAt: nextSunday.toISOString(),
      verifiedHostId: "voice-test-host-1234",
      verifiedSnapshot: "9a8b7c6d5e",
      verifyError: "Fatal: damaged pack in repository",
    });
  } finally {
    await rm(join(dir, "fail-check"), { force: true });
  }

  // Once check passes on retry, `verifyError` and `error` clear and the rewritten snapshot ID is recorded.
  const recovered = new Date(2026, 10, 8, 13);
  expect(await restic.daily(recovered)).toBe(true);
  expect(await calls()).toEqual(["cat", "backup", "check", "tag", "forget"]);
  expect(
    JSON.parse(await Bun.file(join(dir, "voice-backup.json")).text())
  ).toEqual({
    verifiedAt: recovered.toISOString(),
    verifiedHostId: "voice-test-host-1234",
    verifiedSnapshot: "9a8b7c6d5e",
  });

  // Silent tag failure (`changed_snapshots: 0` with no rewritten complete snapshot) on Sunday must fail,
  // skip `forget --prune`, not mark the day taken, and keep the prior `verifiedSnapshot` in `voice-backup.json`.
  await writeFile(join(dir, "tag-no-change"), "");
  try {
    const silentTagSunday = new Date(2026, 10, 15, 12);
    expect(await restic.daily(silentTagSunday)).toBe(false);
    const silentTagLog = await Bun.file(join(dir, "calls")).text();
    expect(silentTagLog).toContain(
      "snapshots --host voice --tag daily,voice,complete --json"
    );
    expect(await calls()).toEqual([
      "cat",
      "backup",
      "check",
      "tag",
      "snapshots",
    ]);
    expect(resticKeptOn(env.db, "2026-11-15")).toBeUndefined();
    expect(restic.status().lastError).toBe(
      "restic tag: could not find complete snapshot rewritten from 5f2d0e1c9a"
    );
    expect(
      JSON.parse(await Bun.file(join(dir, "voice-backup.json")).text())
    ).toEqual({
      error:
        "restic tag: could not find complete snapshot rewritten from 5f2d0e1c9a",
      verifiedAt: recovered.toISOString(),
      verifiedHostId: "voice-test-host-1234",
      verifiedSnapshot: "9a8b7c6d5e",
    });
  } finally {
    await rm(join(dir, "tag-no-change"), { force: true });
  }

  // Parked marker or active-host lease owned by another host must refuse before running restic.
  const prevMachineDir = process.env.LIFE_MACHINE_DIR;
  const machineDir = join(dir, "machine");
  await mkdir(machineDir, { recursive: true });
  process.env.LIFE_MACHINE_DIR = machineDir;
  try {
    // Malformed active-host.json without required ActiveHostLease fields is ignored.
    await writeFile(
      join(dir, "active-host.json"),
      JSON.stringify({ hostId: "other-host", state: "active" })
    );
    await writeFile(join(machineDir, "host-id"), "this-host-12345678\n");
    await rm(join(dir, "tag-no-change"), { force: true });
    expect(await restic.daily(new Date(2026, 10, 11, 12))).toBe(true);
    await calls();

    // Valid ActiveHostLease owned by another host refuses before running restic.
    await writeFile(
      join(dir, "active-host.json"),
      JSON.stringify({
        hostId: "other-host-12345678",
        platform: "darwin",
        state: "active",
        updatedAt: "2026-11-09T11:00:00.000Z",
        version: 1,
      })
    );
    expect(await restic.daily(new Date(2026, 10, 9, 12))).toBe(false);
    expect(await calls()).toEqual([]);
    expect(restic.status().lastError).toContain("Another computer took over");

    // Corrupt/invalid host-id (failing HOST_ID_RE) while an active lease exists refuses too.
    await writeFile(join(machineDir, "host-id"), "bad id!\n");
    expect(await restic.daily(new Date(2026, 10, 12, 12))).toBe(false);
    expect(await calls()).toEqual([]);
    await rm(join(dir, "active-host.json"), { force: true });

    await writeFile(join(machineDir, "move-parked.json"), "{}");
    expect(await restic.daily(new Date(2026, 10, 10, 12))).toBe(false);
    expect(await calls()).toEqual([]);
    expect(restic.status().lastError).toContain("Another computer took over");
  } finally {
    if (prevMachineDir === undefined) {
      delete process.env.LIFE_MACHINE_DIR;
    } else {
      process.env.LIFE_MACHINE_DIR = prevMachineDir;
    }
  }
}, 30_000); // its restic runs behind the Mac's other work

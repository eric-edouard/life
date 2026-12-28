import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test as it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";
import { openReadOnly, openWritable } from "@life/server/src/core/sqlite";
import { z } from "zod";

import {
  createSnapshot,
  restoreSnapshot,
  SnapshotManifestSchema,
} from "./snapshot";

const FROZEN_NOW = "2026-10-22T09:30:00.000Z";
const root = mkdtempSync(join(tmpdir(), "life-snapshot-test-"));
afterAll(() => rmSync(root, { force: true, recursive: true }));

const walkRel = (base: string, dir = base, acc: string[] = []): string[] => {
  if (!existsSync(dir)) {
    return acc;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRel(base, abs, acc);
    } else if (entry.isFile()) {
      acc.push(abs.slice(base.length + 1).replaceAll("\\", "/"));
    }
  }
  return acc.sort();
};

interface SyntheticInstance {
  closeDbs: () => void;
  dataDir: string;
  machineDir: string;
  stateDir: string;
}

const createWalDb = (
  path: string,
  table: string,
  rows: readonly { id: string; value: string }[]
): Database => {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = openWritable(path);
  db.run(`create table ${table} (id text primary key, value text not null)`);
  const insert = db.query(`insert into ${table} (id, value) values (?, ?)`);
  for (const row of rows) {
    insert.run(row.id, row.value);
  }
  return db;
};

const readRows = (path: string, table: string) => {
  const db = openReadOnly(path);
  try {
    return db
      .query<{ id: string; value: string }, []>(
        `select id, value from ${table} order by id`
      )
      .all();
  } finally {
    db.close();
  }
};

const buildSyntheticInstance = (baseDir: string): SyntheticInstance => {
  const dataDir = join(baseDir, "data");
  const stateDir = join(baseDir, "state");
  const machineDir = join(baseDir, "machine");

  mkdirSync(join(dataDir, "truth"), { recursive: true });
  mkdirSync(join(dataDir, "memory/observations"), { recursive: true });
  mkdirSync(join(dataDir, "memory/backup-staging"), { recursive: true });
  mkdirSync(join(stateDir, "watch"), { recursive: true });
  mkdirSync(join(stateDir, "memory"), { recursive: true });
  mkdirSync(join(stateDir, "agent-service/t3"), { recursive: true });
  mkdirSync(join(stateDir, "backup-staging"), { recursive: true });
  mkdirSync(join(machineDir, "archive"), { recursive: true });

  writeFileSync(join(dataDir, "truth/me.md"), "# Me\n\nSam Doe\n");
  writeFileSync(
    join(dataDir, "memory/zones.jsonl"),
    '{"from":"2019-01-01T00:00:00.000Z","schemaVersion":1,"tz":"Europe/Lisbon"}\n'
  );
  writeFileSync(
    join(dataDir, "memory/observations/2026-10-22.jsonl"),
    '{"id":"obs_000000000001","text":"Plumber confirmed 10am"}\n'
  );
  // Excluded noise in data/
  writeFileSync(join(dataDir, "memory/memory.lock"), "pid=12345\n");
  writeFileSync(join(dataDir, "memory/night.stamp"), "2026-10-22\n");
  writeFileSync(
    join(dataDir, "memory/backup-staging/partial.tmp"),
    "ephemeral\n"
  );

  // Durable state JSON files
  writeFileSync(
    join(stateDir, "settings.json"),
    JSON.stringify({ sources: [] })
  );
  writeFileSync(
    join(stateDir, "watch/cursor.json"),
    JSON.stringify({ lastInstant: FROZEN_NOW })
  );
  writeFileSync(
    join(stateDir, "memory/matter-deliveries.json"),
    JSON.stringify({ delivered: ["m_1"] })
  );
  // Excluded noise in state/
  writeFileSync(
    join(stateDir, "agent-service/t3/session.json"),
    '{"ephemeral":true}'
  );
  writeFileSync(join(stateDir, "supervisor.lock"), "locked");
  writeFileSync(join(stateDir, "sync.stamp"), "stamp");
  writeFileSync(join(stateDir, "backup-staging/stage.bin"), "staging");

  // Keep WAL-mode SQLite connections open so `-wal` and `-shm` exist during snapshotting.
  const openDbs = [
    createWalDb(
      join(stateDir, "agent-service/agent-service.sqlite"),
      "assignments",
      [
        { id: "asg_1", value: "open" },
        { id: "asg_2", value: "waiting" },
      ]
    ),
    createWalDb(join(stateDir, "watch/voice.sqlite"), "chapters", [
      { id: "ch_1", value: "morning walk" },
    ]),
    createWalDb(join(stateDir, "memory/index.sqlite"), "docs", [
      { id: "doc_1", value: "plumber" },
    ]),
    createWalDb(join(stateDir, "memory/matter-index.sqlite"), "matters", [
      { id: "mat_1", value: "leaking tap" },
    ]),
    createWalDb(join(machineDir, "archive/whatsapp.sqlite"), "messages", [
      { id: "msg_1", value: "See you at 10" },
    ]),
  ];

  return {
    closeDbs: () => {
      for (const db of openDbs) {
        db.close();
      }
    },
    dataDir,
    machineDir,
    stateDir,
  };
};

describe("e2e snapshot & restore", () => {
  it("snapshots WAL SQLite DBs cleanly without sidecars, restores fast with zero mutation bleed", async () => {
    const src = buildSyntheticInstance(join(root, "src-1"));
    try {
      // Confirm WAL sidecar exists on source before snapshotting.
      expect(
        existsSync(join(src.stateDir, "agent-service/agent-service.sqlite-wal"))
      ).toBe(true);

      const snapDir = join(root, "snap-1");
      const manifest = await createSnapshot({
        frozenNow: FROZEN_NOW,
        outDir: snapDir,
        sourceDataDir: src.dataDir,
        sourceMachineDir: src.machineDir,
        sourceStateDir: src.stateDir,
      });

      const onDiskManifest = SnapshotManifestSchema.parse(
        JSON.parse(readFileSync(join(snapDir, "manifest.json"), "utf8"))
      );
      expect(onDiskManifest).toStrictEqual(manifest);
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.frozenNow).toBe(FROZEN_NOW);
      expect(manifest.includeDerived).toBe(false);

      // Zero -wal / -shm / -journal side files and zero excluded artifacts in snapshot.
      const snapFiles = walkRel(snapDir);
      expect(
        snapFiles.filter((f) => /-(?:wal|shm|journal)$/u.test(f))
      ).toStrictEqual([]);
      expect(
        snapFiles.filter(
          (f) =>
            f.endsWith(".lock") ||
            f.endsWith(".stamp") ||
            f.includes("backup-staging/") ||
            f.includes("agent-service/t3/")
        )
      ).toStrictEqual([]);
      // Derived indexes excluded by default.
      expect(snapFiles).not.toContain("state/memory/index.sqlite");
      expect(snapFiles).not.toContain("state/memory/matter-index.sqlite");

      // First restore + latency check.
      const t0 = performance.now();
      const r1 = await restoreSnapshot({
        snapshotDir: snapDir,
        targetDir: join(root, "restore-1"),
      });
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(5000);
      expect(r1.env).toStrictEqual({
        LIFE_MACHINE_DIR: r1.machineDir,
        LIFE_NOW: FROZEN_NOW,
        LIFE_OWNER_DATA_DIR: r1.dataDir,
        LIFE_STATE_DIR: r1.stateDir,
      });

      // Exact original SQLite rows & durable files.
      expect(
        readRows(
          join(r1.stateDir, "agent-service/agent-service.sqlite"),
          "assignments"
        )
      ).toStrictEqual([
        { id: "asg_1", value: "open" },
        { id: "asg_2", value: "waiting" },
      ]);
      expect(
        readRows(join(r1.stateDir, "watch/voice.sqlite"), "chapters")
      ).toStrictEqual([{ id: "ch_1", value: "morning walk" }]);
      expect(
        readRows(join(r1.machineDir, "archive/whatsapp.sqlite"), "messages")
      ).toStrictEqual([{ id: "msg_1", value: "See you at 10" }]);
      expect(readFileSync(join(r1.dataDir, "truth/me.md"), "utf8")).toBe(
        "# Me\n\nSam Doe\n"
      );
      expect(
        JSON.parse(readFileSync(join(r1.stateDir, "settings.json"), "utf8"))
      ).toStrictEqual({ sources: [] });
      expect(
        JSON.parse(readFileSync(join(r1.stateDir, "watch/cursor.json"), "utf8"))
      ).toStrictEqual({ lastInstant: FROZEN_NOW });
      expect(
        JSON.parse(
          readFileSync(
            join(r1.stateDir, "memory/matter-deliveries.json"),
            "utf8"
          )
        )
      ).toStrictEqual({ delivered: ["m_1"] });

      // Heavily mutate restored copy 1.
      const db1 = openWritable(
        join(r1.stateDir, "agent-service/agent-service.sqlite")
      );
      db1.run("delete from assignments where id = 'asg_1'");
      db1.run(
        "insert into assignments (id, value) values ('asg_999', 'mutated')"
      );
      db1.close();
      writeFileSync(join(r1.dataDir, "truth/me.md"), "MUTATED\n");
      writeFileSync(join(r1.stateDir, "settings.json"), '{"mutated":true}');

      // Second restore must have zero mutation bleed from restore 1.
      const r2 = await restoreSnapshot({
        snapshotDir: snapDir,
        targetDir: join(root, "restore-2"),
      });
      expect(
        readRows(
          join(r2.stateDir, "agent-service/agent-service.sqlite"),
          "assignments"
        )
      ).toStrictEqual([
        { id: "asg_1", value: "open" },
        { id: "asg_2", value: "waiting" },
      ]);
      expect(readFileSync(join(r2.dataDir, "truth/me.md"), "utf8")).toBe(
        "# Me\n\nSam Doe\n"
      );
      expect(
        JSON.parse(readFileSync(join(r2.stateDir, "settings.json"), "utf8"))
      ).toStrictEqual({ sources: [] });
    } finally {
      src.closeDbs();
    }
  });

  it("includes derived SQLite indexes when includeDerived is true", async () => {
    const src = buildSyntheticInstance(join(root, "src-derived"));
    try {
      const snapDir = join(root, "snap-derived");
      const manifest = await createSnapshot({
        frozenNow: FROZEN_NOW,
        includeDerived: true,
        outDir: snapDir,
        sourceDataDir: src.dataDir,
        sourceMachineDir: src.machineDir,
        sourceStateDir: src.stateDir,
      });
      expect(manifest.includeDerived).toBe(true);
      const rels = manifest.files.map((f) => f.rel);
      expect(rels).toContain("state/memory/index.sqlite");
      expect(rels).toContain("state/memory/matter-index.sqlite");

      const restored = await restoreSnapshot({
        snapshotDir: snapDir,
        targetDir: join(root, "restore-derived"),
      });
      expect(
        readRows(join(restored.stateDir, "memory/index.sqlite"), "docs")
      ).toStrictEqual([{ id: "doc_1", value: "plumber" }]);
      expect(
        readRows(
          join(restored.stateDir, "memory/matter-index.sqlite"),
          "matters"
        )
      ).toStrictEqual([{ id: "mat_1", value: "leaking tap" }]);
    } finally {
      src.closeDbs();
    }
  });

  it("refuses outDir inside a git repo with a remote, missing source dirs, and invalid/missing manifest", async () => {
    const src = buildSyntheticInstance(join(root, "src-errors"));
    try {
      // Git repo with a remote -> refused.
      const repoWithRemote = join(root, "repo-with-remote");
      mkdirSync(repoWithRemote, { recursive: true });
      const init = await exec(["git", "init", repoWithRemote], {
        timeout: 5000,
      });
      expect(init.code).toBe(0);
      const addRemote = await exec(
        [
          "git",
          "-C",
          repoWithRemote,
          "remote",
          "add",
          "origin",
          "https://example.com/fake/repo.git",
        ],
        { timeout: 5000 }
      );
      expect(addRemote.code).toBe(0);

      await expect(
        createSnapshot({
          frozenNow: FROZEN_NOW,
          outDir: join(repoWithRemote, "nested/snap"),
          sourceDataDir: src.dataDir,
          sourceMachineDir: src.machineDir,
          sourceStateDir: src.stateDir,
        })
      ).rejects.toThrow("git repository with a remote");

      // Missing source dir -> refused.
      await expect(
        createSnapshot({
          frozenNow: FROZEN_NOW,
          outDir: join(root, "snap-missing-src"),
          sourceDataDir: join(root, "does-not-exist"),
          sourceMachineDir: src.machineDir,
          sourceStateDir: src.stateDir,
        })
      ).rejects.toThrow("sourceDataDir");

      // Missing manifest -> refused.
      const emptySnap = join(root, "empty-snap");
      mkdirSync(emptySnap, { recursive: true });
      await expect(
        restoreSnapshot({
          snapshotDir: emptySnap,
          targetDir: join(root, "restore-empty"),
        })
      ).rejects.toThrow("manifest not found");

      // Invalid manifest schema -> refused.
      const badSnap = join(root, "bad-snap");
      mkdirSync(badSnap, { recursive: true });
      writeFileSync(
        join(badSnap, "manifest.json"),
        JSON.stringify({ schemaVersion: 99, frozenNow: "not-a-date" })
      );
      await expect(
        restoreSnapshot({
          snapshotDir: badSnap,
          targetDir: join(root, "restore-bad"),
        })
      ).rejects.toThrow();
    } finally {
      src.closeDbs();
    }
  });

  it("supports create and restore subcommands via CLI", async () => {
    const src = buildSyntheticInstance(join(root, "src-cli"));
    try {
      const snapDir = join(root, "snap-cli");
      const targetDir = join(root, "restore-cli");
      const script = join(import.meta.dir, "snapshot.ts");

      const created = await exec(
        [
          "bun",
          script,
          "create",
          "--data",
          src.dataDir,
          "--state",
          src.stateDir,
          "--machine",
          src.machineDir,
          "--out",
          snapDir,
          "--frozen-now",
          FROZEN_NOW,
        ],
        { timeout: 15_000 }
      );
      expect(created.code).toBe(0);
      const manifest = SnapshotManifestSchema.parse(JSON.parse(created.stdout));
      expect(manifest.frozenNow).toBe(FROZEN_NOW);

      const restored = await exec(
        [
          "bun",
          script,
          "restore",
          "--snapshot",
          snapDir,
          "--target",
          targetDir,
        ],
        { timeout: 15_000 }
      );
      expect(restored.code).toBe(0);
      const payload = z
        .object({ env: z.object({ LIFE_NOW: z.string() }) })
        .parse(JSON.parse(restored.stdout));
      expect(payload.env.LIFE_NOW).toBe(FROZEN_NOW);
    } finally {
      src.closeDbs();
    }
  });
});

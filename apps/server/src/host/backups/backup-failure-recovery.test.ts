import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readJson } from "../../core/files";
import { sha256Of } from "../../core/hash";
import type { exec } from "../../core/proc";
import { writePrivate } from "../../core/secret";
import type { Manifest } from "./export";
import { stage } from "./export";
import {
  applyMoveHandoff,
  collectMoveHandoff,
  snapshotMoveHandoff,
  unpackMoveHandoffFromRepo,
} from "./move-handoff";
import { beginMoveSwap } from "./move-swap";
import { restore } from "./restore";

const temps: string[] = [];
const makeTemp = (prefix = "life-bfr-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const okExec = (stdout = "") =>
  Promise.resolve({
    code: 0,
    killed: null,
    stderr: "",
    stdout,
    timedOut: false,
  });

const failExec = (code = 1, stderr = "failed", stdout = "") =>
  Promise.resolve({
    code,
    killed: null,
    stderr,
    stdout,
    timedOut: false,
  });

async function makeStagedExport() {
  const archive = makeTemp("life-bfr-archive-");
  const db = new Database(join(archive, "whatsapp.sqlite"));
  try {
    db.run("create table messages (id text, text text)");
    db.run("insert into messages values ('m1', 'hello'), ('m2', 'world')");
  } finally {
    db.close();
  }
  const dir = join(makeTemp("life-bfr-export-"), "out");
  await stage(dir, archive);
  return dir;
}

const freshInstall = () => {
  const base = makeTemp("life-bfr-target-");
  return {
    archive: join(base, "archive"),
    data: join(base, "data"),
    state: join(base, "state"),
  };
};

describe("corrupt and truncated move-handoff recovery", () => {
  test("unpackMoveHandoffFromRepo rejects corrupt, truncated, schema-invalid, missing, symlinked, and failed-restore payloads while cleaning staging", async () => {
    const outsideSecret = join(makeTemp("life-bfr-outside-"), "secret.json");
    writeFileSync(outsideSecret, JSON.stringify({ version: 1 }), "utf8");

    const cases: {
      name: string;
      restore: (targetDir: string) => ReturnType<typeof okExec>;
    }[] = [
      {
        name: "restic restore exits non-zero",
        restore: () => failExec(1, "corrupt pack"),
      },
      {
        name: "restored snapshot omits handoff.json",
        restore: (targetDir) => {
          mkdirSync(join(targetDir, "nested"), { recursive: true });
          writeFileSync(join(targetDir, "nested", "other.json"), "{}");
          return okExec();
        },
      },
      {
        name: "truncated handoff.json",
        restore: (targetDir) => {
          mkdirSync(join(targetDir, "nested"), { recursive: true });
          writeFileSync(
            join(targetDir, "nested", "handoff.json"),
            '{"version":1,"openRouterKey":"sk-or-'
          );
          return okExec();
        },
      },
      {
        name: "wrong schema version",
        restore: (targetDir) => {
          writeFileSync(
            join(targetDir, "handoff.json"),
            JSON.stringify({ version: 2 })
          );
          return okExec();
        },
      },
      {
        name: "malformed relayTransfer voucher",
        restore: (targetDir) => {
          writeFileSync(
            join(targetDir, "handoff.json"),
            JSON.stringify({
              relayTransfer: {
                epoch: 0,
                fromMacId: "not-hex",
                issuedAt: 1,
                name: "garden",
                nonce: "short",
                signature: "sig",
              },
              version: 1,
            })
          );
          return okExec();
        },
      },
      {
        name: "symlinked handoff.json is ignored",
        restore: (targetDir) => {
          symlinkSync(outsideSecret, join(targetDir, "handoff.json"));
          return okExec();
        },
      },
    ];

    for (const c of cases) {
      const machineDir = makeTemp("life-bfr-machine-");
      const runExec: typeof exec = (cmd) => {
        if (cmd[1] === "snapshots") {
          return okExec(
            JSON.stringify([{ id: "snap-1", time: "2026-12-26T12:00:00Z" }])
          );
        }
        if (cmd[1] === "restore") {
          const targetDir = cmd[cmd.indexOf("--target") + 1] ?? "";
          return c.restore(targetDir);
        }
        return failExec(1, "unexpected");
      };

      const result = await unpackMoveHandoffFromRepo({
        env: {},
        machineDir,
        resticBin: "restic",
        runExec,
      });
      expect(result, c.name).toEqual({ state: "unreadable" });
      const stagingRoot = join(machineDir, "move-staging");
      expect(
        existsSync(stagingRoot) ? readdirSync(stagingRoot) : [],
        c.name
      ).toEqual([]);
    }
  });

  test("unpackMoveHandoffFromRepo selects the newest snapshot by numeric instant across timezone offsets", async () => {
    const machineDir = makeTemp("life-bfr-tz-");
    const restoredIds: string[] = [];
    const runExec: typeof exec = (cmd) => {
      if (cmd[1] === "snapshots") {
        // 13:00+07:00 = 06:00Z (older) vs 08:00Z (newer), out of order.
        return okExec(
          JSON.stringify([
            { id: "snap-older-offset", time: "2026-12-26T13:00:00+07:00" },
            { id: "snap-newest-utc", time: "2026-12-26T08:00:00Z" },
            { id: "snap-oldest", time: "2026-12-25T23:59:59Z" },
          ])
        );
      }
      if (cmd[1] === "restore") {
        restoredIds.push(cmd[2] ?? "");
        const target = cmd[cmd.indexOf("--target") + 1] ?? "";
        writeFileSync(
          join(target, "handoff.json"),
          JSON.stringify({ openRouterKey: "sk-or-made-up-newest", version: 1 })
        );
        return okExec();
      }
      return failExec();
    };

    const result = await unpackMoveHandoffFromRepo({
      env: {},
      machineDir,
      resticBin: "restic",
      runExec,
    });
    expect(restoredIds).toEqual(["snap-newest-utc"]);
    expect(result).toEqual({
      payload: { openRouterKey: "sk-or-made-up-newest", version: 1 },
      state: "read",
    });
    expect(readdirSync(join(machineDir, "move-staging"))).toEqual([]);
  });

  test("snapshotMoveHandoff always removes secret staging dir when backup or tag fails", async () => {
    const failures: { name: string; runExec: typeof exec }[] = [
      {
        name: "backup exits 3 (incomplete)",
        runExec: () =>
          failExec(
            3,
            "incomplete",
            JSON.stringify({ message_type: "summary", snapshot_id: "s1" })
          ),
      },
      {
        name: "backup exits 0 without summary",
        runExec: () => okExec("no json summary"),
      },
      {
        name: "tag exits 1",
        runExec: (cmd) =>
          cmd[1] === "backup"
            ? okExec(
                JSON.stringify({ message_type: "summary", snapshot_id: "s1" })
              )
            : failExec(1, "tag locked"),
      },
    ];

    for (const f of failures) {
      const machineDir = makeTemp("life-bfr-snap-");
      await expect(
        snapshotMoveHandoff({
          env: {},
          machineDir,
          payload: { openRouterKey: "sk-or-made-up-secret", version: 1 },
          resticBin: "restic",
          runExec: f.runExec,
        })
      ).rejects.toThrow();
      expect(readdirSync(join(machineDir, "move-staging")), f.name).toEqual([]);
    }
  });

  test("applyMoveHandoff refuses to stage a relay transfer onto the same computer that signed the voucher", () => {
    const stateDir = makeTemp("life-bfr-same-host-");
    writePrivate(
      join(stateDir, "mac-link.key"),
      randomBytes(32).toString("hex")
    );
    writePrivate(
      join(stateDir, "web-address", "state.json"),
      JSON.stringify({ address: "meadow.hostedbyme.app", transferEpoch: 4 })
    );
    const payload = collectMoveHandoff({ stateDir });
    expect(payload.relayTransfer?.name).toBe("meadow");

    const applied = applyMoveHandoff(payload, { stateDir, syncPi: false });
    expect(applied.relayTransferStaged).toBe(false);
    expect(applied.failed).toEqual([]);
    const persisted = readJson<Record<string, unknown>>(
      join(stateDir, "web-address", "state.json")
    );
    expect(persisted?.pendingTransfer).toBeUndefined();
  });
});

describe("partial restore failure rollback and manifest guards", () => {
  test("restore rejects unsupported manifest format and path traversal before touching target or staging", async () => {
    const dir = await makeStagedExport();
    const manifestPath = join(dir, "manifest.json");
    const badFormat = readJson<Manifest>(manifestPath);
    if (!badFormat) {
      throw new Error("missing staged manifest");
    }
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...badFormat, format: 99 }, null, 2)
    );
    const toFormat = freshInstall();
    await expect(restore(dir, toFormat)).rejects.toThrow("format 99");
    expect(readdirSync(dirname(toFormat.data))).toEqual([]);

    // 2. Path traversal entry in manifest.
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          ...badFormat,
          files: [
            ...badFormat.files,
            {
              mtime: 0,
              path: "data/../escape.txt",
              sha256: "0".repeat(64),
              size: 1,
            },
          ],
        },
        null,
        2
      )
    );
    const toTraversal = freshInstall();
    await expect(restore(dir, toTraversal)).rejects.toThrow(
      "is no path of an export"
    );
    expect(readdirSync(dirname(toTraversal.data))).toEqual([]);

    // 3. Unknown top-level part.
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          ...badFormat,
          files: [
            ...badFormat.files,
            {
              mtime: 0,
              path: "secrets/backup.key",
              sha256: "0".repeat(64),
              size: 1,
            },
          ],
        },
        null,
        2
      )
    );
    const toUnknown = freshInstall();
    await expect(restore(dir, toUnknown)).rejects.toThrow(
      "is no path of an export"
    );
    expect(readdirSync(dirname(toUnknown.data))).toEqual([]);
  });

  test("restore rolls back cleanly when recount detects count drift or staged migration throws", async () => {
    const dir = await makeStagedExport();
    const manifestPath = join(dir, "manifest.json");
    const manifest = readJson<Manifest>(manifestPath);
    if (!manifest) {
      throw new Error("missing staged manifest");
    }

    // 1. Tampered row count in manifest (file checksums still match) -> recount refuses before publish.
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          ...manifest,
          counts: {
            ...manifest.counts,
            rows: {
              ...manifest.counts.rows,
              "archive/whatsapp.sqlite": { messages: 99 },
            },
          },
        },
        null,
        2
      )
    );
    const toDrift = freshInstall();
    await expect(restore(dir, toDrift)).rejects.toThrow(
      "archive/whatsapp.sqlite is not as exported"
    );
    expect(readdirSync(dirname(toDrift.data))).toEqual([]);

    // Restore valid manifest, then simulate staged migration failure after copy + recount.
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    // Seed an agent-service store in the export so migrateStagedRestore invokes runAgentServiceMigrate.
    const svcDir = join(dir, "state", "agent-service");
    mkdirSync(svcDir, { recursive: true });
    const svcPath = join(svcDir, "agent-service.sqlite");
    const svcDb = new Database(svcPath);
    try {
      svcDb.run("pragma user_version = 1; create table stub (id text)");
    } finally {
      svcDb.close();
    }
    const updatedManifest: Manifest = {
      ...manifest,
      counts: {
        ...manifest.counts,
        rows: {
          ...manifest.counts.rows,
          "state/agent-service/agent-service.sqlite": { stub: 0 },
        },
      },
      files: [
        ...manifest.files,
        {
          mtime: 0,
          path: "state/agent-service/agent-service.sqlite",
          sha256: await sha256Of(svcPath),
          size: readFileSync(svcPath).byteLength,
        },
      ],
    };
    writeFileSync(manifestPath, JSON.stringify(updatedManifest, null, 2));

    const toMigFail = freshInstall();
    await expect(
      restore(dir, toMigFail, {
        runAgentServiceMigrate: () =>
          Promise.reject(new Error("staged migration aborted")),
      })
    ).rejects.toThrow("staged migration aborted");
    // Zero target dirs and zero leftover `.importing-*` sibling dirs.
    expect(readdirSync(dirname(toMigFail.data))).toEqual([]);
  });

  test("beginMoveSwap fresh-install rollback preserves preexisting Voice before import, cleans Voice after markVoiceImported, and keeps secrets intact", async () => {
    const base = makeTemp("life-bfr-swap-");
    const install = {
      archive: join(base, "archive"),
      data: join(base, "data"),
      state: join(base, "state"),
    };
    const voiceDir = join(base, "voice");
    mkdirSync(join(install.state, "oauth"), { recursive: true });
    mkdirSync(voiceDir, { recursive: true });
    writeFileSync(join(install.state, "local.key"), "keep-local-secret");
    writeFileSync(join(install.state, "oauth", "state.json"), "keep-oauth");
    writeFileSync(join(voiceDir, "archive.sqlite"), "preexisting-voice");

    // Case A: failure BEFORE voice import succeeded -> preexisting Voice stays, newly written data/archive/non-preserved state removed.
    const swapBefore = await beginMoveSwap(install, false);
    await swapBefore.parkVoice(voiceDir);
    mkdirSync(install.data, { recursive: true });
    mkdirSync(install.archive, { recursive: true });
    writeFileSync(join(install.data, "new.txt"), "partial");
    writeFileSync(join(install.archive, "whatsapp.sqlite"), "partial");
    writeFileSync(join(install.state, "settings.json"), "partial-settings");
    swapBefore.rollback();

    expect(existsSync(install.data)).toBe(false);
    expect(existsSync(install.archive)).toBe(false);
    expect(existsSync(join(install.state, "settings.json"))).toBe(false);
    expect(readFileSync(join(install.state, "local.key"), "utf8")).toBe(
      "keep-local-secret"
    );
    expect(
      readFileSync(join(install.state, "oauth", "state.json"), "utf8")
    ).toBe("keep-oauth");
    expect(readFileSync(join(voiceDir, "archive.sqlite"), "utf8")).toBe(
      "preexisting-voice"
    );

    // Case B: failure AFTER voice import replaced bootstrap -> rollback cleans newly imported Voice entries too.
    const swapAfter = await beginMoveSwap(install, false);
    await swapAfter.parkVoice(voiceDir);
    writeFileSync(join(voiceDir, "archive.sqlite"), "imported-voice");
    mkdirSync(join(voiceDir, "audio"), { recursive: true });
    writeFileSync(join(voiceDir, "audio", "clip.ogg"), "ogg");
    swapAfter.markVoiceImported();
    swapAfter.rollback();

    expect(existsSync(join(voiceDir, "archive.sqlite"))).toBe(false);
    expect(existsSync(join(voiceDir, "audio"))).toBe(false);
  });
});

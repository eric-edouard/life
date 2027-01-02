import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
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
import { join } from "node:path";

import { Hono } from "hono";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import {
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { LIFE_CODE_DIR } from "../../core/paths";
import { APP_FOLDERS, isPathInAppState } from "../../core/platform";
import { readSettings } from "../../core/settings";
import { OwnerInstruction } from "../../memory/matters/instructions";
import { ChatMarksFile } from "../../records/chat-mark";
import { localKey } from "../connector/local-key";
import { bootGateway } from "../gateway";
import {
  readConnectorOriginPolicy,
  readUpdateChecksPermission,
} from "../health/update-checks-policy";
import type { Child } from "../platform/children";
import { serveSetup } from "../windows/setup-server";
import { supervisorOf } from "../windows/supervisor-loop";
import {
  convertChatMarks,
  needsChatMarksConversion,
} from "./convert-chat-marks";
import {
  isBeforeWriteBoundary,
  readMigrationProgress,
} from "./recovery-handshake";
import { migrateStagedRestore, runStartupAdmission } from "./startup-admission";

const dirs: string[] = [];
const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-admit-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("layer-clean host startup admission", () => {
  test("coordinates write-boundary ack before first durable write, migrates settings + instructions + agent-service in order, and publishes verifying", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    const attemptId = crypto.randomUUID();
    mkdirSync(join(stateDir, "host-update", attemptId), { recursive: true });
    mkdirSync(join(stateDir, "agent-service"), { recursive: true });
    mkdirSync(join(dataDir, "memory"), { recursive: true });

    writeFileSync(
      join(stateDir, "host-update", "transaction.json"),
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    // Legacy Flash settings + external connector origin + updateChecks: false
    writeFileSync(
      join(stateDir, "settings.json"),
      JSON.stringify({
        agentService: {
          defaultSelection: {
            instanceId: "pi",
            model: "openrouter/anthropic/claude-sonnet-4",
          },
        },
        connector: { origin: "https://life.example.test" },
        openrouter: {
          model: "~deepseek/deepseek-pro-latest",
          speed: "balanced",
        },
        updateChecks: false,
      })
    );
    // Instructions v1 inside a real local git data repo (no remote, matching ~/Life invariant)
    writeFileSync(
      join(dataDir, "memory", "instructions.jsonl"),
      `${JSON.stringify({
        at: "2026-12-10T09:00:00Z",
        effect: "tell",
        id: "ins_000000000001",
        said: "just tell me about travel",
        schemaVersion: 1,
        scope: "all",
        text: "About travel.",
      })}\n`
    );
    Bun.spawnSync(["git", "init", "-q"], { cwd: dataDir });
    Bun.spawnSync(["git", "config", "user.name", "Test"], { cwd: dataDir });
    Bun.spawnSync(["git", "config", "user.email", "test@example.com"], {
      cwd: dataDir,
    });
    Bun.spawnSync(["git", "add", "."], { cwd: dataDir });
    Bun.spawnSync(["git", "commit", "-q", "-m", "seed"], { cwd: dataDir });
    // Frozen v8 agent-service.sqlite
    const storePath = join(stateDir, "agent-service", "agent-service.sqlite");
    const v8Sql = readFileSync(
      join(LIFE_CODE_DIR, "fixtures/migrations/v0.14/agent-service-v8.sql"),
      "utf8"
    );
    const seed = new Database(storePath);
    seed.run(v8Sql);
    seed.close();

    // Simulate watcher acknowledging shortly after requestWriteBoundary writes migration.json.
    setTimeout(() => {
      writeFileSync(
        join(stateDir, "host-update", attemptId, "write-boundary.ack"),
        JSON.stringify(attemptId)
      );
    }, 30);

    const events: string[] = [];
    const res = await runStartupAdmission({
      dataDir,
      runAgentServiceMigrate: ({ storePath: p }) => {
        events.push("agent-service");
        const db = new Database(p);
        db.run(`pragma user_version = ${STORE_VERSION}`);
        db.close();
        return Promise.resolve(true);
      },
      stateDir,
      version: "0.15.0",
    });

    expect(res).toEqual({
      agentServiceMigrated: true,
      instructionsMigrated: true,
      settingsMigrated: true,
      writeBoundaryCoordinated: true,
    });
    expect(events).toEqual(["agent-service"]);

    // Verify converged settings + independent mirrors.
    const settings = readSettings(join(stateDir, "settings.json"));
    expect(settings.openrouter).toEqual({ speed: "balanced" });
    expect(settings.agentService?.defaultSelection?.model).toBe(
      "openrouter/anthropic/claude-sonnet-4"
    );
    expect(readUpdateChecksPermission(stateDir)).toBe("disabled");
    expect(readConnectorOriginPolicy(stateDir)).toEqual({
      off: false,
      origin: "https://life.example.test",
    });

    // Verify converted instructions v2.
    const rawLine = readFileSync(
      join(dataDir, "memory", "instructions.jsonl"),
      "utf8"
    ).trim();
    expect(OwnerInstruction.parse(JSON.parse(rawLine)).schemaVersion).toBe(2);

    // Verify agent-service store version updated and migration progress reached verifying.
    const checkDb = new Database(storePath, { readonly: true });
    expect(storeVersionOf(checkDb)).toBe(STORE_VERSION);
    checkDb.close();
    expect(readMigrationProgress(stateDir).progress?.stage).toBe("verifying");
  });

  test("records stage=failed when a migration step fails without starting further steps", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    const attemptId = crypto.randomUUID();
    mkdirSync(join(stateDir, "host-update", attemptId), { recursive: true });
    writeFileSync(
      join(stateDir, "host-update", "transaction.json"),
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    writeFileSync(join(stateDir, "settings.json"), "{corrupt-settings");

    await expect(
      runStartupAdmission({ dataDir, stateDir, version: "0.15.0" })
    ).rejects.toThrow();

    const progress = readMigrationProgress(stateDir).progress;
    expect(progress?.stage).toBe("failed");
    expect(progress?.requestWriteBoundary).toBe(false);
    expect(progress?.error).toBeDefined();
  });

  test.each([
    ["restoring", false],
    ["restored", false],
    ["restarting", false],
    ["validating", false],
    ["unreadable", false],
    ["updated", true],
    ["rolledBack", true],
    ["failed", true],
  ])("a retry while the update is %s converts: %p", async (phase, converts) => {
    const root = mkdtempSync(join(tmpdir(), "admission-late-"));
    try {
      const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const settingsPath = join(root, "settings.json");
      mkdirSync(join(root, "host-update", id), { recursive: true });
      const journal = { id, phase, recoveryProtocol: 2, target: "0.15.0" };
      writeFileSync(
        join(root, "host-update", "transaction.json"),
        phase === "unreadable" ? "{" : JSON.stringify(journal)
      );
      const old = JSON.stringify({
        openrouter: {
          model: "~deepseek/deepseek-pro-latest",
          speed: "balanced",
        },
      });
      writeFileSync(settingsPath, old);
      const admission = runStartupAdmission({
        ackTimeoutMs: 50,
        dataDir: join(root, "data"),
        stateDir: root,
        version: "0.15.0",
      });
      const outcome = await admission.then(
        () => true,
        () => false
      );
      expect(outcome).toBe(converts);
      expect(readFileSync(settingsPath, "utf8") !== old).toBe(converts);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test.each([
    ["0.15.0", "restoring", "b", false, false],
    ["0.15.0", "preflight", "b", false, false],
    ["0.15.0", "validating", "b", true, true],
    ["0.15.0", "restoring", "a", false, true],
    ["0.15.0", "updated", "b", false, true],
    ["0.14.0", "installing", "b", false, true],
    ["0.14.0", "restored", "b", false, true],
    ["0.14.0", "restarting", "b", false, true],
    ["", "restored", "b", false, true],
  ])(
    "nothing to convert, version %p, %s, target shape %s, acknowledged %p: starts %p",
    async (version, phase, targetShape, acknowledged, starts) => {
      const root = mkdtempSync(join(tmpdir(), "admission-shape-"));
      try {
        const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        const folder = join(root, "host-update", id);
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(root, "host-update", "transaction.json"),
          JSON.stringify({
            id,
            phase,
            recoveryProtocol: 2,
            shape: "a",
            target: "0.15.0",
            targetShape,
          })
        );
        if (acknowledged) {
          writeFileSync(join(folder, "write-boundary.ack"), JSON.stringify(id));
        }
        // The voice server, which launchd starts on its own, waits exactly when Life does.
        expect(isBeforeWriteBoundary(version, root)).toBe(!starts);
        const outcome = await runStartupAdmission({
          ackTimeoutMs: 50,
          dataDir: join(root, "data"),
          stateDir: root,
          version,
        }).then(
          () => true,
          () => false
        );
        expect(outcome).toBe(starts);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    }
  );

  test("Windows supervisorOf starts ONLY gateway during admission, blocks app()/workers on failure, and keeps same gateway on recovery", async () => {
    let allowAdmit = false;
    let appReads = 0;
    const started: string[] = [];
    const stopped: string[] = [];
    const killers = new Map<number, () => void>();
    const makeChild = (name: string): Child => {
      let resolveExit!: () => void;
      const exited = new Promise<number | null>((resolve) => {
        resolveExit = () => resolve(0);
      });
      const pid = started.length + 100;
      killers.set(pid, () => {
        stopped.push(name);
        resolveExit();
      });
      return { exited, pid };
    };

    const sup = supervisorOf({
      admit: () =>
        allowAdmit
          ? Promise.resolve()
          : Promise.reject(new Error("migration failed")),
      app: () => {
        appReads += 1;
        return Promise.resolve({
          nightlyEveryMinutes: 60,
          phonePaired: true,
          restartAfterSeconds: 5,
          started: true,
          supervised: [["gateway"], ["archive"], ["watch"]],
        });
      },
      letGoOfScreen: () => undefined,
      menu: () =>
        Promise.resolve({
          broken: false,
          rows: [],
          showExportRecordings: false,
          showTeachVoice: false,
        }),
      now: () => 1000,
      start: (name) => {
        started.push(name);
        return makeChild(name);
      },
      stop: (child) => {
        killers.get(child.pid)?.();
      },
      wait: () => Promise.resolve(),
    });

    await expect(sup.reconcile()).rejects.toThrow("migration failed");
    expect(started).toEqual(["gateway"]);
    expect(appReads).toBe(0);

    // Once admission succeeds, gateway is kept in place (not restarted!) and remaining workers launch.
    allowAdmit = true;
    await sup.reconcile();
    expect(appReads).toBe(1);
    expect(started).toEqual(["gateway", "archive", "watch"]);
    expect(stopped).toEqual([]);
    await sup.stop();
  });

  test("malformed current-version agent-service store fails verification on every retry (never passes by user_version alone)", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    mkdirSync(join(stateDir, "agent-service"), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    const storePath = join(stateDir, "agent-service", "agent-service.sqlite");
    // Stamped at current STORE_VERSION but missing required schema tables!
    const bad = new Database(storePath);
    bad.run(`pragma user_version = ${STORE_VERSION}`);
    bad.run("create table unrelated_only (id text)");
    bad.close();

    let migrateCalls = 0;
    const runMigrate = () => {
      migrateCalls += 1;
      return Promise.reject(new Error("store shape invalid"));
    };
    await expect(
      runStartupAdmission({
        dataDir,
        runAgentServiceMigrate: runMigrate,
        stateDir,
      })
    ).rejects.toThrow("store shape invalid");
    // Second retry MUST still run verification and fail (never skip because user_version === STORE_VERSION).
    await expect(
      runStartupAdmission({
        dataDir,
        runAgentServiceMigrate: runMigrate,
        stateDir,
      })
    ).rejects.toThrow("store shape invalid");
    expect(migrateCalls).toBe(2);
  });

  test("isPathInAppState blocks live APP_FOLDERS.state targets even for nested files regardless of flags", () => {
    expect(
      isPathInAppState(
        join(APP_FOLDERS.state, "agent-service", "agent-service.sqlite")
      )
    ).toBe(true);
    expect(isPathInAppState(join(APP_FOLDERS.state, "settings.json"))).toBe(
      true
    );
    expect(isPathInAppState(join(mk(), "agent-service.sqlite"))).toBe(false);
  });

  test("bootGateway recovers from transient diagnostic failure and promotes the same live listener automatically", async () => {
    const dir = mk();
    let allowPromote = false;
    let probeCalls = 0;
    const served = await bootGateway(
      () => undefined,
      {
        beforePromote: () =>
          allowPromote
            ? Promise.resolve()
            : Promise.reject(new Error("transient admission failure")),
        buildFullRoutes: () =>
          new Hono().get("/mcp", () => new Response("recovered-mcp")),
        localPort: 0,
        publicPort: 0,
        retryPromotionMs: 25,
        startBackground: false,
        stateDir: dir,
      },
      () => {
        probeCalls += 1;
        return Promise.resolve([]);
      }
    );
    expect(served?.publicPort).toBeDefined();
    try {
      const base = `http://127.0.0.1:${served?.publicPort}`;
      expect(await served?.promoted).toBe(false);
      expect(probeCalls).toBe(0);
      expect((await fetch(`${base}/mcp`)).status).toBe(401);

      allowPromote = true;
      // Wait for automatic promotion retry on the exact same listener/port.
      let promotedText = "";
      for (let i = 0; i < 40; i += 1) {
        const res = await fetch(`${base}/mcp`);
        if (res.status === 200) {
          promotedText = await res.text();
          break;
        }
        await Bun.sleep(20);
      }
      expect(promotedText).toBe("recovered-mcp");
      expect(probeCalls).toBe(1);
    } finally {
      served?.stop();
    }
  });

  test("Windows serveSetup gates API routes with 503 until startup admission completes while keeping static page reachable", async () => {
    let admitted = false;
    const setup = serveSetup(
      () => Promise.resolve({ code: 0, last: "" }),
      undefined,
      undefined,
      () => admitted
    );
    try {
      const origin = new URL(setup.url).origin;
      const auth = { authorization: `Bearer ${localKey()}` };
      // Static root still serves so single-instance detection works before admission.
      expect((await fetch(`${origin}/`)).status).toBe(200);
      // Authenticated setup APIs fail closed with 503 before admission.
      expect(
        (await fetch(`${origin}/settings`, { headers: auth })).status
      ).toBe(503);
      expect((await fetch(`${origin}/app`, { headers: auth })).status).toBe(
        503
      );

      admitted = true;
      expect(
        (await fetch(`${origin}/settings`, { headers: auth })).status
      ).toBe(200);
    } finally {
      setup.close();
    }
  });

  test("fails closed when transaction.json exists but cannot be read even with no pending migrations", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    mkdirSync(join(stateDir, "host-update"), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(stateDir, "host-update", "transaction.json"), "{");

    await expect(
      runStartupAdmission({ dataDir, stateDir, version: "0.15.0" })
    ).rejects.toThrow("The host update's journal can't be read");
  });

  test("serializes concurrent runStartupAdmission callers on host-migrations.lock so the second observes converged state", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    mkdirSync(join(stateDir, "agent-service"), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(stateDir, "settings.json"),
      JSON.stringify({
        openrouter: {
          model: "~deepseek/deepseek-pro-latest",
          speed: "balanced",
        },
      })
    );
    const storePath = join(stateDir, "agent-service", "agent-service.sqlite");
    const v8Sql = readFileSync(
      join(LIFE_CODE_DIR, "fixtures/migrations/v0.14/agent-service-v8.sql"),
      "utf8"
    );
    const seed = new Database(storePath);
    try {
      seed.run(v8Sql);
    } finally {
      seed.close();
    }

    let migrateCalls = 0;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let holdFirst!: () => void;
    const allowFirstFinish = new Promise<void>((resolve) => {
      holdFirst = resolve;
    });

    const first = runStartupAdmission({
      dataDir,
      runAgentServiceMigrate: async ({ storePath: p }) => {
        migrateCalls += 1;
        releaseFirst();
        await allowFirstFinish;
        rmSync(p, { force: true });
        const db = new Database(p, { create: true });
        try {
          db.run(`${SCHEMA}; pragma user_version = ${STORE_VERSION}`);
        } finally {
          db.close();
        }
        return true;
      },
      stateDir,
    });

    await firstEntered;
    // Second caller arrives while first holds host-migrations.lock.
    const second = runStartupAdmission({
      dataDir,
      runAgentServiceMigrate: () => {
        migrateCalls += 1;
        return Promise.resolve(true);
      },
      stateDir,
    });
    holdFirst();

    const [res1, res2] = await Promise.all([first, second]);
    expect(migrateCalls).toBe(1);
    expect(res1).toEqual({
      agentServiceMigrated: true,
      instructionsMigrated: false,
      settingsMigrated: true,
      writeBoundaryCoordinated: false,
    });
    expect(res2).toEqual({
      agentServiceMigrated: false,
      instructionsMigrated: false,
      settingsMigrated: false,
      writeBoundaryCoordinated: false,
    });
  });

  test("migrateStagedRestore runs in isolation without write-boundary coordination, policy mirrors, or git commits", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    mkdirSync(join(stateDir, "host-update"), { recursive: true });
    mkdirSync(join(dataDir, "memory"), { recursive: true });
    // Corrupt transaction.json must NOT block an isolated staged restore migration.
    writeFileSync(join(stateDir, "host-update", "transaction.json"), "{");
    writeFileSync(
      join(stateDir, "settings.json"),
      JSON.stringify({
        openrouter: {
          model: "~deepseek/deepseek-pro-latest",
          speed: "fastest",
        },
        updateChecks: false,
      })
    );
    writeFileSync(
      join(stateDir, "chat-marks.json"),
      JSON.stringify({
        archiveKinds: ["business"],
        changed: [],
        chats: {},
        people: {},
        seq: 0,
        sources: {},
      })
    );
    writeFileSync(
      join(dataDir, "memory", "instructions.jsonl"),
      `${JSON.stringify({
        at: "2026-12-10T09:00:00Z",
        effect: "tell",
        id: "ins_000000000002",
        said: "only ping for deliveries",
        schemaVersion: 1,
        scope: "all",
        text: "Only ping for deliveries.",
      })}\n`
    );

    const res = await migrateStagedRestore({ dataDir, stateDir });
    expect(res).toEqual({
      agentServiceMigrated: false,
      instructionsMigrated: true,
      settingsMigrated: true,
      writeBoundaryCoordinated: false,
    });
    // Policy mirror files are NOT written in staged mode.
    expect(existsSync(join(stateDir, "update-checks-policy.json"))).toBe(false);
    expect(existsSync(join(stateDir, "connector-origin-policy.json"))).toBe(
      false
    );
    // Instructions converted without requiring a git repo.
    const converted = OwnerInstruction.parse(
      JSON.parse(
        readFileSync(
          join(dataDir, "memory", "instructions.jsonl"),
          "utf8"
        ).trim()
      )
    );
    expect(converted.schemaVersion).toBe(2);
    // Chat marks converted cleanly too.
    const marks = ChatMarksFile.parse(
      JSON.parse(readFileSync(join(stateDir, "chat-marks.json"), "utf8"))
    );
    expect(marks.filters?.some((f) => f.id === "cf_business")).toBe(true);
  });

  test("removeCallSoundSpools deletes known spool files and empty dirs while preserving unknown files and never following symlinks", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    const machineDir = join(root, "machine");
    const outsideDir = join(root, "outside");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    const outsideFile = join(outsideDir, "precious.txt");
    writeFileSync(outsideFile, "keep-me");

    // 1. Spool with only known files -> all removed + directory removed.
    const cleanSpool = join(machineDir, "call-sound");
    mkdirSync(cleanSpool, { recursive: true });
    writeFileSync(join(cleanSpool, "sent.json"), "{}");
    writeFileSync(join(cleanSpool, "chunk.part"), "partial");
    writeFileSync(join(cleanSpool, "202612280102-1"), "pcm");

    // 2. Retired spool with a known file, an unrecognized user file, and a symlink -> only known file deleted, dir + others kept.
    const mixedSpool = join(machineDir, "call-sound.retired-1");
    mkdirSync(mixedSpool, { recursive: true });
    writeFileSync(join(mixedSpool, "202612280102-2"), "pcm");
    writeFileSync(join(mixedSpool, "user-note.txt"), "keep");
    symlinkSync(outsideFile, join(mixedSpool, "sent.json"));

    // 3. Symlinked retired spool dir -> never followed, outside target untouched.
    const linkedOutsideDir = join(root, "outside-spool");
    mkdirSync(linkedOutsideDir, { recursive: true });
    writeFileSync(join(linkedOutsideDir, "sent.json"), "do-not-delete");
    symlinkSync(linkedOutsideDir, join(machineDir, "call-sound.retired-link"));

    await runStartupAdmission({ dataDir, machineDir, stateDir });

    expect(existsSync(cleanSpool)).toBe(false);
    expect(existsSync(join(mixedSpool, "202612280102-2"))).toBe(false);
    expect(readFileSync(join(mixedSpool, "user-note.txt"), "utf8")).toBe(
      "keep"
    );
    expect(readFileSync(outsideFile, "utf8")).toBe("keep-me");
    expect(readFileSync(join(linkedOutsideDir, "sent.json"), "utf8")).toBe(
      "do-not-delete"
    );
  });

  test("convertChatMarks backs up legacy archiveKinds, preserves existing filters, is idempotent, and ignores corrupt JSON", async () => {
    const dir = mk();
    const marksPath = join(dir, "chat-marks.json");

    // 1. Corrupt JSON -> needsChatMarksConversion is false and file stays untouched.
    writeFileSync(marksPath, "{broken");
    expect(needsChatMarksConversion(marksPath)).toBe(false);
    await convertChatMarks(marksPath);
    expect(readFileSync(marksPath, "utf8")).toBe("{broken");

    // 2. Legacy archiveKinds: [] -> drops archiveKinds without adding cf_business, creates backup.
    writeFileSync(
      marksPath,
      JSON.stringify({
        archiveKinds: [],
        changed: [],
        chats: {},
        people: {},
        seq: 0,
        sources: {},
      })
    );
    expect(needsChatMarksConversion(marksPath)).toBe(true);
    await convertChatMarks(marksPath);
    expect(needsChatMarksConversion(marksPath)).toBe(false);
    const parsed = ChatMarksFile.parse(
      JSON.parse(readFileSync(marksPath, "utf8"))
    );
    expect(parsed.filters).toBeUndefined();
    const backupsAfterFirst = readdirSync(dir).filter((f) =>
      f.startsWith("chat-marks.json.before-conversion-")
    );
    expect(backupsAfterFirst).toHaveLength(1);
    // Second run is a strict no-op (no duplicate backup).
    await convertChatMarks(marksPath);
    expect(
      readdirSync(dir).filter((f) =>
        f.startsWith("chat-marks.json.before-conversion-")
      )
    ).toEqual(backupsAfterFirst);
  });
});

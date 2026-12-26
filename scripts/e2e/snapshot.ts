#!/usr/bin/env bun
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { slashed } from "@life/server/src/core/platform";
import { exec } from "@life/server/src/core/proc";
import { copyDb } from "@life/server/src/core/sqlite";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";

const GIT_TIMEOUT_MS = 5000;
const CLONE_TIMEOUT_MS = 60_000;

const STATE_DURABLE_FILES = [
  "settings.json",
  "watch/cursor.json",
  "memory/matter-deliveries.json",
] as const;

const STATE_SQLITE_DBS = [
  "agent-service/agent-service.sqlite",
  "watch/voice.sqlite",
] as const;

const STATE_DERIVED_DBS = [
  "memory/index.sqlite",
  "memory/matter-index.sqlite",
] as const;

const DATA_DURABLE_DIRS = ["truth", "memory"] as const;

const SQLITE_SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;

const isIsoDate = (value: string): boolean => !Number.isNaN(Date.parse(value));

export const SnapshotManifestSchema = z.object({
  createdAt: z.string().refine(isIsoDate, {
    message: "createdAt must be a valid ISO timestamp",
  }),
  files: z.array(
    z.object({
      bytes: z.number().int().nonnegative(),
      rel: z.string().min(1),
    })
  ),
  frozenNow: z.string().refine(isIsoDate, {
    message: "frozenNow must be a valid ISO timestamp",
  }),
  includeDerived: z.boolean(),
  schemaVersion: z.literal(1),
});

export type SnapshotManifest = z.infer<typeof SnapshotManifestSchema>;
export type SnapshotManifestEntry = SnapshotManifest["files"][number];

export interface CreateSnapshotOptions {
  frozenNow: string;
  includeDerived?: boolean;
  outDir: string;
  sourceDataDir: string;
  sourceMachineDir: string;
  sourceStateDir: string;
}

export interface RestoreSnapshotOptions {
  snapshotDir: string;
  targetDir: string;
}

export interface RestoredSnapshot {
  dataDir: string;
  env: {
    LIFE_MACHINE_DIR: string;
    LIFE_NOW: string;
    LIFE_OWNER_DATA_DIR: string;
    LIFE_STATE_DIR: string;
  };
  machineDir: string;
  stateDir: string;
}

const isExcludedName = (name: string): boolean =>
  name === "backup-staging" ||
  name.endsWith(".lock") ||
  name.endsWith(".stamp") ||
  SQLITE_SIDECAR_SUFFIXES.some((suffix) => name.endsWith(suffix));

const isExcludedRelPath = (rel: string): boolean => {
  const normalized = slashed(rel);
  if (
    normalized === "agent-service/t3" ||
    normalized.startsWith("agent-service/t3/")
  ) {
    return true;
  }
  return normalized.split("/").some(isExcludedName);
};

const assertExistingDir = (label: string, dir: string): string => {
  const resolved = resolve(dir);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`${label} does not exist or is not a directory: ${dir}`);
  }
  return resolved;
};

const nearestExistingDir = (target: string): string => {
  let cur = resolve(target);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) {
      return cur;
    }
    cur = parent;
  }
  return statSync(cur).isDirectory() ? cur : dirname(cur);
};

const assertNotInGitRepoWithRemote = async (outDir: string): Promise<void> => {
  const probe = nearestExistingDir(outDir);
  const top = await exec(["git", "-C", probe, "rev-parse", "--show-toplevel"], {
    timeout: GIT_TIMEOUT_MS,
  });
  if (top.code !== 0) {
    return;
  }
  const repoRoot = top.stdout.trim();
  if (repoRoot === "") {
    return;
  }
  const remotes = await exec(["git", "-C", repoRoot, "remote"], {
    timeout: GIT_TIMEOUT_MS,
  });
  if (remotes.code === 0 && remotes.stdout.trim() !== "") {
    throw new Error(
      `Refusing to write snapshot inside a git repository with a remote: ${outDir}`
    );
  }
};

const copyTreeFiltered = (
  srcRoot: string,
  srcDir: string,
  dstDir: string
): void => {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const relFromRoot = slashed(relative(srcRoot, srcPath));
    if (isExcludedRelPath(relFromRoot)) {
      continue;
    }
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeFiltered(srcRoot, srcPath, dstPath);
    } else if (entry.isFile()) {
      mkdirSync(dirname(dstPath), { recursive: true });
      if (entry.name.endsWith(".sqlite")) {
        copyDb(srcPath, dstPath);
      } else {
        copyFileSync(srcPath, dstPath);
      }
    }
  }
};

const copySqliteIfPresent = (src: string, dst: string): void => {
  if (!existsSync(src) || !statSync(src).isFile()) {
    return;
  }
  mkdirSync(dirname(dst), { recursive: true });
  copyDb(src, dst);
};

const collectManifestFiles = (
  root: string,
  dir: string,
  out: SnapshotManifestEntry[]
): void => {
  if (!existsSync(dir)) {
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectManifestFiles(root, abs, out);
    } else if (entry.isFile()) {
      out.push({
        bytes: statSync(abs).size,
        rel: slashed(relative(root, abs)),
      });
    }
  }
};

/**
 * Creates a deterministic, self-contained Life snapshot at `outDir` with SQLite DBs cleanly
 * vacuumed via `VACUUM INTO` (no `-wal`/`-shm`/`-journal` sidecars) and a validated `manifest.json`.
 */
export async function createSnapshot(
  options: CreateSnapshotOptions
): Promise<SnapshotManifest> {
  if (!isIsoDate(options.frozenNow)) {
    throw new Error(`Invalid frozenNow timestamp: ${options.frozenNow}`);
  }
  const sourceDataDir = assertExistingDir(
    "sourceDataDir",
    options.sourceDataDir
  );
  const sourceStateDir = assertExistingDir(
    "sourceStateDir",
    options.sourceStateDir
  );
  const sourceMachineDir = assertExistingDir(
    "sourceMachineDir",
    options.sourceMachineDir
  );

  const outDir = resolve(options.outDir);
  await assertNotInGitRepoWithRemote(outDir);

  if (existsSync(outDir)) {
    if (!statSync(outDir).isDirectory()) {
      throw new Error(`outDir exists and is not a directory: ${outDir}`);
    }
    if (readdirSync(outDir).length > 0) {
      throw new Error(`outDir already exists and is not empty: ${outDir}`);
    }
  }

  const includeDerived = options.includeDerived ?? false;
  const outData = join(outDir, "data");
  const outState = join(outDir, "state");
  const outMachine = join(outDir, "machine");
  mkdirSync(outData, { recursive: true });
  mkdirSync(outState, { recursive: true });
  mkdirSync(outMachine, { recursive: true });

  // 1. Copy durable data/ directories (`truth/`, `memory/`).
  for (const sub of DATA_DURABLE_DIRS) {
    const src = join(sourceDataDir, sub);
    if (existsSync(src) && statSync(src).isDirectory()) {
      copyTreeFiltered(sourceDataDir, src, join(outData, sub));
    }
  }

  // 2. Copy durable state/ JSON files.
  for (const rel of STATE_DURABLE_FILES) {
    if (isExcludedRelPath(rel)) {
      continue;
    }
    const src = join(sourceStateDir, rel);
    if (existsSync(src) && statSync(src).isFile()) {
      const dst = join(outState, rel);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
  }

  // 3. Copy state/ SQLite databases via VACUUM INTO (strips WAL/SHM/journal sidecars).
  const stateDbs: readonly string[] = includeDerived
    ? [...STATE_SQLITE_DBS, ...STATE_DERIVED_DBS]
    : STATE_SQLITE_DBS;
  for (const rel of stateDbs) {
    copySqliteIfPresent(join(sourceStateDir, rel), join(outState, rel));
  }

  // 4. Copy machine/archive/*.sqlite via VACUUM INTO.
  const srcArchiveDir = join(sourceMachineDir, "archive");
  if (existsSync(srcArchiveDir) && statSync(srcArchiveDir).isDirectory()) {
    for (const entry of readdirSync(srcArchiveDir, { withFileTypes: true })) {
      if (
        entry.isFile() &&
        entry.name.endsWith(".sqlite") &&
        !isExcludedName(entry.name)
      ) {
        copySqliteIfPresent(
          join(srcArchiveDir, entry.name),
          join(outMachine, "archive", entry.name)
        );
      }
    }
  }

  const files: SnapshotManifestEntry[] = [];
  collectManifestFiles(outDir, outData, files);
  collectManifestFiles(outDir, outState, files);
  collectManifestFiles(outDir, outMachine, files);
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const manifest: SnapshotManifest = SnapshotManifestSchema.parse({
    createdAt: clock().toISOString(),
    files,
    frozenNow: options.frozenNow,
    includeDerived,
    schemaVersion: 1,
  });

  writeFileSync(
    join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  return manifest;
}

const cloneDirFast = async (src: string, dst: string): Promise<void> => {
  if (existsSync(dst)) {
    rmSync(dst, { force: true, recursive: true });
  }
  if (process.platform === "darwin") {
    const res = await exec(["cp", "-cR", src, dst], {
      timeout: CLONE_TIMEOUT_MS,
    });
    if (res.code === 0) {
      return;
    }
    rmSync(dst, { force: true, recursive: true });
  } else if (process.platform === "linux") {
    const res = await exec(["cp", "--reflink=auto", "-R", src, dst], {
      timeout: CLONE_TIMEOUT_MS,
    });
    if (res.code === 0) {
      return;
    }
    rmSync(dst, { force: true, recursive: true });
  }
  cpSync(src, dst, { recursive: true });
};

/**
 * Restores a validated snapshot into `targetDir` using the fastest copy-on-write clone available
 * (`cp -cR` on macOS APFS, `cp --reflink=auto -R` on Linux, fallback `cpSync`) and returns the
 * isolated paths and environment variables (`LIFE_NOW` set to `manifest.frozenNow`).
 */
export async function restoreSnapshot(
  options: RestoreSnapshotOptions
): Promise<RestoredSnapshot> {
  const snapshotDir = assertExistingDir("snapshotDir", options.snapshotDir);
  const manifestPath = join(snapshotDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Snapshot manifest not found: ${manifestPath}`);
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid JSON in snapshot manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  const manifest = SnapshotManifestSchema.parse(rawManifest);

  const targetDir = resolve(options.targetDir);
  mkdirSync(targetDir, { recursive: true });

  for (const sub of ["data", "state", "machine"] as const) {
    const src = join(snapshotDir, sub);
    const dst = join(targetDir, sub);
    if (existsSync(src) && statSync(src).isDirectory()) {
      await cloneDirFast(src, dst);
    } else {
      mkdirSync(dst, { recursive: true });
    }
  }

  const dataDir = join(targetDir, "data");
  const stateDir = join(targetDir, "state");
  const machineDir = join(targetDir, "machine");

  return {
    dataDir,
    env: {
      LIFE_MACHINE_DIR: machineDir,
      LIFE_NOW: manifest.frozenNow,
      LIFE_OWNER_DATA_DIR: dataDir,
      LIFE_STATE_DIR: stateDir,
    },
    machineDir,
    stateDir,
  };
}

const USAGE = `Usage:
  bun scripts/e2e/snapshot.ts create --data <dir> --state <dir> --machine <dir> --out <dir> --frozen-now <iso> [--include-derived]
  bun scripts/e2e/snapshot.ts restore --snapshot <dir> --target <dir>`;

const requireOption = (name: string, value: string | undefined): string => {
  if (value === undefined || value === "") {
    process.stderr.write(`Missing required option --${name}\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      data: { type: "string" },
      "frozen-now": { type: "string" },
      "include-derived": { default: false, type: "boolean" },
      machine: { type: "string" },
      out: { type: "string" },
      snapshot: { type: "string" },
      state: { type: "string" },
      target: { type: "string" },
    },
    usage: USAGE,
  });

  const command = positionals[0];
  if (command === "create") {
    const manifest = await createSnapshot({
      frozenNow: requireOption("frozen-now", values["frozen-now"]),
      includeDerived: values["include-derived"],
      outDir: requireOption("out", values.out),
      sourceDataDir: requireOption("data", values.data),
      sourceMachineDir: requireOption("machine", values.machine),
      sourceStateDir: requireOption("state", values.state),
    });
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } else if (command === "restore") {
    const restored = await restoreSnapshot({
      snapshotDir: requireOption("snapshot", values.snapshot),
      targetDir: requireOption("target", values.target),
    });
    process.stdout.write(`${JSON.stringify(restored, null, 2)}\n`);
  } else {
    process.stderr.write(`Unknown command: ${command ?? "(none)"}\n${USAGE}\n`);
    process.exit(2);
  }
}

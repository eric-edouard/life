// Content-verified mtime persistence for hosted Swift build caches.
// `actions/checkout` resets tracked file mtimes to now, forcing `swiftbuild` and `xcodebuild`
// to recompile unchanged files after restoring `.build` and `DerivedData`. Restoring cached
// nanosecond mtimes only when file SHA-256s match (and directory mtimes only when the entire
// subtree is unchanged) keeps incremental builds fast and sound.
import { dlopen, FFIType, ptr } from "bun:ffi";
import {
  mkdir,
  readdir,
  readFile,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { git } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";

const MANIFEST_VERSION_V1 = 1;
const MANIFEST_VERSION = 2;
const MS_PER_SECOND = 1000;
const NS_PER_SECOND = 1_000_000_000n;
const NS_PER_MS = 1_000_000n;
const DARWIN_AT_FDCWD = -2;
const DEFAULT_MTIMES_PATH = ".build/swift-cache-mtimes.json";
const SWIFT_MTIME_PREFIXES = [
  "apps/ios/",
  "apps/mac/",
  "assets/fonts/",
] as const;
const GENERATED_PROJECT_PATHS = ["apps/ios/Life.xcodeproj/project.pbxproj"];
const SCHEMES_DIR = "apps/ios/Life.xcodeproj/xcshareddata/xcschemes";
const ASSET_BUNDLE_SUFFIXES = [".xcassets", ".icon"] as const;

const mtimeEntryV1Schema = z.object({
  mtimeMs: z.number(),
  sha256: z.string().min(1),
});

const mtimeEntryV2Schema = z.object({
  mtimeNs: z.string().regex(/^\d+$/u),
  sha256: z.string().min(1),
});

const mtimeManifestV1Schema = z.object({
  files: z.record(z.string(), mtimeEntryV1Schema),
  version: z.literal(MANIFEST_VERSION_V1),
});

const mtimeManifestV2Schema = z.object({
  dirs: z.record(z.string(), z.string().regex(/^\d+$/u)).default({}),
  files: z.record(z.string(), mtimeEntryV2Schema),
  version: z.literal(MANIFEST_VERSION),
});

const mtimeManifestSchema = z.union([
  mtimeManifestV2Schema,
  mtimeManifestV1Schema,
]);

type MtimeEntry = z.infer<typeof mtimeEntryV2Schema>;
type MtimeManifest = z.infer<typeof mtimeManifestV2Schema>;
type AnyMtimeManifest = z.infer<typeof mtimeManifestSchema>;

interface RestoreSummary {
  dirsRestored?: number;
  restored: number;
  skipped: number;
}

const loadDarwinUtimensat = ():
  | ((
      fd: number,
      path: Buffer,
      times: ReturnType<typeof ptr>,
      flag: number
    ) => number)
  | undefined => {
  if (process.platform !== "darwin") {
    return undefined;
  }
  try {
    const lib = dlopen("libSystem.B.dylib", {
      utimensat: {
        args: [FFIType.i32, FFIType.cstring, FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
    });
    return lib.symbols.utimensat;
  } catch {
    return undefined;
  }
};

const darwinUtimensat = loadDarwinUtimensat();

const setExactMtimeNs = async (
  fullPath: string,
  mtimeNs: bigint
): Promise<void> => {
  if (darwinUtimensat) {
    const sec = mtimeNs / NS_PER_SECOND;
    const nsec = mtimeNs % NS_PER_SECOND;
    const times = new BigInt64Array([sec, nsec, sec, nsec]);
    const rc = darwinUtimensat(
      DARWIN_AT_FDCWD,
      Buffer.from(`${fullPath}\0`),
      ptr(times),
      0
    );
    if (rc === 0) {
      return;
    }
  }
  const seconds = Number(mtimeNs) / Number(NS_PER_SECOND);
  await utimes(fullPath, seconds, seconds);
};

const isMtimeTarget = (path: string): boolean =>
  SWIFT_MTIME_PREFIXES.some((prefix: string): boolean =>
    path.startsWith(prefix)
  );

const isAssetBundleSegment = (segment: string): boolean =>
  ASSET_BUNDLE_SUFFIXES.some((suffix: string): boolean =>
    segment.endsWith(suffix)
  );

const collectAssetBundleDirs = (filePaths: readonly string[]): string[] => {
  const dirs = new Set<string>();
  for (const relPath of filePaths) {
    const parts = relPath.split("/");
    const bundleIdx = parts.findIndex(isAssetBundleSegment);
    if (bundleIdx === -1) {
      continue;
    }
    for (let i = bundleIdx; i < parts.length - 1; i += 1) {
      dirs.add(parts.slice(0, i + 1).join("/"));
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
};

const listCandidatePaths = async (cwd: string): Promise<string[]> => {
  const tracked = git(cwd, ["ls-files", "--", ...SWIFT_MTIME_PREFIXES]);
  const paths = new Set<string>();
  if (tracked.exitCode === 0) {
    for (const line of tracked.stdout.toString().split("\n")) {
      const trimmed = line.trim();
      if (trimmed && isMtimeTarget(trimmed)) {
        paths.add(trimmed);
      }
    }
  }
  for (const extra of GENERATED_PROJECT_PATHS) {
    paths.add(extra);
  }
  try {
    const entries = await readdir(join(cwd, SCHEMES_DIR));
    for (const entry of entries) {
      if (entry.endsWith(".xcscheme")) {
        paths.add(`${SCHEMES_DIR}/${entry}`);
      }
    }
  } catch {
    // Generated schemes directory may not exist yet before xcodegen runs.
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
};

const readEntry = async (
  cwd: string,
  relPath: string
): Promise<MtimeEntry | undefined> => {
  const fullPath = join(cwd, relPath);
  try {
    const [info, bytes] = await Promise.all([
      stat(fullPath, { bigint: true }),
      readFile(fullPath),
    ]);
    if (!info.isFile()) {
      return undefined;
    }
    return {
      mtimeNs: info.mtimeNs.toString(),
      sha256: sha256Hex(bytes),
    };
  } catch {
    return undefined;
  }
};

const readDirMtimeNs = async (
  cwd: string,
  relPath: string
): Promise<string | undefined> => {
  try {
    const info = await stat(join(cwd, relPath), { bigint: true });
    return info.isDirectory() ? info.mtimeNs.toString() : undefined;
  } catch {
    return undefined;
  }
};

/** Records SHA-256 and nanosecond mtime for Swift build inputs and asset-catalog directories. */
const saveSwiftCacheMtimes = async (
  cwd = ".",
  manifestPath = DEFAULT_MTIMES_PATH
): Promise<{ dirsSaved?: number; saved: number }> => {
  const candidates = await listCandidatePaths(cwd);
  const pairs = await Promise.all(
    candidates.map(
      async (
        relPath: string
      ): Promise<readonly [string, MtimeEntry | undefined]> => [
        relPath,
        await readEntry(cwd, relPath),
      ]
    )
  );
  const validPairs = pairs.filter(
    (pair): pair is readonly [string, MtimeEntry] => pair[1] !== undefined
  );
  const files: Record<string, MtimeEntry> = Object.fromEntries(validPairs);
  const assetDirs = collectAssetBundleDirs(validPairs.map(([path]) => path));
  const dirPairs = await Promise.all(
    assetDirs.map(
      async (
        relPath: string
      ): Promise<readonly [string, string | undefined]> => [
        relPath,
        await readDirMtimeNs(cwd, relPath),
      ]
    )
  );
  const validDirs = dirPairs.filter(
    (pair): pair is readonly [string, string] => pair[1] !== undefined
  );
  const dirs: Record<string, string> = Object.fromEntries(validDirs);
  const fullManifest = join(cwd, manifestPath);
  await mkdir(dirname(fullManifest), { recursive: true });
  const payload: MtimeManifest = { dirs, files, version: MANIFEST_VERSION };
  await writeFile(fullManifest, JSON.stringify(payload));
  return { dirsSaved: validDirs.length, saved: validPairs.length };
};

const parseManifest = (raw: string): AnyMtimeManifest | undefined => {
  try {
    const parsed = mtimeManifestSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

const listSubtreeFiles = async (
  cwd: string,
  relDir: string
): Promise<string[] | undefined> => {
  try {
    const out: string[] = [];
    const stack = [relDir];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        continue;
      }
      const entries = await readdir(join(cwd, current), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        const child = `${current}/${entry.name}`;
        if (entry.isDirectory()) {
          stack.push(child);
        } else if (entry.isFile()) {
          out.push(child);
        }
      }
    }
    return out;
  } catch {
    return undefined;
  }
};

const hasDirtyDescendant = (
  changedOrMissingFiles: ReadonlySet<string>,
  prefix: string
): boolean => {
  for (const bad of changedOrMissingFiles) {
    if (bad.startsWith(prefix)) {
      return true;
    }
  }
  return false;
};

const restoreAssetBundleDirs = async (
  cwd: string,
  dirs: Record<string, string>,
  restoredFiles: ReadonlySet<string>,
  changedOrMissingFiles: ReadonlySet<string>
): Promise<number> => {
  const dirEntries = Object.entries(dirs).sort(
    ([a], [b]) => b.split("/").length - a.split("/").length
  );
  let restoredCount = 0;
  for (const [relDir, mtimeNsStr] of dirEntries) {
    if (hasDirtyDescendant(changedOrMissingFiles, `${relDir}/`)) {
      continue;
    }
    const onDiskFiles = await listSubtreeFiles(cwd, relDir);
    if (
      !onDiskFiles ||
      onDiskFiles.some((file: string): boolean => !restoredFiles.has(file))
    ) {
      continue;
    }
    try {
      await setExactMtimeNs(join(cwd, relDir), BigInt(mtimeNsStr));
      restoredCount += 1;
    } catch {
      // Ignore vanished directories.
    }
  }
  return restoredCount;
};

/** Restores cached nanosecond mtimes only for files whose on-disk SHA-256 matches the saved manifest. */
const restoreSwiftCacheMtimes = async (
  cwd = ".",
  manifestPath = DEFAULT_MTIMES_PATH
): Promise<RestoreSummary> => {
  let raw: string;
  try {
    raw = await readFile(join(cwd, manifestPath), "utf8");
  } catch {
    return { restored: 0, skipped: 0 };
  }
  const manifest = parseManifest(raw);
  if (!manifest) {
    return { restored: 0, skipped: 0 };
  }
  const entries: [string, { mtimeNs: bigint; sha256: string }][] =
    manifest.version === MANIFEST_VERSION
      ? Object.entries(manifest.files).map(([relPath, entry]) => [
          relPath,
          { mtimeNs: BigInt(entry.mtimeNs), sha256: entry.sha256 },
        ])
      : Object.entries(manifest.files).map(([relPath, entry]) => [
          relPath,
          {
            mtimeNs: BigInt(Math.trunc(entry.mtimeMs)) * NS_PER_MS,
            sha256: entry.sha256,
          },
        ]);

  const restoredFiles = new Set<string>();
  const changedOrMissing = new Set<string>();
  await Promise.all(
    entries.map(async ([relPath, expected]): Promise<void> => {
      const fullPath = join(cwd, relPath);
      try {
        const bytes = await readFile(fullPath);
        if (sha256Hex(bytes) !== expected.sha256) {
          changedOrMissing.add(relPath);
          return;
        }
        if (manifest.version === MANIFEST_VERSION) {
          await setExactMtimeNs(fullPath, expected.mtimeNs);
        } else {
          const seconds = Number(expected.mtimeNs / NS_PER_MS) / MS_PER_SECOND;
          await utimes(fullPath, seconds, seconds);
        }
        restoredFiles.add(relPath);
      } catch {
        changedOrMissing.add(relPath);
      }
    })
  );

  const dirsRestored =
    manifest.version === MANIFEST_VERSION &&
    Object.keys(manifest.dirs).length > 0
      ? await restoreAssetBundleDirs(
          cwd,
          manifest.dirs,
          restoredFiles,
          changedOrMissing
        )
      : 0;

  const summary: RestoreSummary = {
    restored: restoredFiles.size,
    skipped: changedOrMissing.size,
  };
  if (dirsRestored > 0) {
    summary.dirsRestored = dirsRestored;
  }
  return summary;
};

if (import.meta.main) {
  const {
    positionals: [mode],
    values,
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      manifest: { type: "string" },
    },
    usage:
      "Usage: bun scripts/gates/swift-cache-mtimes.ts <save|restore> [--manifest <path>]",
  });
  const trimmedManifest = values.manifest?.trim();
  const manifestPath =
    trimmedManifest !== undefined && trimmedManifest !== ""
      ? trimmedManifest
      : DEFAULT_MTIMES_PATH;
  if (mode === "save") {
    const { dirsSaved = 0, saved } = await saveSwiftCacheMtimes(
      ".",
      manifestPath
    );
    process.stdout.write(
      `Saved Swift cache mtimes for ${saved} files and ${dirsSaved} asset directories to ${manifestPath}\n`
    );
  } else if (mode === "restore") {
    const {
      dirsRestored = 0,
      restored,
      skipped,
    } = await restoreSwiftCacheMtimes(".", manifestPath);
    process.stdout.write(
      `Restored Swift cache mtimes for ${restored} unchanged files and ${dirsRestored} asset directories (${skipped} changed or missing)\n`
    );
  } else {
    throw new Error(`Unknown mode: ${mode ?? "(missing)"}`);
  }
}

export type { MtimeEntry, MtimeManifest, RestoreSummary };
export {
  DEFAULT_MTIMES_PATH,
  restoreSwiftCacheMtimes,
  SWIFT_MTIME_PREFIXES,
  saveSwiftCacheMtimes,
};

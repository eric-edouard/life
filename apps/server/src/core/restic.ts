import { z } from "zod";

import { HOUR } from "./clock";

// Shared restic exit-code interpretation, snapshot qualification and retention arguments for Life and Voice.

// An older restic's words for a repository that isn't there; 0.17 on answers exit 10.
const NO_REPOSITORY = /repository does not exist|unable to open config file/i;

/** Which component created a snapshot: kept apart by both `--host` and `--tag`. */
export type ResticComponent = "life" | "voice";

/** Added only after `restic backup` exits 0 so partial exit-3 snapshots never displace complete retention slots. */
export const RESTIC_COMPLETE_TAG = "complete";

/** Tag for permanent voice raw-pack cold snapshots (never selected by Sunday's `daily` forget rule). */
export const RESTIC_COLD_PACKS_TAG = "cold-packs";

/** Exit code restic returns when a snapshot was written without one or more unreadable source files. */
export const RESTIC_PARTIAL_EXIT = 3;

export const RESTIC_INCOMPLETE_ERROR =
  "restic backup: the snapshot is incomplete, some files could not be read";

export const RESTIC_CHECK_ARGS = ["check", "--read-data-subset=5%"];

/** A repository restic reads from a path on this computer, not a backend (`s3:`, `b2:`, `rest:`…). Pure. */
export const isLocalRepository = (repository: string): boolean =>
  repository.startsWith("/") ||
  repository.startsWith("./") ||
  repository.startsWith("../") ||
  /^[A-Za-z]:[\\/]/.test(repository) ||
  repository.startsWith("\\\\") ||
  !repository.includes(":");

/**
 * Whether `restic cat config` found no repository at `RESTIC_REPOSITORY`: it has to be made (`restic init`) before the
 * first snapshot. Any other failure is a real one, kept and reported like the rest.
 */
export const isNoResticRepository = (code: number, stderr: string) =>
  code === 10 || NO_REPOSITORY.test(stderr);

/** Arguments for `restic backup` of one component (`complete` is added separately only after exit 0). */
export const resticBackupArgs = (
  component: ResticComponent,
  staging: string,
  { json = true } = {}
) => [
  "backup",
  ...(json ? ["--json"] : []),
  "--quiet",
  "--tag",
  "daily",
  "--tag",
  component,
  "--host",
  component,
  "--ignore-inode",
  "--ignore-ctime",
  staging,
];

/** Arguments to mark a finished exit-0 snapshot as complete so retention and restore can select only verified copies. */
export const resticCompleteTagArgs = (snapshotId: string) => [
  "tag",
  "--add",
  RESTIC_COMPLETE_TAG,
  snapshotId,
];

/**
 * Arguments for a permanent cold-pack snapshot of voice raw packs (`--tag cold-packs`, never `daily`),
 * excluded from Sunday's `resticForgetArgs("voice")` retention rule so packs stay in restic forever.
 */
export const resticColdPackBackupArgs = (
  staging: string,
  { json = true } = {}
) => [
  "backup",
  ...(json ? ["--json"] : []),
  "--quiet",
  "--tag",
  RESTIC_COLD_PACKS_TAG,
  "--tag",
  "voice",
  "--host",
  "voice",
  "--ignore-inode",
  "--ignore-ctime",
  staging,
];

/** Arguments to verify that a snapshot exists and is readable in the repository. */
export const resticSnapshotArgs = (snapshotId: string) => [
  "snapshots",
  snapshotId,
];

/** Sunday retention arguments scoped to one component's complete snapshots alone. */
export const resticForgetArgs = (component: ResticComponent) => [
  "forget",
  "--host",
  component,
  "--tag",
  `daily,${component},${RESTIC_COMPLETE_TAG}`,
  "--group-by",
  "host,tags",
  "--keep-daily",
  "14",
  "--keep-weekly",
  "8",
  "--keep-monthly",
  "24",
  "--prune",
];

/** Interprets `restic backup`'s exit code: only exit 0 is complete; exit 3 is partial and never complete. */
export function interpretResticBackup(
  code: number,
  stderr: string
): { complete: boolean; error?: string; partial: boolean } {
  if (code === 0) {
    return { complete: true, partial: false };
  }
  if (code === RESTIC_PARTIAL_EXIT) {
    return { complete: false, error: RESTIC_INCOMPLETE_ERROR, partial: true };
  }
  return {
    complete: false,
    error: `restic backup: ${stderr.trim().slice(-300)}`,
    partial: false,
  };
}

const ResticSummarySchema = z.looseObject({
  backup_end: z.string().optional(),
  data_added: z.number().optional(),
  message_type: z.string().optional(),
  snapshot_id: z.string().min(1),
  total_bytes_processed: z.number().optional(),
});

export type ResticSummary = z.infer<typeof ResticSummarySchema>;

/** Scans stdout lines from the end for the last JSON summary object carrying a non-empty `snapshot_id`. */
export function parseResticSummary(stdout: string): ResticSummary | undefined {
  const lines = stdout.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (typeof line !== "string" || line === "") {
      continue;
    }
    try {
      const parsed = ResticSummarySchema.safeParse(JSON.parse(line));
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      // Ignore trailing non-JSON diagnostics and continue scanning upward.
    }
  }
  return undefined;
}

/** A snapshot entry returned by `restic snapshots --json`. */
export const ResticSnapshot = z.object({
  id: z.string().min(1),
  original: z.string().optional(),
  time: z.string().optional(),
});
export type ResticSnapshot = z.infer<typeof ResticSnapshot>;

const ResticSnapshotList = z.array(ResticSnapshot);
const timeOf = (s: ResticSnapshot) =>
  s.time !== undefined ? Date.parse(s.time) || 0 : 0;

/** Parses `restic snapshots --json` stdout, sorted newest-first by `time` (undefined on malformed JSON). */
export function parseResticSnapshots(
  stdout: string
): ResticSnapshot[] | undefined {
  try {
    const parsed = ResticSnapshotList.safeParse(JSON.parse(stdout));
    return parsed.success
      ? parsed.data.toSorted((a, b) => timeOf(b) - timeOf(a))
      : undefined;
  } catch {
    return undefined;
  }
}

/** Lists and parses `restic snapshots --json` sorted newest-first; returns undefined on non-zero exit or bad JSON. */
export async function listResticSnapshots(
  resticBin: string,
  env: Record<string, string | undefined>,
  filter: { host: string; tags: string },
  runExec: (
    cmd: string[],
    options: { env: Record<string, string | undefined>; timeout: number }
  ) => Promise<{ code: number; stdout: string }>
): Promise<ResticSnapshot[] | undefined> {
  const listed = await runExec(
    [
      resticBin,
      "snapshots",
      "--json",
      "--host",
      filter.host,
      "--tag",
      filter.tags,
    ],
    { env, timeout: HOUR }
  );
  return listed.code === 0 ? parseResticSnapshots(listed.stdout) : undefined;
}

/**
 * Parses `restic tag --json` stdout for the replacement `new_snapshot_id` (`restic tag` rewrites
 * a snapshot under a new ID and removes the old ID). Falls back to `originalId` if unchanged.
 */
export function parseResticTaggedSnapshotId(
  stdout: string,
  originalId: string
): string {
  for (const rawLine of stdout.trim().split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "new_snapshot_id" in parsed &&
        typeof parsed.new_snapshot_id === "string" &&
        parsed.new_snapshot_id.length > 0
      ) {
        return parsed.new_snapshot_id;
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return originalId;
}

/** Matches a rewritten snapshot record in `restic snapshots --json` by its `original` ID. */
export function matchTaggedSnapshotId(
  stdout: string,
  originalId: string
): string | undefined {
  return parseResticSnapshots(stdout)?.find((s) => s.original === originalId)
    ?.id;
}

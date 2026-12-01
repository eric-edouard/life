// Shared restic exit-code interpretation, snapshot qualification and retention arguments for Life and Voice.

// An older restic's words for a repository that isn't there; 0.17 on answers exit 10.
const NO_REPOSITORY = /repository does not exist|unable to open config file/i;

/** Which component created a snapshot: kept apart by both `--host` and `--tag`. */
export type ResticComponent = "life" | "voice";

/** Added only after `restic backup` exits 0 so partial exit-3 snapshots never displace complete retention slots. */
export const RESTIC_COMPLETE_TAG = "complete";

/** Exit code restic returns when a snapshot was written without one or more unreadable source files. */
export const RESTIC_PARTIAL_EXIT = 3;

export const RESTIC_INCOMPLETE_ERROR =
  "restic backup: the snapshot is incomplete, some files could not be read";

export const RESTIC_CHECK_ARGS = ["check", "--read-data-subset=5%"];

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

export interface ResticSummary {
  backup_end?: string;
  data_added?: number;
  snapshot_id: string;
  total_bytes_processed?: number;
}

/** Scans stdout lines from the end for the last JSON summary object carrying a non-empty `snapshot_id`. */
export function parseResticSummary(stdout: string): ResticSummary | undefined {
  const lines = stdout.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Partial<ResticSummary>;
      if (typeof parsed.snapshot_id === "string" && parsed.snapshot_id) {
        return parsed as ResticSummary;
      }
    } catch {
      // Ignore trailing non-JSON diagnostics and continue scanning upward.
    }
  }
  return undefined;
}

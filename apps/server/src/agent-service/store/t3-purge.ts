import { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { EMBEDDED_T3_BASE } from "../../core/paths";

// With patch 0019 ProjectionMaintenance writes this title last. Both RPC projection paths hide
// deleted rows immediately, even while the outbox still holds the purge.
export function isT3ThreadPurged(
  threadId: string,
  accepted: boolean,
  base = EMBEDDED_T3_BASE
): boolean {
  try {
    const db = new Database(join(base, "userdata", "statev2.sqlite"), {
      readonly: true,
    });
    try {
      db.run("PRAGMA busy_timeout=100");
      const row = db
        .query<{ done: number }, [string, number]>(`select
 not exists(select 1 from orchestration_v2_projection_messages where thread_id=?1)
 and not exists(select 1 from orchestration_v2_projection_provider_sessions
   where thread_id=?1 and json_extract(payload_json,'$.lastError') is not null)
 and coalesce((select case when deleted_at is not null and title='Deleted thread' then 1 else 0 end
 from orchestration_v2_projection_threads where thread_id=?1),?2) as done`)
        .get(threadId, Number(accepted));
      return row?.done === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Matches T3's `toSafeThreadAttachmentSegment` so every file and sidecar of `threadId` is found by prefix. */
export function t3ThreadAttachmentSegment(threadId: string): string | null {
  const segment = threadId
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/giu, "-")
    .replaceAll(/-+/gu, "-")
    .replaceAll(/^[-_]+|[-_]+$/gu, "")
    .slice(0, 80)
    .replaceAll(/[-_]+$/gu, "");
  if (segment.length === 0) return null;
  return segment === "pending" ? "_pending" : segment;
}

const t3AttachmentsDir = (base: string) =>
  join(base, "userdata", "attachments");

/** Matches T3's `<segment>-<uuid>` attachment filename shape (including `-ext`, `.ext`, sidecars, and `.part`). */
const THREAD_FILE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[-.]|$)/iu;

const isThreadAttachmentEntry = (entry: string, prefix: string) =>
  entry.startsWith(prefix) && THREAD_FILE_UUID.test(entry.slice(prefix.length));

/** Deletes every attachment and sidecar belonging to `threadId` in T3's attachments folder; true when none remain. */
export function purgeT3ThreadFiles(
  threadId: string,
  base = EMBEDDED_T3_BASE
): boolean {
  const segment = t3ThreadAttachmentSegment(threadId);
  if (segment === null) return false;
  const dir = t3AttachmentsDir(base);
  if (!existsSync(dir)) return true;
  const prefix = `${segment}-`;
  try {
    for (const entry of readdirSync(dir)) {
      if (isThreadAttachmentEntry(entry, prefix)) {
        rmSync(join(dir, entry), { force: true });
      }
    }
    return !readdirSync(dir).some((entry) =>
      isThreadAttachmentEntry(entry, prefix)
    );
  } catch {
    return false;
  }
}

/** Deletes pending upload originals (and sidecars / partials) named in `ids`; returns any ids that still have files on disk. */
export function purgeT3PendingUploads(
  ids: readonly string[],
  base = EMBEDDED_T3_BASE
): string[] {
  const pending = ids.filter((id) => id.startsWith("pending-"));
  if (pending.length === 0) return [];
  const dir = t3AttachmentsDir(base);
  if (!existsSync(dir)) return [];
  try {
    const entries = readdirSync(dir);
    for (const id of pending) {
      for (const entry of entries) {
        if (entry === id || entry.startsWith(`${id}.`)) {
          rmSync(join(dir, entry), { force: true });
        }
      }
    }
    const after = readdirSync(dir);
    return pending.filter((id) =>
      after.some((entry) => entry === id || entry.startsWith(`${id}.`))
    );
  } catch {
    return pending;
  }
}

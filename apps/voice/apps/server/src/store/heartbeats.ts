import type { z } from "@hono/zod-openapi";
import type { Db } from "@voice/db";
import { heartbeats } from "@voice/db/schema";
import { and, asc, desc, isNotNull, lte, sql } from "drizzle-orm";
import type { Heartbeat, HeartbeatUpload } from "../shared/device-reports";
import { DEFAULT_TIME_ZONE, setOwnerTimeZone } from "../shared/process-state";
import { pruneDeviceReports } from "./diagnostics";
export function storeHeartbeat(db: Db, h: z.infer<typeof HeartbeatUpload>) {
  const stored = db
    .insert(heartbeats)
    .values({
      body: h,
      id: h.id,
      observedAt: new Date(h.observedAt),
      reason: h.reason,
    })
    .onConflictDoNothing()
    .returning({ id: heartbeats.id })
    .all();
  pruneDeviceReports(db);
  if (h.timeZone) {
    refreshOwnerTimeZone(db);
  }
  return stored.length > 0;
}
export function ownerZoneAt(db: Db, at?: Date) {
  const zone = sql<string>`${heartbeats.body} ->> 'timeZone'`;
  const first = (order: typeof desc, until?: Date) =>
    db
      .select({ zone })
      .from(heartbeats)
      .where(
        and(
          isNotNull(zone),
          until ? lte(heartbeats.observedAt, until) : undefined
        )
      )
      .orderBy(order(heartbeats.observedAt))
      .limit(1)
      .get()?.zone;
  const found = at ? (first(desc, at) ?? first(asc)) : first(desc);
  return found ?? DEFAULT_TIME_ZONE;
}
export function refreshOwnerTimeZone(db: Db) {
  setOwnerTimeZone(ownerZoneAt(db));
}
export const pendantRecording = (beat: z.infer<typeof Heartbeat>) => ({
  recording: beat.recording.lastKnown ?? beat.recording.state,
  recordingKnownAt: beat.recording.lastKnownAt ?? beat.observedAt,
});
export const pendantRecords = (beat: z.infer<typeof Heartbeat> | null) =>
  beat !== null && pendantRecording(beat).recording === "recording";
export function latestHeartbeat(db: Db): z.infer<typeof Heartbeat> | null {
  const row = db
    .select()
    .from(heartbeats)
    .orderBy(desc(heartbeats.observedAt))
    .limit(1)
    .get();
  return row
    ? {
        ...(row.body as z.infer<typeof HeartbeatUpload>),
        receivedAt: row.receivedAt.toISOString(),
      }
    : null;
}

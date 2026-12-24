import type { z } from "@hono/zod-openapi";
import { clock, DAY, MIN, SECOND } from "@life/server/src/core/clock";
import { reportToDeveloper } from "@life/server/src/core/developer-reporting";
import type { Db } from "@voice/db";
import { heartbeats } from "@voice/db/schema";
import { and, asc, desc, gte, isNotNull, lte, sql } from "drizzle-orm";

import type { Heartbeat, HeartbeatUpload } from "../shared/index";
import { pruneDeviceReports } from "./diagnostics";
import { DEFAULT_TIME_ZONE, setOwnerTimeZone } from "./owner-clock";

// This measures queued audio, not time spent stuck. The queue may already be draining.
const largeQueue = (h: z.infer<typeof HeartbeatUpload> | undefined) =>
  (h?.uploads?.unsentSeconds ?? 0) >= (5 * MIN) / SECOND;

export function storeHeartbeat(db: Db, h: z.infer<typeof HeartbeatUpload>) {
  const at = Date.parse(h.observedAt);
  const age = clock().getTime() - at;
  const check = largeQueue(h) && age >= 0 && age < 5 * MIN;
  const previous = check
    ? latestHeartbeats(db).find((b) => b.build.device === h.build.device)
    : undefined;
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
  if (h.timeZone !== undefined && h.timeZone !== "") {
    refreshOwnerTimeZone(db);
  }
  // Share error reports (Settings → Privacy → Usage and diagnostics) lets PostHog EU receive a fixed category only.
  // Never send the heartbeat or its queue length. Use observation time to check consent.
  if (
    stored.length > 0 &&
    check &&
    h.uploads &&
    !largeQueue(previous) &&
    (!previous || at > Date.parse(previous.observedAt))
  ) {
    const category = h.uploads.failing
      ? "speech_upload_failing"
      : h.uploads.heavyWorkAllowed
        ? "speech_upload_waiting"
        : "speech_upload_deferred";
    reportToDeveloper(Bun.env.LIFE_STATE_DIR, category, at);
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
/** What a phone saw of the Pendant itself: a request or a failure on the phone's side says nothing of it. */
const SEEN = new Set(["recording", "not_recording", "listening", "paused"]);
/** The heartbeat that speaks for the Pendant: of the phone that saw last whether it records, a phone without it having
 * seen nothing; when none has, the newest. */
export const pendantHeartbeat = (beats: z.infer<typeof Heartbeat>[]) => {
  const knownAt = (b: z.infer<typeof Heartbeat>) =>
    Date.parse(pendantRecording(b).recordingKnownAt);
  const [first, ...others] = beats.filter((b) =>
    SEEN.has(pendantRecording(b).recording)
  );
  return first === undefined
    ? (beats[0] ?? null)
    : others.reduce((a, b) => (knownAt(b) > knownAt(a) ? b : a), first);
};
export const pendantRecords = (beats: z.infer<typeof Heartbeat>[]) => {
  const beat = pendantHeartbeat(beats);
  return beat !== null && pendantRecording(beat).recording === "recording";
};

/** A phone is its model identifier: the only thing a heartbeat names about its hardware, so two phones of the same
 * model read as one. */
const phoneModel = sql<string | null>`${heartbeats.body} ->> '$.build.device'`;

/** Each phone's newest heartbeat of the last day, newest first, so one phone never hides another's. None in a day: the
 * last one there is, whichever phone sent it. */
export function latestHeartbeats(
  db: Db,
  now = clock()
): z.infer<typeof Heartbeat>[] {
  const said = { body: heartbeats.body, receivedAt: heartbeats.receivedAt };
  const lastDay = db
    .select({
      // SQLite reads the other columns from the row that holds this maximum.
      at: sql<number>`max(${heartbeats.observedAt})`,
      ...said,
    })
    .from(heartbeats)
    .where(gte(heartbeats.observedAt, new Date(now.getTime() - DAY)))
    .groupBy(phoneModel)
    .all()
    .toSorted((a, b) => b.at - a.at);
  const rows =
    lastDay.length > 0
      ? lastDay
      : [
          db
            .select(said)
            .from(heartbeats)
            .orderBy(desc(heartbeats.observedAt))
            .limit(1)
            .get(),
        ].filter((row) => row !== undefined);
  return rows.map((row) => ({
    ...(row.body as z.infer<typeof HeartbeatUpload>),
    receivedAt: row.receivedAt.toISOString(),
  }));
}

/** Heartbeats are kept this long (`pruneDeviceReports`), so the phone list reads no further back. */
const HEARTBEAT_KEPT_DAYS = 90;

/** A phone silent this long is left off the list: replaced, wiped or a one-off. */
const PHONE_GONE_DAYS = 30;

/** One phone as its newest heartbeat names it: its model identifier ("iPhone18,3"), the build it runs, when it
 * last reported, and since when it runs that build (its first heartbeat after one on another build). */
export interface PhoneSeen {
  build: string;
  model: string;
  runningSince: string;
  seenAt: string;
}

/**
 * Every phone heard from in the last 30 days, newest first (`phoneModel`).
 */
export function latestHeartbeatPerPhone(db: Db, now = clock()): PhoneSeen[] {
  const rows = db
    .select({
      at: heartbeats.observedAt,
      build: sql<string | null>`${heartbeats.body} ->> '$.build.appBuild'`,
      model: phoneModel,
    })
    .from(heartbeats)
    .where(
      gte(
        heartbeats.observedAt,
        new Date(now.getTime() - HEARTBEAT_KEPT_DAYS * DAY)
      )
    )
    .orderBy(desc(heartbeats.observedAt))
    .all();
  const phones = new Map<string, PhoneSeen & { isSettled: boolean }>();
  for (const row of rows) {
    const model =
      row.model !== null && row.model !== "" ? row.model : "unknown";
    const build = row.build ?? "";
    const at = row.at.toISOString();
    const phone = phones.get(model);
    if (phone === undefined) {
      phones.set(model, {
        build,
        isSettled: false,
        model,
        runningSince: at,
        seenAt: at,
      });
    } else if (!phone.isSettled && phone.build === build) {
      phone.runningSince = at;
    } else {
      phone.isSettled = true;
    }
  }
  const since = now.getTime() - PHONE_GONE_DAYS * DAY;
  return [...phones.values()]
    .filter((p) => Date.parse(p.seenAt) >= since)
    .map(({ build, model, runningSince, seenAt }) => ({
      build,
      model,
      runningSince,
      seenAt,
    }));
}

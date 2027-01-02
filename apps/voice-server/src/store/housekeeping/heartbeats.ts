import type { z } from "@hono/zod-openapi";
import { clock, DAY, MIN, SECOND } from "@life/server/src/core/clock";
import { reportToDeveloper } from "@life/server/src/core/developer-reporting";
import type { Db } from "@voice/db";
import { heartbeats } from "@voice/db/schema";
import { and, asc, desc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";

import { HeartbeatUpload } from "../../shared/index";
import type { Heartbeat } from "../../shared/index";
import { pruneDeviceReports } from "./diagnostics";
import { DEFAULT_TIME_ZONE, setOwnerTimeZone } from "./owner-clock";

// This measures queued audio, not time spent stuck. The queue may already be draining.
const largeQueue = (h: z.infer<typeof HeartbeatUpload> | undefined) =>
  (h?.uploads?.unsentSeconds ?? 0) >= (5 * MIN) / SECOND;

export function storeHeartbeat(
  db: Db,
  h: z.infer<typeof HeartbeatUpload>,
  clientId: string | null = null
) {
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
      clientId,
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
 * seen nothing; null when no phone has seen a pendant. */
export const pendantHeartbeat = (beats: z.infer<typeof Heartbeat>[]) => {
  const knownAt = (b: z.infer<typeof Heartbeat>) =>
    Date.parse(pendantRecording(b).recordingKnownAt);
  const [first, ...others] = beats.filter((b) =>
    SEEN.has(pendantRecording(b).recording)
  );
  return first === undefined
    ? null
    : others.reduce((a, b) => (knownAt(b) > knownAt(a) ? b : a), first);
};
export const pendantRecords = (beats: z.infer<typeof Heartbeat>[]) => {
  const beat = pendantHeartbeat(beats);
  return beat !== null && pendantRecording(beat).recording === "recording";
};

export interface PendantHolder {
  clientId: string | null;
  latest: z.infer<typeof Heartbeat>;
  sighting: z.infer<typeof Heartbeat>;
}

const parseLinked = (raw: unknown): boolean | undefined => {
  if (raw === 1 || raw === true || raw === "true") {
    return true;
  }
  if (raw === 0 || raw === false || raw === "false") {
    return false;
  }
  return undefined;
};

/**
 * Which paired phone holds the pendant, from heartbeats of the last 30 days (`PHONE_GONE_DAYS`).
 * Sightings are ordered by `recordingKnownAt`, never report time; the holder's newest report must still say it is
 * linked (or itself be a sighting for older apps without `pendant.isLinked`). Pre-column rows without `clientId`
 * belong to the phone of the same model that has since reported with an id, else count for one day with no id.
 */
export async function pendantHolder(
  db: Db,
  isClientPaired: (
    clientId: string
  ) => Promise<"paired" | "revoked" | "unavailable">,
  now = clock()
): Promise<PendantHolder | null> {
  const since30d = new Date(now.getTime() - PHONE_GONE_DAYS * DAY);
  const since1d = now.getTime() - DAY;
  const rows = db
    .select({
      clientId: heartbeats.clientId,
      id: heartbeats.id,
      isLinked: sql<unknown>`${heartbeats.body} ->> '$.pendant.isLinked'`,
      lastKnown: sql<
        string | null
      >`${heartbeats.body} ->> '$.recording.lastKnown'`,
      lastKnownAt: sql<
        string | null
      >`${heartbeats.body} ->> '$.recording.lastKnownAt'`,
      model: phoneModel,
      observedAt: heartbeats.observedAt,
      recordingState: sql<
        string | null
      >`${heartbeats.body} ->> '$.recording.state'`,
    })
    .from(heartbeats)
    .where(gte(heartbeats.observedAt, since30d))
    .orderBy(desc(heartbeats.observedAt))
    .all();

  const clientIds = [
    ...new Set(
      rows.map((r) => r.clientId).filter((id): id is string => id !== null)
    ),
  ];
  // Paired check unavailable treats the phone as paired so a short failure does not blank the pendant.
  const statuses = await Promise.all(
    clientIds.map(async (id) => {
      try {
        return [id, await isClientPaired(id)] as const;
      } catch {
        return [id, "unavailable" as const] as const;
      }
    })
  );
  const revoked = new Set(
    statuses.filter(([, s]) => s === "revoked").map(([id]) => id)
  );

  const modelToClients = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.clientId === null || revoked.has(row.clientId)) {
      continue;
    }
    const model =
      row.model !== null && row.model !== "" ? row.model : "unknown";
    let set = modelToClients.get(model);
    if (set === undefined) {
      set = new Set();
      modelToClients.set(model, set);
    }
    set.add(row.clientId);
  }

  interface Candidate {
    clientId: string | null;
    latestId: string;
    latestIsLinked: boolean;
    latestObservedMs: number;
    sightingId: string | null;
    sightingKnownAtMs: number;
  }
  const candidates = new Map<string, Candidate>();
  for (const row of rows) {
    if (row.clientId !== null && revoked.has(row.clientId)) {
      continue;
    }
    const model =
      row.model !== null && row.model !== "" ? row.model : "unknown";
    const observedMs = row.observedAt.getTime();
    let key: string;
    let effectiveClientId: string | null;
    if (row.clientId !== null) {
      key = `id:${row.clientId}`;
      effectiveClientId = row.clientId;
    } else {
      const clients = modelToClients.get(model);
      if (clients !== undefined && clients.size === 1) {
        const [only] = clients;
        key = `id:${only}`;
        effectiveClientId = only ?? null;
      } else {
        if (observedMs < since1d) {
          continue;
        }
        key = `no-id:${model}`;
        effectiveClientId = null;
      }
    }
    const rec = row.lastKnown ?? row.recordingState;
    const isSighting = rec !== null && SEEN.has(rec);
    const knownAtMs = isSighting
      ? Date.parse(row.lastKnownAt ?? row.observedAt.toISOString())
      : Number.NEGATIVE_INFINITY;
    const validSighting = isSighting && Number.isFinite(knownAtMs);

    const existing = candidates.get(key);
    if (existing === undefined) {
      const explicitLinked = parseLinked(row.isLinked);
      candidates.set(key, {
        clientId: effectiveClientId,
        latestId: row.id,
        latestIsLinked: explicitLinked ?? isSighting,
        latestObservedMs: observedMs,
        sightingId: validSighting ? row.id : null,
        sightingKnownAtMs: validSighting ? knownAtMs : Number.NEGATIVE_INFINITY,
      });
    } else if (validSighting && knownAtMs > existing.sightingKnownAtMs) {
      existing.sightingId = row.id;
      existing.sightingKnownAtMs = knownAtMs;
    }
  }

  let winner: Candidate | null = null;
  for (const c of candidates.values()) {
    if (c.sightingId === null) {
      continue;
    }
    if (
      winner === null ||
      c.sightingKnownAtMs > winner.sightingKnownAtMs ||
      (c.sightingKnownAtMs === winner.sightingKnownAtMs &&
        c.latestObservedMs > winner.latestObservedMs)
    ) {
      winner = c;
    }
  }
  if (winner === null || !winner.latestIsLinked || winner.sightingId === null) {
    return null;
  }

  const loadHeartbeat = (id: string): z.infer<typeof Heartbeat> | null => {
    const row = db
      .select({ body: heartbeats.body, receivedAt: heartbeats.receivedAt })
      .from(heartbeats)
      .where(eq(heartbeats.id, id))
      .get();
    return row
      ? {
          ...HeartbeatUpload.parse(row.body),
          receivedAt: row.receivedAt.toISOString(),
        }
      : null;
  };
  const latest = loadHeartbeat(winner.latestId);
  const sighting =
    winner.sightingId === winner.latestId
      ? latest
      : loadHeartbeat(winner.sightingId);
  if (latest === null || sighting === null) {
    return null;
  }
  return { clientId: winner.clientId, latest, sighting };
}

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
  return rows.flatMap((row) => {
    const parsed = HeartbeatUpload.safeParse(row.body);
    return parsed.success
      ? [{ ...parsed.data, receivedAt: row.receivedAt.toISOString() }]
      : [];
  });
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

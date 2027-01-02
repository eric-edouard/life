// The chain's steps, for finding where something broke: every external call the server makes
// (APNs, OpenRouter), the Mac socket's states, quiet ranges, and what the
// phone saw (POST /events). Each is one LogTape line on stdout (`voiceLine`, core/log-line.ts), for the server's log, and a row in
// `events`, which outlives the log's rotation. Ids, states, counts, durations and status codes
// only: never tokens, transcript text, audio or photos. Read them with `bun run events` (repo root).

import { z } from "@hono/zod-openapi";
import { clock, DAY } from "@life/server/src/core/clock";
import { logWriter } from "@life/server/src/core/log-line";
import type { Db } from "@voice/db";
import { eventSources, events } from "@voice/db/schema";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

import { Instant } from "../../shared/index";

const RETENTION_DAYS = 14;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let prunedAt = 0;

type Value = string | number | boolean | null;
export type Fields = Record<string, Value>;
const StoredFields = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()])
);

// The first characters of a push token: enough to tell two apart, useless to send with.
export const tokenPrefix = (token: string) => token.slice(0, 8);

// Logs and stores one event; never throws, so a chain step never fails for its log.
/** Voice's lines, in Life's shape (core/log-line.ts), to this server's stdout: its supervisor's log. */
const voiceLine = logWriter("voice", (line) => {
  process.stdout.write(`${line}\n`);
});

export function record(
  db: Db,
  name: string,
  fields: Fields = {},
  { at = clock(), id, source = "server" }: Partial<EventMeta> = {}
) {
  voiceLine(name, { ...fields, at: at.toISOString(), source });
  try {
    db.insert(events)
      .values({ at, fields, id, name, source })
      .onConflictDoNothing()
      .run();
    const now = clock().getTime();
    if (now - prunedAt > PRUNE_EVERY_MS) {
      prunedAt = now;
      const cutoff = new Date(now - RETENTION_DAYS * DAY);
      db.delete(events).where(lt(events.at, cutoff)).run();
    }
  } catch (error) {
    process.stderr.write(`event ${name} not stored: ${String(error)}\n`);
  }
}

// Whether an event `name` was stored for the owner's day `day` (its `day` field): once-a-day work
// that a restart must not repeat.
export function recordedOn(db: Db, name: string, day: string) {
  const row = db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.name, name), sql`${events.fields}->>'day' = ${day}`))
    .limit(1)
    .get();
  return Boolean(row);
}

interface EventMeta {
  at: Date;
  id: string;
  source: (typeof eventSources)[number];
}

const Name = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/);
const EventFields = z
  .record(
    z.string().regex(/^[a-zA-Z]\w{0,31}$/),
    z.union([z.string().max(200), z.number(), z.boolean(), z.null()])
  )
  .refine((f) => Object.keys(f).length <= 16, "at most 16 fields");

export const AppEvent = z
  .object({
    at: Instant,
    fields: EventFields.default({}),
    id: z.uuid().describe("The phone's; a retried event is stored once."),
    name: Name,
  })
  .openapi("AppEvent");

export const Event = z
  .object({
    at: Instant,
    fields: EventFields,
    id: z.uuid(),
    name: z.string(),
    source: z.enum(eventSources),
  })
  .openapi("Event");

export const storeAppEvent = (db: Db, e: z.infer<typeof AppEvent>) =>
  record(db, e.name, e.fields, {
    at: new Date(e.at),
    id: e.id,
    source: "app",
  });

// Each step's latest event since `since`, with how many there were: where each chain last got
// to, by name ("apns.sent", "activity.content_update").
export function lastSteps(db: Db, since: Date) {
  const rows = db.all<{
    at: number;
    fields: string;
    n: number;
    name: string;
  }>(sql`
    select name, at, fields, n from (
      select name, at, fields, count(*) over (partition by name) as n,
        row_number() over (partition by name order by at desc, rowid desc) as rank
      from events where at >= ${since.getTime()}
    ) where rank = 1`);
  return Object.fromEntries(
    rows.map((r) => [
      r.name,
      {
        count: r.n,
        last: new Date(r.at).toISOString(),
        ...StoredFields.parse(JSON.parse(r.fields)),
      },
    ])
  );
}

// The latest `limit` from `since`, oldest first.
export function listEvents(
  db: Db,
  { limit, since }: { limit: number; since: string }
): z.infer<typeof Event>[] {
  const rows = db
    .select()
    .from(events)
    .where(gte(events.at, new Date(since)))
    .orderBy(desc(events.at), desc(sql`${events}.rowid`))
    .limit(limit)
    .all();
  return rows.toReversed().map((r) => ({
    ...r,
    at: r.at.toISOString(),
    fields: StoredFields.parse(r.fields),
  }));
}

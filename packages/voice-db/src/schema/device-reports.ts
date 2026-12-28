// What the phone and the Mac report (quiet ranges, the Mac's watch, places, diagnostics, heartbeats,
// events), the phone's push token, and the change log the feed reads.
import { clock } from "@life/server/src/core/clock";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
} from "drizzle-orm/sqlite-core";

import {
  boolean,
  createdAt,
  instant,
  json,
  newId,
  updatedAt,
  uuid,
} from "./columns";
import { macEngines } from "./processing-switches";

// A stretch the phone played a recording out loud or heard its owner dictate, posted by the phone already padded; and
// the dictations to the Mac stored until 22 Dec 2026. The phone leaves it out of the audio it sends, and words already
// bought inside it are hidden wherever transcripts are read. Never edited; the row's own id makes a retried post a
// no-op.
export const quietRanges = sqliteTable(
  "quiet_ranges",
  {
    createdAt,
    endedAt: instant("ended_at").notNull(),
    id: uuid("id").primaryKey(),
    // "playback" or "dictation" from the phone; a Mac dictation's app bundle id on older rows.
    source: text("source").notNull(),
    startedAt: instant("started_at").notNull(),
  },
  (t) => [
    index("quiet_ranges_created_at").on(t.createdAt),
    index("quiet_ranges_started_at").on(t.startedAt),
  ]
);

// What the Mac helper retired on 22 Dec 2026 last said, one row nothing reads or writes any more. Kept one release, so
// the version before still opens this database; then dropped.
export interface Dictation {
  asleep: boolean;
  // An event from the Mac was refused (invalid, or not stored), or the cutover from protocol 1 left a hold:
  // nothing from here on was vouched for until the next event applied.
  blockedSince: number | null;
  // Sleep or the stuck-flag rule cut a dictation: the flag is ignored until it goes off.
  interrupted: boolean;
  // An event refused as invalid was dropped from here: whatever it was (a dictation's start, maybe),
  // the span to the next event applied became a quiet range of unknown source.
  lostFrom: number | null;
  open: { source: string; start: number } | null;
}

export const macWatch = sqliteTable("mac_watch", {
  // When the server last heard from the helper, in server time.
  heardAt: instant("heard_at").notNull(),
  id: integer("id").primaryKey().default(1),
  // The helper's last event applied, with its time as the Mac sent it: one with a seq no greater is
  // a resend, acked and not applied, unless it was sent later.
  lastAt: instant("last_at"),
  lastSeq: integer("last_seq").notNull().default(0),
  // SQL default keeps "finished":null to match committed migration 20261022145553_mac_watch_state.sql.
  state: json<Dictation>("state")
    .notNull()
    .default(
      sql`'{"asleep":false,"blockedSince":null,"finished":null,"interrupted":false,"lostFrom":null,"open":null}'`
    ),
});

// Two latest observations, not a usage history. No writer since PR 595 (the subscription widgets were cut); a later migration drops the table.
export const subscriptionUsage = sqliteTable("subscription_usage", {
  engine: text("engine", { enum: macEngines }).primaryKey(),
  reading: json("reading").notNull(),
});

// Where the phone was all day, not only during conversations: every fix it took, with Apple's
// name for the place when the phone has one, and every visit iOS reported (arrival and departure
// at a place it stayed). Read by `GET /where` and `GET /visits` (location.ts) and for
// conversations' places (places.ts). A visit's observedAt is its arrival, or its departure when
// iOS didn't see it arrive; its departedAt is null while the owner is still there.
export const locationSources = ["fix", "visit"] as const;
export const locationHistory = sqliteTable(
  "location_history",
  {
    accuracyM: real("accuracy_m").notNull(),
    arrivedAt: instant("arrived_at"),
    createdAt,
    departedAt: instant("departed_at"),
    id: uuid("id").primaryKey().$defaultFn(newId),
    latitude: real("latitude").notNull(),
    longitude: real("longitude").notNull(),
    observedAt: instant("observed_at").notNull(),
    // Apple's name for where a fix was taken (reverse-geocoded on the phone).
    placeName: text("place_name"),
    source: text("source", { enum: locationSources }).notNull(),
  },
  (t) => [unique("location_history_instant").on(t.observedAt, t.source)]
);

// Remote crash, error and health reporting (docs/providers.md). States, counts, call stacks and
// shortened error messages only: never audio, transcripts, names, places or coordinates.
// Kept 90 days after arrival.
export const diagnosticKinds = [
  "crash",
  "hang",
  "cpu_exception",
  "disk_write_exception",
  "metrics",
  "app_error",
  "server_error",
] as const;
const receivedAt = instant("received_at").notNull().$defaultFn(clock);

// One MetricKit diagnostic, or one day of its metrics. The id is the phone's, so a retried
// upload is stored once. `body` is the validated upload; `signature` groups repeats.
export const diagnostics = sqliteTable(
  "diagnostics",
  {
    appBuild: text("app_build").notNull(),
    appVersion: text("app_version").notNull(),
    body: json("body").notNull(),
    id: uuid("id").primaryKey(),
    kind: text("kind", { enum: diagnosticKinds }).notNull(),
    receivedAt,
    signature: text("signature").notNull(),
  },
  (t) => [index("diagnostics_received_at").on(t.receivedAt)]
);

export const heartbeatReasons = [
  "periodic",
  "disconnect",
  "storage_incident",
  "write_failure",
  "recording",
] as const;

// The phone's capture health at one moment; the id is the phone's.
// `clientId` is the caller's verified OAuth pairing id from Life's proxy (never stored in `body`).
export const heartbeats = sqliteTable(
  "heartbeats",
  {
    body: json("body").notNull(),
    clientId: text("client_id"),
    id: uuid("id").primaryKey(),
    observedAt: instant("observed_at").notNull(),
    reason: text("reason", { enum: heartbeatReasons }).notNull(),
    receivedAt,
  },
  (t) => [
    index("heartbeats_observed_at").on(t.observedAt),
    index("heartbeats_received_at").on(t.receivedAt),
  ]
);

// One step of a chain the owner relies on (events.ts): an external call the server made, a Mac
// socket state, or what the phone saw. Ids, states, counts and status codes only. Kept 14 days.
export const eventSources = ["server", "app"] as const;
export const events = sqliteTable(
  "events",
  {
    at: instant("at").notNull(),
    fields: json("fields").notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    name: text("name").notNull(),
    source: text("source", { enum: eventSources }).notNull(),
  },
  // Two events in one millisecond come back in insertion order: by rowid.
  (t) => [
    index("events_at").on(t.at),
    // A step recorded once a day (`events.ts` `recordedOn`).
    index("events_name_at").on(t.name, t.at),
  ]
);

// The phone's push token, for silent pushes and alerts. One row, replaced when iOS rotates it.
export const alertPushToken = sqliteTable("alert_push_token", {
  id: integer("id").primaryKey().default(1),
  pushToken: text("push_token").notNull(),
  updatedAt,
});

// The Live Activity of one ask, driven by push (voice-server `push/life-activity.ts`), one row per ask, keyed by the
// ask's id: a wake's (the phone's and the Mac's alike, `activityIdOf`) or the key the app minted for a typed ask. Its
// first wake (a typed ask's `wakeStart` and `wakeEnd` are when he asked), and the latest state composed for it
// (`latestSeq`), its words kept until its outcome reached every activity of it (`isOver`), then cleared. `sentSeq` is
// the state every activity shows from its start. `closedAt`: where his spoken request ended for good, null while a
// follow-up may still join it. Gone a day after its first wake.
export const heyLifeAsk = sqliteTable("hey_life_ask", {
  askId: text("ask_id").primaryKey(),
  closedAt: instant("closed_at"),
  isOver: boolean("is_over").notNull().default(false),
  latest: json("latest"),
  latestSeq: integer("latest_seq").notNull().default(0),
  sentSeq: integer("sent_seq").notNull().default(0),
  updatedAt,
  wakeEnd: instant("wake_end").notNull(),
  wakeStart: instant("wake_start").notNull(),
});

// Each activity of an ask, one per phone showing it: its push token as iOS hands it over, the paired phone OAuth
// client id that registered it (`clientId`; null on pre-migration rows, which are dropped without delivery), and the
// last state sent to it. Dropped when Apple refuses the token, when the client is revoked, or with its ask.
export const heyLifeActivityToken = sqliteTable(
  "hey_life_activity_token",
  {
    askId: text("ask_id").notNull(),
    clientId: text("client_id"),
    sentSeq: integer("sent_seq").notNull().default(0),
    token: text("token").notNull(),
    updatedAt,
  },
  (t) => [primaryKey({ columns: [t.askId, t.token] })]
);

// Each wake the phone marked, by its source, and the ask it belongs to: a wake inside Life's join gap joins the
// phone's ask, so Life's entry, which names one wake's start, finds that ask's activities.
export const heyLifeWake = sqliteTable(
  "hey_life_wake",
  {
    askId: text("ask_id").notNull(),
    sourceId: text("source_id").notNull(),
    wakeStart: instant("wake_start").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.wakeStart] }),
    index("hey_life_wake_ask").on(t.askId),
    index("hey_life_wake_start").on(t.wakeStart),
  ]
);

// Each phone's Live Activity push-to-start token: every authorized one gets a wake's start, like alerts. Bound to its
// paired phone OAuth `clientId` (null on pre-migration rows, dropped without delivery); dropped when Apple refuses it
// or when the client is revoked.
export const liveActivityStartToken = sqliteTable("live_activity_start_token", {
  clientId: text("client_id"),
  token: text("token").primaryKey(),
  updatedAt,
});

// Every change the feed carries, in commit order; GET /changes reads it by `seq`. Written in the
// same transaction as the change (change-log.ts `logChange`).
export const changeLog = sqliteTable(
  "change_log",
  {
    at: instant("at").notNull().$defaultFn(clock),
    kind: text("kind").notNull(),
    ref: text("ref").notNull(),
    seq: integer("seq").primaryKey({ autoIncrement: true }),
  },
  (t) => [index("change_log_kind_ref").on(t.kind, t.ref)]
);

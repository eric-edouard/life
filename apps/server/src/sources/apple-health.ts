import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DAY, HOUR, minutes } from "../core/clock";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import type { Descriptor, Holding } from "./contract";
import { isWithin } from "./normalize";
import { call, voiceServerMissing } from "./voice-server/voice-server-call";
import { WATCH } from "./voice-server/voice-store";

const instant = z.iso.datetime({ offset: true });
const span = { endAt: instant, id: z.string(), startAt: instant };
/**
 * The measurements in the voice server's REST contract, never its database. The voice server checks what it stores (ids, activity
 * names); Life reads only what it uses, so a stricter reader can never stall the copy.
 */
export const Measurement = z.discriminatedUnion("kind", [
  z.object({
    ...span,
    kind: z.literal("sleep"),
    stage: z.enum(["in_bed", "awake", "core", "deep", "rem", "asleep"]),
  }),
  z.object({
    ...span,
    activity: z.string(),
    kcal: z.number().optional(),
    kind: z.literal("workout"),
  }),
]);
export type Measurement = z.infer<typeof Measurement>;
export const AppleHealthPage = z.object({
  measurements: z.array(Measurement.and(z.object({ seq: z.int().positive() }))),
});

const copyPathOf = (dir: string) => join(dir, "apple-health.sqlite");

/** Whether this host has ever synced an Apple Health copy from the voice server. */
export const hasAppleHealthCopy = (dir = WATCH) => existsSync(copyPathOf(dir));

/** Whether the voice server already holds at least one Apple Health measurement uploaded by a paired phone. */
export async function hasUploadedAppleHealth() {
  const page = AppleHealthPage.parse(
    await call("/apple-health?after=0&limit=1")
  );
  return page.measurements.length > 0;
}

/** Fold each page into a rebuildable copy; its highest sequence is its cursor. Avoids creating an empty copy before the first page succeeds. */
export async function syncAppleHealth(dir = WATCH) {
  const file = copyPathOf(dir);
  let firstPage: z.infer<typeof AppleHealthPage> | undefined;
  if (!existsSync(file)) {
    firstPage = AppleHealthPage.parse(
      await call("/apple-health?after=0&limit=1000")
    );
    if (firstPage.measurements.length === 0) {
      return;
    }
  }
  mkdirSync(dir, { recursive: true });
  const db = openWritable(file);
  try {
    db.run(`create table if not exists measurements (
      id text primary key, seq integer not null unique, start_at text not null, end_at text not null, body text not null)`);
    db.run(
      "create index if not exists measurements_start on measurements(start_at)"
    );
    let cursor =
      db
        .query<{ seq: number }, []>(
          "select coalesce(max(seq), 0) as seq from measurements"
        )
        .get()?.seq ?? 0;
    const put = db.query(
      "insert or replace into measurements values (?, ?, ?, ?, ?)"
    );
    for (;;) {
      const page =
        firstPage ??
        AppleHealthPage.parse(
          // biome-ignore lint/performance/noAwaitInLoops: each page starts after the one just stored.
          await call(`/apple-health?after=${cursor}&limit=1000`)
        );
      firstPage = undefined;
      const last = page.measurements.at(-1);
      if (!last) {
        return;
      }
      if (last.seq <= cursor) {
        throw new Error("Apple Health page did not advance its cursor");
      }
      db.transaction(() => {
        for (const m of page.measurements) {
          put.run(
            m.id,
            m.seq,
            new Date(m.startAt).toISOString(),
            new Date(m.endAt).toISOString(),
            JSON.stringify(m)
          );
        }
      })();
      cursor = last.seq;
    }
  } finally {
    db.close();
  }
}

const whole = (n: number) => Math.round(n).toLocaleString("en-US");
type Sleep = Extract<Measurement, { kind: "sleep" }>;

/** The union of intervals, so two devices never count the same time twice. */
function durationOf(segments: Sleep[]) {
  let end = Number.NEGATIVE_INFINITY;
  let ms = 0;
  for (const s of segments.toSorted(
    (a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)
  )) {
    const until = Date.parse(s.endAt);
    ms += Math.max(0, until - Math.max(end, Date.parse(s.startAt)));
    end = Math.max(end, until);
  }
  return ms;
}

const eventOf = (
  id: string,
  at: string,
  until: string,
  text: string
): SourceEvent => ({
  at: new Date(at).toISOString(),
  chat: "apple-health",
  chatName: "Apple Health",
  fromMe: true,
  id: `apple-health:${id}`,
  sender: "me",
  source: "apple-health",
  text,
  until: new Date(until).toISOString(),
});

/** Sleep segments less than an hour apart form one sleep, including naps; only asleep stages set its edges. */
export function nightsOf(segments: Sleep[]): SourceEvent[] {
  const groups: Sleep[][] = [];
  let end = Number.NEGATIVE_INFINITY;
  for (const s of segments.toSorted(
    (a, b) =>
      Date.parse(a.startAt) - Date.parse(b.startAt) || a.id.localeCompare(b.id)
  )) {
    if (Date.parse(s.startAt) - end >= HOUR || groups.length === 0) {
      groups.push([]);
    }
    groups.at(-1)?.push(s);
    end = Math.max(end, Date.parse(s.endAt));
  }
  return groups.flatMap((group) => {
    const asleep = group.filter(
      (s) => s.stage !== "in_bed" && s.stage !== "awake"
    );
    const [first] = asleep;
    if (!first) {
      return [];
    }
    const until = asleep.reduce(
      (latest, s) =>
        Date.parse(s.endAt) > Date.parse(latest) ? s.endAt : latest,
      first.endAt
    );
    const asleepMs = durationOf(asleep);
    const stages = (["deep", "rem", "core"] as const).flatMap((stage) => {
      const ms = durationOf(asleep.filter((s) => s.stage === stage));
      return ms > 0
        ? [`${stage === "rem" ? "REM" : stage} ${minutes(ms)}`]
        : [];
    });
    const awake = durationOf(group.filter((s) => s.stage === "awake"));
    return [
      eventOf(
        `${first.id}/sleep`,
        first.startAt,
        until,
        `slept ${minutes(asleepMs)}${stages.length ? ` (${stages.join(", ")})` : ""}${awake ? `, awake ${minutes(awake)}` : ""}`
      ),
    ];
  });
}

/**
 * Sleeps are read whole before their events are bounded (midnight belongs to the unit path, never the source): a day
 * more on each side, so a sleep cut by the window is complete.
 */
export function readAppleHealth(
  since: Date,
  before?: Date,
  { dir = WATCH } = {}
): SourceEvent[] {
  if (!existsSync(copyPathOf(dir))) {
    return [];
  }
  const db = openReadOnly(copyPathOf(dir));
  try {
    const rows = db
      .query<{ body: string }, [string, string | null]>(
        "select body from measurements where start_at >= ?1 and (?2 is null or start_at < ?2) order by start_at, id"
      )
      .all(
        new Date(since.getTime() - DAY).toISOString(),
        before ? new Date(before.getTime() + DAY).toISOString() : null
      );
    const measurements = rows.map((r) => Measurement.parse(JSON.parse(r.body)));
    return [
      ...nightsOf(measurements.filter((m): m is Sleep => m.kind === "sleep")),
      ...measurements.flatMap((m): SourceEvent[] => {
        if (m.kind === "sleep") {
          return [];
        }
        return [
          eventOf(
            m.id,
            m.startAt,
            m.endAt,
            `${m.activity.replaceAll("_", " ")}${m.kcal === undefined ? "" : `, ${whole(m.kcal)} kcal`}`
          ),
        ];
      }),
    ]
      .filter(isWithin(since, before))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  } finally {
    db.close();
  }
}

/** One row of the copied measurements; null until the voice server's copy is there. */
function queryMeasurements<T>(dir: string, sql: string) {
  if (!existsSync(copyPathOf(dir))) {
    return null;
  }
  const db = openReadOnly(copyPathOf(dir));
  try {
    return db.query<T, []>(sql).get();
  } finally {
    db.close();
  }
}

/** What the copied measurements hold: how many and the first; null until the voice server's copy is there. */
export function readAppleHealthHolding(dir = WATCH): Holding | null {
  const r = queryMeasurements<{ at: string | null; count: number }>(
    dir,
    "select min(start_at) as at, count(*) as count from measurements"
  );
  return r && { count: r.count, earliest: r.at, noun: "readings" };
}

export const newestAppleHealth = (dir = WATCH) => ({
  at:
    queryMeasurements<{ at: string | null }>(
      dir,
      "select max(start_at) as at from measurements"
    )?.at ?? null,
});

export const appleHealthSource: Descriptor = {
  backgroundSync: {
    hasLocalCopy: () => hasAppleHealthCopy(),
    hasRemoteData: () => hasUploadedAppleHealth(),
    sync: () => syncAppleHealth(),
  },
  holding: readAppleHealthHolding,
  integration: {
    privacy:
      "Sent by your phone's app to this computer; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [],
    value: {
      answer: "Six hours a night on average, with the best night on Thursday.",
      ask: "How did I sleep this week?",
    },
  },
  kind: "physical",
  label: "Apple Health",
  missing: voiceServerMissing,
  name: "apple-health",
  newest: newestAppleHealth,
  read: readAppleHealth,
  setupBy: "phone",
  silentAfter: 48 * HOUR,
};

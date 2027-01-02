import { existsSync } from "node:fs";

import { DAY, HOUR, iso, MIN, minutes } from "../../core/clock";
import { openReadOnly } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import {
  voiceServerMissing,
  voiceServerMissingRetry,
} from "../../voice-server/voice-server-call";
import { WATCH } from "../../voice-server/voice-store";
import type { Descriptor, Holding } from "../shared/contract";
import { isWithin } from "../shared/normalize";
import {
  copyPathOf,
  hasAppleHealthCopy,
  hasUploadedAppleHealth,
  Measurement,
  syncAppleHealth,
} from "./apple-health-sync";

const whole = (n: number) => Math.round(n).toLocaleString("en-US");
type Sleep = Extract<Measurement, { kind: "sleep" }>;

const STAGES = [
  ["deep", "deep"],
  ["rem", "REM"],
  ["core", "core"],
] as const;
type SpecificStage = (typeof STAGES)[number][0];

function isSpecificStage(stage: Sleep["stage"]): stage is SpecificStage {
  return stage === "deep" || stage === "rem" || stage === "core";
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
    const spans = group
      .filter((s) => s.stage !== "in_bed")
      .map((s) => ({
        end: Date.parse(s.endAt),
        id: s.id,
        stage: s.stage,
        start: Date.parse(s.startAt),
      }))
      .filter((s) => s.end > s.start);
    if (spans.length === 0) {
      return [];
    }
    const points = [
      ...new Set(spans.flatMap((s) => [s.start, s.end])),
    ].toSorted((a, b) => a - b);

    let firstId: string | undefined;
    let actualStart = Number.POSITIVE_INFINITY;
    let actualEnd = Number.NEGATIVE_INFINITY;
    let asleepMs = 0;
    let unstagedMs = 0;
    const stageMs: Record<SpecificStage, number> = {
      core: 0,
      deep: 0,
      rem: 0,
    };
    const awakeSpans: [number, number][] = [];

    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      if (a === undefined || b === undefined || b <= a) {
        continue;
      }
      const dt = b - a;
      let isAwake = false;
      let hasAsleep = false;
      let sliceFirstId: string | undefined;
      let stage: SpecificStage | "conflict" | undefined;
      for (const s of spans) {
        if (s.start > a || s.end < b) {
          continue;
        }
        if (s.stage === "awake") {
          isAwake = true;
          break;
        }
        hasAsleep = true;
        sliceFirstId ??= s.id;
        if (isSpecificStage(s.stage)) {
          stage =
            stage === undefined || stage === s.stage ? s.stage : "conflict";
        }
      }
      if (isAwake) {
        // A broad sleep sample can span a more precise awake interval from another device.
        awakeSpans.push([a, b]);
        continue;
      }
      if (!hasAsleep) {
        continue;
      }
      firstId ??= sliceFirstId;
      actualStart = Math.min(actualStart, a);
      actualEnd = Math.max(actualEnd, b);
      asleepMs += dt;
      if (stage === undefined || stage === "conflict") {
        unstagedMs += dt;
      } else {
        stageMs[stage] += dt;
      }
    }

    if (!asleepMs || firstId === undefined) {
      return [];
    }

    // Awake outside the actual sleep window is pre- or post-sleep, not a mid-sleep wake.
    const awakeMs = awakeSpans.reduce(
      (sum, [a, b]) =>
        a >= actualStart && b <= actualEnd ? sum + (b - a) : sum,
      0
    );
    const stages = STAGES.flatMap(([key, label]) =>
      Math.round(stageMs[key] / MIN) > 0
        ? [`${label} ${minutes(stageMs[key])}`]
        : []
    );
    if (stages.length > 0 && Math.round(unstagedMs / MIN) > 0) {
      stages.push(`unstaged ${minutes(unstagedMs)}`);
    }
    const awakeText =
      Math.round(awakeMs / MIN) > 0 ? `, awake ${minutes(awakeMs)}` : "";
    return [
      eventOf(
        `${firstId}/sleep`,
        iso(actualStart),
        iso(actualEnd),
        `slept ${minutes(asleepMs)}${stages.length ? ` (${stages.join(", ")})` : ""}${awakeText}`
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
  onMap: {
    about: "Sleep and workouts, from your phone.",
    group: 2,
    icon: "heart",
    name: "Health",
    noun: "reading",
    order: 6,
  },
  activity: { name: "your health data" },
  missing: voiceServerMissing,
  missingRetry: voiceServerMissingRetry,
  name: "apple-health",
  newest: newestAppleHealth,
  read: readAppleHealth,
  setupBy: "phone",
  silentAfter: 48 * HOUR,
};

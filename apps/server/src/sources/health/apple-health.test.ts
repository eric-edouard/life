import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setSettings, settings } from "../../core/settings";
import { SourceEvent } from "../../records/source";
import {
  newestAppleHealth,
  nightsOf,
  readAppleHealth,
  readAppleHealthHolding,
} from "./apple-health";
import type { Measurement } from "./apple-health-sync";
import {
  hasAppleHealthCopy,
  hasUploadedAppleHealth,
  syncAppleHealth,
} from "./apple-health-sync";

const sleep = (
  id: string,
  startAt: string,
  endAt: string,
  stage: Extract<Measurement, { kind: "sleep" }>["stage"] = "asleep"
) => ({ endAt, id, kind: "sleep" as const, stage, startAt });

test("sleep unions overlapping devices, marks conflicting or unspecified stages unstaged, keeps awake time, and separates a nap at an hour's gap", () => {
  const segments = [
    sleep("bed", "2024-02-01T19:00:00Z", "2024-02-02T04:00:00Z", "in_bed"),
    sleep("watch", "2024-02-01T20:00:00Z", "2024-02-02T03:00:00Z"),
    sleep("deep", "2024-02-01T20:30:00Z", "2024-02-01T21:30:00Z", "deep"),
    sleep("rem", "2024-02-01T22:00:00Z", "2024-02-01T22:30:00Z", "rem"),
    sleep("awake", "2024-02-01T23:00:00Z", "2024-02-01T23:25:00Z", "awake"),
    sleep("phone", "2024-02-01T21:00:00Z", "2024-02-02T03:05:00Z", "core"),
    sleep("nap", "2024-02-02T05:00:00Z", "2024-02-02T05:25:00Z"),
  ];
  const events = nightsOf(segments.toReversed());
  expect(events.map((e) => [e.at, e.until, e.text])).toEqual([
    [
      "2024-02-01T20:00:00.000Z",
      "2024-02-02T03:05:00.000Z",
      "slept 6 h 40 min (deep 30 min, core 4 h 40 min, unstaged 1 h 30 min), awake 25 min",
    ],
    ["2024-02-02T05:00:00.000Z", "2024-02-02T05:25:00.000Z", "slept 25 min"],
  ]);
  expect(events.every((e) => SourceEvent.safeParse(e).success)).toBe(true);
  expect(
    nightsOf(
      segments.filter((s) => s.stage === "in_bed" || s.stage === "awake")
    )
  ).toEqual([]);
});

test("sync pages after its copied cursor, replaces a changed id and rebuilds a lost copy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-apple-health-"));
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-device-token";
  const base = {
    activity: "walking",
    endAt: "2024-02-02T08:00:00.000Z",
    id: "workout",
    kind: "workout",
    startAt: "2024-02-02T07:00:00.000Z",
  };
  let changed = false;
  let fail = false;
  let hasDay = false;
  let hasBadCursor = false;
  const cursors: number[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: Parameters<typeof globalThis.fetch>[0]) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const after = Number(new URL(url).searchParams.get("after"));
        cursors.push(after);
        if (fail) {
          return Promise.resolve(new Response("unavailable", { status: 503 }));
        }
        if (hasBadCursor) {
          return Promise.resolve(
            Response.json({ measurements: [{ ...base, kcal: 99, seq: after }] })
          );
        }
        if (hasDay && after < 5) {
          return Promise.resolve(
            Response.json({
              measurements: [
                {
                  ...sleep(
                    "night",
                    "2026-10-09T21:30:00Z",
                    "2026-10-09T22:40:00Z"
                  ),
                  seq: 4,
                },
                {
                  activity: "running",
                  endAt: "2026-10-10T06:42:00Z",
                  id: "run",
                  kcal: 315.4,
                  kind: "workout",
                  seq: 5,
                  startAt: "2026-10-10T06:00:00Z",
                },
              ],
            })
          );
        }
        const seq = changed ? 3 : 1;
        return Promise.resolve(
          Response.json(
            after < seq
              ? {
                  measurements: [{ ...base, kcal: changed ? 280 : 140, seq }],
                }
              : { measurements: [] }
          )
        );
      },
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  try {
    expect(hasAppleHealthCopy(dir)).toBe(false);
    expect(await hasUploadedAppleHealth()).toBe(true);
    cursors.length = 0;
    expect(readAppleHealthHolding(dir)).toBeNull();
    expect(newestAppleHealth(dir)).toEqual({ at: null });
    expect(readAppleHealth(new Date(0), undefined, { dir })).toEqual([]);
    await syncAppleHealth(dir);
    expect(hasAppleHealthCopy(dir)).toBe(true);
    changed = true;
    await syncAppleHealth(dir);
    expect(cursors).toEqual([0, 1, 1, 3]);
    const read = () => readAppleHealth(new Date(0), undefined, { dir });
    expect(read()).toHaveLength(1);
    expect(read()[0]).toMatchObject({
      text: "walking, 280 kcal",
      until: base.endAt,
    });
    expect(readAppleHealthHolding(dir)).toEqual({
      count: 1,
      earliest: base.startAt,
      noun: "readings",
    });
    expect(newestAppleHealth(dir)).toEqual({ at: base.startAt });
    expect(
      readAppleHealth(new Date(0), new Date(base.startAt), { dir })
    ).toEqual([]);
    fail = true;
    await expect(syncAppleHealth(dir)).rejects.toThrow("503");
    expect(read()).toHaveLength(1);
    fail = false;
    await syncAppleHealth(dir);
    expect(cursors.at(-1)).toBe(3);
    rmSync(dir, { recursive: true });
    await syncAppleHealth(dir);
    expect(cursors.slice(-2)).toEqual([0, 3]);
    expect(read()).toHaveLength(1);
    hasDay = true;
    await syncAppleHealth(dir);
    const sleepDay = readAppleHealth(
      new Date("2026-10-08T22:00:00Z"),
      new Date("2026-10-09T22:00:00Z"),
      { dir }
    );
    expect(sleepDay.map((e) => [e.at, e.until, e.text])).toEqual([
      [
        "2026-10-09T21:30:00.000Z",
        "2026-10-09T22:40:00.000Z",
        "slept 1 h 10 min",
      ],
    ]);
    const nextDay = readAppleHealth(
      new Date("2026-10-09T22:00:00Z"),
      new Date("2026-10-10T22:00:00Z"),
      { dir }
    );
    expect(nextDay.map((e) => e.text)).toEqual(["running, 315 kcal"]);
    expect(nextDay.every((e) => SourceEvent.safeParse(e).success)).toBe(true);
    hasBadCursor = true;
    await expect(syncAppleHealth(dir)).rejects.toThrow("cursor");
    hasBadCursor = false;
    await syncAppleHealth(dir);
    expect(cursors.at(-1)).toBe(5);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old ?? null });
    if (token === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = token;
    }
    rmSync(dir, { force: true, recursive: true });
  }
});

test("syncAppleHealth avoids creating an empty copy before the first page succeeds with measurements", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-apple-health-empty-"));
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-device-token";
  let mode: "down" | "empty" = "down";
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      () =>
        mode === "down"
          ? Promise.resolve(new Response("down", { status: 503 }))
          : Promise.resolve(Response.json({ measurements: [] })),
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  try {
    await expect(syncAppleHealth(dir)).rejects.toThrow("503");
    expect(hasAppleHealthCopy(dir)).toBe(false);
    mode = "empty";
    await syncAppleHealth(dir);
    expect(hasAppleHealthCopy(dir)).toBe(false);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old ?? null });
    if (token === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = token;
    }
    rmSync(dir, { force: true, recursive: true });
  }
});

test("overlapping awake samples exclude only shared sleeping minutes", () => {
  const hour = sleep("night", "2024-02-01T23:30:00Z", "2024-02-02T00:30:00Z");
  const awake = sleep(
    "wake",
    "2024-02-01T23:55:00Z",
    "2024-02-02T00:05:00Z",
    "awake"
  );
  const other = { ...awake, id: "other" };
  expect(nightsOf([hour, awake, other])[0]?.text).toBe(
    "slept 50 min, awake 10 min"
  );
  expect(nightsOf([hour, { ...hour, id: "awake", stage: "awake" }])).toEqual(
    []
  );
});

test("conflicting stages preserve union without stage priority, while agreeing overlaps keep their stage", () => {
  // Full conflict between two specific stages omits the breakdown instead of picking a winner.
  expect(
    nightsOf([
      sleep("d", "2024-02-01T22:00:00Z", "2024-02-01T23:00:00Z", "deep"),
      sleep("r", "2024-02-01T22:00:00Z", "2024-02-01T23:00:00Z", "rem"),
    ])[0]?.text
  ).toBe("slept 1 h");

  // Overlapping agreeing devices union cleanly; partial conflict becomes unstaged.
  expect(
    nightsOf([
      sleep("d1", "2024-02-01T22:00:00Z", "2024-02-01T22:40:00Z", "deep"),
      sleep("d2", "2024-02-01T22:20:00Z", "2024-02-01T23:00:00Z", "deep"),
      sleep("c1", "2024-02-01T22:45:00Z", "2024-02-02T00:00:00Z", "core"),
      sleep("r1", "2024-02-02T00:00:00Z", "2024-02-02T00:30:00Z", "rem"),
    ])[0]?.text
  ).toBe(
    "slept 2 h 30 min (deep 45 min, REM 30 min, core 1 h, unstaged 15 min)"
  );
});

test("awake is clamped to the actual sleep window across pre-wake, post-wake, and edge overlaps", () => {
  // Pre-sleep and post-sleep awake intervals outside the sleep window are omitted.
  expect(
    nightsOf([
      sleep("pre", "2024-02-01T21:30:00Z", "2024-02-01T22:00:00Z", "awake"),
      sleep("s1", "2024-02-01T22:00:00Z", "2024-02-02T01:00:00Z", "core"),
      sleep("mid", "2024-02-02T01:00:00Z", "2024-02-02T01:20:00Z", "awake"),
      sleep("s2", "2024-02-02T01:20:00Z", "2024-02-02T05:00:00Z", "core"),
      sleep("post", "2024-02-02T05:00:00Z", "2024-02-02T05:30:00Z", "awake"),
    ]).map((e) => [e.at, e.until, e.text])
  ).toEqual([
    [
      "2024-02-01T22:00:00.000Z",
      "2024-02-02T05:00:00.000Z",
      "slept 6 h 40 min (core 6 h 40 min), awake 20 min",
    ],
  ]);

  // Pre-wake and post-wake overlapping the edges of a broad asleep sample trim the sleep window
  // instead of reporting edge wakes as mid-sleep awake time.
  expect(
    nightsOf([
      sleep("broad", "2024-02-01T22:00:00Z", "2024-02-02T05:00:00Z"),
      sleep("pre", "2024-02-01T21:45:00Z", "2024-02-01T22:15:00Z", "awake"),
      sleep("mid1", "2024-02-02T01:00:00Z", "2024-02-02T01:15:00Z", "awake"),
      sleep("mid2", "2024-02-02T01:10:00Z", "2024-02-02T01:25:00Z", "awake"),
      sleep("post", "2024-02-02T04:40:00Z", "2024-02-02T05:10:00Z", "awake"),
    ]).map((e) => [e.at, e.until, e.text])
  ).toEqual([
    [
      "2024-02-01T22:15:00.000Z",
      "2024-02-02T04:40:00.000Z",
      "slept 6 h, awake 25 min",
    ],
  ]);
});

import { describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { captureOf, PhoneEvent, Reporting } from "./developer-reporting";

const id = crypto.randomUUID();
const start = 100;
const errors = Reporting.parse({ diagnostics: [id, start] });
const usage = Reporting.parse({ analytics: [id, start] });

describe("developer reporting", (): void => {
  it("speech queue reports use only current diagnostics consent", () => {
    for (const event of [
      "speech_upload_waiting",
      "speech_upload_deferred",
      "speech_upload_failing",
    ] as const) {
      expect(captureOf(undefined, event, start)).toBeUndefined();
      expect(captureOf(usage, event, start)).toBeUndefined();
      expect(captureOf(errors, event, start - 1)).toBeUndefined();
      expect(captureOf(errors, event, start)).toMatchObject({
        event: "$exception",
        properties: { distinct_id: id, $exception_fingerprint: event },
      });
    }
  });

  it("no consent, wrong channel, old or malformed reports never leave", (): void => {
    expect(captureOf(undefined, "crash", start)).toBeUndefined();
    expect(captureOf(usage, "app_error", start)).toBeUndefined();
    expect(captureOf(errors, "messages_searched", start)).toBeUndefined();
    expect(captureOf(errors, "crash", start - 1)).toBeUndefined();
    expect(captureOf(errors, "hang", Number.NaN)).toBeUndefined();
    expect(
      Reporting.safeParse({ analytics: ["private words", start] }).success
    ).toBe(false);
    expect(
      Reporting.safeParse({ ...usage, message: "private words" }).success
    ).toBe(false);
  });

  it("only PostHog privacy fields, a random ID and fixed event categories cross the boundary", (): void => {
    const common = Object.fromEntries([
      ["$app_version", "development"],
      ["distinct_id", id],
      ["$geoip_disable", true],
      ["$ip", "0.0.0.0"],
      ["$process_person_profile", false],
    ]);
    expect(captureOf(usage, "life_asked", start)).toStrictEqual({
      event: "life_asked",
      properties: common,
    });
    const diagnostic = captureOf(errors, "crash", start);
    expect(diagnostic?.event).toBe("$exception");
    expect(diagnostic?.properties).toStrictEqual(
      Object.fromEntries([
        ...Object.entries(common),
        ["$exception_fingerprint", "crash"],
        [
          "$exception_list",
          [
            {
              type: "crash",
              value: "crash",
              mechanism: { handled: false, type: "generic" },
            },
          ],
        ],
      ])
    );
  });
});

const STEP_SECONDS = 42;
const step = {
  event: "onboarding_step_done",
  seconds: STEP_SECONDS,
  step: "pendant",
} as const;
const pairing = [
  {
    event: "pendant_pairing_state",
    kind: "omi",
    seconds: 3,
    state: "scanning",
  },
  {
    event: "pendant_pairing_failed",
    kind: "omi",
    reason: "nothing_answered",
    seconds: 90,
  },
  { event: "pendant_paired", kind: "limitless", seconds: 75 },
  { event: "pendant_first_sync_done", kind: "limitless", seconds: 900 },
  {
    event: "pendant_pairing_state",
    kind: "omi",
    seconds: 4,
    state: "several_nearby",
  },
  { event: "pendant_chosen", kind: "omi", reason: "closest", seconds: 9 },
  {
    event: "pendant_firmware_read",
    firmware: "1.1.20",
    kind: "limitless",
    seconds: 80,
  },
  {
    event: "pendant_firmware_update",
    from: "3.0.19",
    kind: "omi",
    seconds: 0,
    state: "started",
    to: "3.0.26",
  },
  {
    event: "pendant_firmware_update",
    from: "3.0.19",
    kind: "omi",
    reason: "not_installed",
    seconds: 95,
    state: "failed",
    to: "3.0.26",
  },
] as const;

describe("the phone's onboarding and pendant pairing", (): void => {
  it("pass with their enums and seconds alone, under analytics", (): void => {
    expect(captureOf(usage, step, start)).toStrictEqual({
      event: "onboarding_step_done",
      properties: Object.fromEntries([
        ["seconds", STEP_SECONDS],
        ["step", "pendant"],
        ["$app_version", "development"],
        ["$ip", "0.0.0.0"],
        ["distinct_id", id],
        ["$process_person_profile", false],
        ["$geoip_disable", true],
      ]),
    });
    for (const report of pairing) {
      const { event, ...details } = report;
      expect(captureOf(usage, report, start)).toMatchObject({
        event,
        properties: details,
      });
    }
  });

  it("never under error reports, his Off, or with any other field or value", (): void => {
    expect(captureOf(errors, step, start)).toBeUndefined();
    expect(
      captureOf(Reporting.parse({ analytics: false }), step, start)
    ).toBeUndefined();
    for (const bad of [
      { ...step, step: "Sam's Omi" },
      { ...step, name: "Omi 4F2A" },
      { ...step, seconds: -1 },
      { ...step, seconds: 1.5 },
      { ...pairing[0], state: "near Sam" },
      { ...pairing[2], device: "AB:CD" },
      { ...pairing[5], reason: "Omi 4F2A" },
      { ...pairing[6], firmware: "1.1.20 on Sam's pendant" },
      { ...pairing[6], firmware: "v1.1.20" },
      { ...pairing[6], firmware: "1" },
      { ...pairing[6], firmware: "" },
      { ...pairing[7], from: "Omi CV 1 by Sam" },
      { ...pairing[7], kind: "limitless" },
      { ...pairing[8], reason: "Sam's phone died" },
    ]) {
      expect(PhoneEvent.safeParse(bad).success).toBe(false);
    }
  });
});

const readSender = async (
  dir: string
): Promise<typeof import("./developer-reporting")> => {
  await Bun.build({
    entrypoints: [join(import.meta.dir, "developer-reporting.ts")],
    target: "bun",
    outdir: dir,
    define: Object.fromEntries([
      ["LIFE_POSTHOG_PROJECT", '"phc_fixture"'],
      ["Bun.env.NODE_ENV", '"production"'],
      ["process.env.LIFE_NOW", '""'],
      ["process.env.LIFE_REPLAY_CLOCK", '""'],
    ]),
  });
  return import(join(dir, "developer-reporting.js"));
};

const reportAcrossRevocation = async (dir: string): Promise<void> => {
  const sender = await readSender(dir);
  const settings = join(dir, "settings.json");
  await Bun.write(
    settings,
    JSON.stringify({ reporting: usage, privateText: "secret" })
  );
  sender.reportToDeveloper(dir, "life_asked", start);
  await sender.drainReporting();
  await Bun.write(settings, "{}");
  sender.reportToDeveloper(dir, "life_asked", start + 1);
  await sender.drainReporting();
};

describe("release reporting", (): void => {
  it("the EU sender absorbs offline failures and rereads consent after revocation", async (): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "reporting-"));
    const offline = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("offline")
    );
    try {
      await reportAcrossRevocation(dir);
      expect(offline.mock.calls).toStrictEqual([
        [
          "https://eu.i.posthog.com/i/v0/e/",
          expect.objectContaining({
            redirect: "error",
            credentials: "omit",
            method: "POST",
            body: JSON.stringify({
              ...captureOf(usage, "life_asked", start),
              ...Object.fromEntries([["api_key", "phc_fixture"]]),
            }),
          }),
        ],
      ]);
    } finally {
      offline.mockRestore();
      await rm(dir, { force: true, recursive: true });
    }
  });
});

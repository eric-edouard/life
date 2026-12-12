import { describe, expect, it } from "bun:test";
import { captureOf, Reporting } from "./developer-reporting";

const id = crypto.randomUUID();
const start = 100;
const errors = Reporting.parse({ diagnostics: [id, start] });
const usage = Reporting.parse({ analytics: [id, start] });

describe("developer reporting", (): void => {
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

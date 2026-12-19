import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { Correction, WritableCorrection } from "../../records/correction";
import { CORRECTIONS } from "../store/memory-paths";
import { recordCorrection } from "./record-corrections";

test("matter-reopened is refused by recordCorrection while historical lines remain readable", async () => {
  const historical = {
    at: "2026-12-01T09:00:00Z",
    kind: "matter-reopened",
    matter: "matter_000000000001",
    schemaVersion: 1,
    steps: ["obs_000000000001"],
  };
  const before = existsSync(CORRECTIONS)
    ? readFileSync(CORRECTIONS, "utf8")
    : "";
  expect(Correction.parse(historical).kind).toBe("matter-reopened");
  expect(WritableCorrection.safeParse(historical).success).toBe(false);
  expect(
    Correction.safeParse({
      at: historical.at,
      kind: "observations-restored",
      matter: historical.matter,
      observations: historical.steps,
      schemaVersion: 1,
    }).success
  ).toBe(false);
  await expect(recordCorrection(historical)).rejects.toThrow(
    "historical matter correction"
  );
  expect(existsSync(CORRECTIONS) ? readFileSync(CORRECTIONS, "utf8") : "").toBe(
    before
  );
});

test("WritableCorrection refuses the single set of read-only matter kinds while allowing an observation lift", () => {
  const at = "2026-12-01T09:00:00Z";
  for (const correction of [
    { goal: "Fix the roof", kind: "matter-direction" },
    { important: true, kind: "matter-important" },
    { kind: "matter-reopened" },
  ]) {
    const historical = {
      ...correction,
      at,
      matter: "matter_000000000001",
      schemaVersion: 1,
      steps: ["obs_000000000001"],
    };
    expect(Correction.safeParse(historical).success).toBe(true);
    expect(WritableCorrection.safeParse(historical).success).toBe(false);
  }
  expect(
    WritableCorrection.safeParse({
      at,
      kind: "observations-restored",
      observations: ["obs_000000000001"],
      schemaVersion: 1,
    }).success
  ).toBe(true);
});

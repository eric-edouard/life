import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { Correction } from "../records/observation";
import { CORRECTIONS, recordCorrection } from "./memory-files";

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
    "never a new correction line"
  );
  expect(existsSync(CORRECTIONS) ? readFileSync(CORRECTIONS, "utf8") : "").toBe(
    before
  );
});

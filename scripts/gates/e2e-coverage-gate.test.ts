import { describe, expect, test as it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  ALL_SETUP_PAGES,
  FIXED_MAC_STEPS,
} from "@life/server/src/wire/settings/mac-step-catalog";
import { z } from "zod";

const COVERAGE_MAP_PATH = "fixtures/e2e/coverage-map.json";

const GOLDEN_FLOW_IDS = [
  "onboarding-mac",
  "onboarding-windows",
  "onboarding-phone",
  "core-question",
  "core-reply",
  "core-promise",
  "core-delegate",
  "safety-privacy",
  "pendant-free-and-zdr",
  "plugins-and-peers",
] as const;

const NonEmptyPathSchema = z.string().min(1);

const CoveredEntrySchema = z.object({
  status: z.literal("covered"),
  tests: z.array(NonEmptyPathSchema).min(1),
});

const UncoveredEntrySchema = z.object({
  reason: z.string().min(1),
  status: z.enum(["unit-only", "uncovered"]),
  tests: z.array(NonEmptyPathSchema).optional(),
});

const CoverageEntrySchema = z.discriminatedUnion("status", [
  CoveredEntrySchema,
  UncoveredEntrySchema,
]);

const GoldenFlowEntrySchema = z.object({
  spec: NonEmptyPathSchema,
  tests: z.array(NonEmptyPathSchema).min(1),
});

const CoverageMapSchema = z.object({
  features: z.record(z.string(), CoverageEntrySchema),
  goldenFlows: z.record(z.string(), GoldenFlowEntrySchema),
  schemaVersion: z.literal(1),
  setupSteps: z.record(z.string(), CoverageEntrySchema),
});

const readCoverageMap = () => {
  const raw = readFileSync(join(LIFE_CODE_DIR, COVERAGE_MAP_PATH), "utf8");
  return CoverageMapSchema.parse(JSON.parse(raw));
};

describe("e2e-coverage-gate", () => {
  it("parses fixtures/e2e/coverage-map.json against the strict schema", () => {
    const map = readCoverageMap();
    expect(map.schemaVersion).toBe(1);
    expect(Object.keys(map.features).length).toBeGreaterThan(0);
  });

  it("registers every SETUP_CATALOG page and fixed Mac step with tests or explicit status", () => {
    const map = readCoverageMap();
    const expectedIds = [
      ...ALL_SETUP_PAGES.map((page) => `page:${page}`),
      ...FIXED_MAC_STEPS.map((step) => `mac-step:${step.id}`),
    ].sort();
    const actualIds = Object.keys(map.setupSteps).sort();

    const missing = expectedIds.filter((id) => !actualIds.includes(id));
    const extra = actualIds.filter((id) => !expectedIds.includes(id));

    expect(missing).toStrictEqual([]);
    expect(extra).toStrictEqual([]);
  });

  it("registers all 10 owner-approved golden flows", () => {
    const map = readCoverageMap();
    expect(Object.keys(map.goldenFlows).sort()).toStrictEqual(
      [...GOLDEN_FLOW_IDS].sort()
    );
    for (const id of GOLDEN_FLOW_IDS) {
      expect(map.goldenFlows[id]?.spec).toBe(`.argent/e2e/${id}.yaml`);
    }
  });

  it("points only to test and spec files that exist on disk", () => {
    const map = readCoverageMap();
    const referenced = new Set<string>();

    for (const flow of Object.values(map.goldenFlows)) {
      referenced.add(flow.spec);
      for (const path of flow.tests) {
        referenced.add(path);
      }
    }
    for (const entry of [
      ...Object.values(map.setupSteps),
      ...Object.values(map.features),
    ]) {
      for (const path of entry.tests ?? []) {
        referenced.add(path);
      }
    }

    const missingFiles = [...referenced]
      .filter((relPath) => !existsSync(join(LIFE_CODE_DIR, relPath)))
      .sort();

    expect(missingFiles).toStrictEqual([]);
  });
});

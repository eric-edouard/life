import { expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { writeWhole } from "../core/files";
import { SubmittedRequestEvent as OwnerRequestLine } from "../memory/owner-requests/submitted-request-events";
import { newestToldLife, TOLD_LIFE } from "../memory/units/told-life";
import { Correction } from "../records/correction";
import { LedgerEntry } from "../records/ledger-entry";
import { MatterEvent } from "../records/matter-event";
import { MemoryLabel } from "../records/memory-label";
import { ModelAnalysisResult } from "../records/model-analysis-result";
import {
  HISTORICAL_DISCRIMINATED_LINES,
  HISTORICAL_RETIRED_LINES,
  HISTORICAL_TOLD_LIFE,
} from "./stored-record-fixtures";
import { AT } from "./stored-record-schemas";

test("every correction, matter-event and request-line discriminant retains its literal historical shape and rejects unknown keys", () => {
  for (const [name, schema] of [
    ["Correction", Correction],
    ["MatterEvent", MatterEvent],
    ["OwnerRequestLine", OwnerRequestLine],
  ] as const) {
    const fixtures = HISTORICAL_DISCRIMINATED_LINES.filter(
      (f) => f.schema === name
    );
    const kinds = schema.options.flatMap((option) => {
      const { kind } = option.shape;
      return "options" in kind ? kind.options : [kind.value];
    });
    expect(fixtures.map((f) => f.kind).sort()).toEqual(kinds.sort());
    for (const fixture of fixtures) {
      const value = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(fixture.line));
      expect([
        fixture.schema,
        fixture.kind,
        schema.safeParse(value).success,
      ]).toEqual([fixture.schema, fixture.kind, true]);
      expect(schema.safeParse({ ...value, unexpected: true }).success).toBe(
        false
      );
      expect(
        schema.safeParse({ ...value, kind: "made-up-unsupported-kind" }).success
      ).toBe(false);
    }
  }
});

test("the private told-life schema is checked through its real stored reader, with an old line and strict rejections", () => {
  mkdirSync(dirname(TOLD_LIFE), { recursive: true });
  try {
    writeWhole(TOLD_LIFE, `${HISTORICAL_TOLD_LIFE}\n`);
    expect(newestToldLife()).toEqual({ at: "2026-10-09T10:00:00.000Z" });
    writeWhole(
      TOLD_LIFE,
      `${JSON.stringify({ ...JSON.parse(HISTORICAL_TOLD_LIFE), unexpected: true })}\n`
    );
    expect(newestToldLife).toThrow();
    writeWhole(
      TOLD_LIFE,
      `${JSON.stringify({ ...JSON.parse(HISTORICAL_TOLD_LIFE), schemaVersion: 99 })}\n`
    );
    expect(newestToldLife).toThrow();
  } finally {
    rmSync(TOLD_LIFE, { force: true });
  }
});

test("retired reads, ledger acts and pre-version labels retain their historical shapes without accepting new keys", () => {
  expect(HISTORICAL_RETIRED_LINES.map((row) => row.id).sort()).toEqual([
    "label-before-version",
    "ledger-auto_add",
    "ledger-instinct",
    "read-arrival-confirm-v1",
    "read-arrival-trigger-v2",
    "read-conflict",
    "read-connection",
  ]);
  const schemas = { LedgerEntry, MemoryLabel, ModelAnalysisResult };
  for (const row of HISTORICAL_RETIRED_LINES) {
    const schema = schemas[row.name];
    const value = z.record(z.string(), z.unknown()).parse(JSON.parse(row.line));
    expect([row.id, schema.safeParse(value).success]).toEqual([row.id, true]);
    expect(schema.safeParse({ ...value, unexpected: true }).success).toBe(
      false
    );
    expect(schema.safeParse({ ...value, schemaVersion: 99 }).success).toBe(
      false
    );
  }
});

test("the request reader refuses old v1/v2 lines and current unknown keys", () => {
  for (const schemaVersion of [1, 2] as const) {
    const line = {
      historical: "made-up history",
      kind: "old-request",
      schemaVersion,
    };
    expect(OwnerRequestLine.safeParse(line).success).toBe(false);
  }
  const current = {
    at: AT,
    id: "dec_0123456789ab",
    kind: "answered",
    options: [],
    schemaVersion: 3,
    unexpected: true,
    via: "session",
  };
  expect(OwnerRequestLine.safeParse(current).success).toBe(false);
});

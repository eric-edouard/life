import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { PI_FLASH } from "@life/server/src/core/model-selection";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readSettings, Settings } from "@life/server/src/core/settings";
import { readHostUpdateStatus } from "@life/server/src/host/status/host-update-status";
import {
  MEMORY_STORE_VERSION,
  openMemoryStore,
} from "@life/server/src/memory/index/memory-store";
import { convertedFileOf } from "@life/server/src/memory/ledger/convert-instructions-v2";
import { OwnerInstruction } from "@life/server/src/memory/ledger/instructions";
import { SubmittedRequestEvent } from "@life/server/src/memory/owner-requests/submitted-request-events";
import { readUserVersion } from "@life/server/src/memory/store/projection";
import { openStore } from "@life/server/src/sources/voice-server/voice-store";
import { ROWS } from "@life/server/src/test-data/stored-record-schemas";
import { z } from "zod";

import { rollbackInputs } from "../packaging/rollback-shape";
import { testWorkspace } from "../shared/test-workspace";

// Strict, unhobbled, unified data-shape migration gate (.claude/rules/memory.md, "Changing stored data?"):
// - Category A (additive .optional() fields): frozen shipped fixtures still parse strictly -> passes with zero ceremony.
// - Category B (derived SQLite user_version bumps): stale stores auto-rebuild cleanly -> passes with zero ceremony.
// - Category C/D (breaking durable-shape changes without a forward migration step): fails loudly with one unified directive.

const FIXTURE_DIR = join(LIFE_CODE_DIR, "fixtures/migrations/v0.14");

const FrozenRecordsFixture = z.object({
  generation: z.string(),
  instructionsV1: z.array(z.record(z.string(), z.unknown())),
  ownerRequestsPreVisual: z.array(z.record(z.string(), z.unknown())),
  records: z.record(z.string(), z.unknown()),
  settings: z.object({
    current: z.record(z.string(), z.unknown()),
    legacyFlashOpenRouter: z.record(z.string(), z.unknown()),
  }),
});

const FrozenHostUpdateFixture = z.object({
  closedPhases: z.array(z.string()),
  generation: z.string(),
  statuses: z.array(z.record(z.string(), z.unknown())),
});

const DIRECTIVE =
  'Follow .claude/rules/memory.md ("Changing stored data? (Unified 5-category flow)"): keep additive fields optional (Category A), or add an ordered forward migration step in the store owner module with backup + parity test (Category C/D) instead of editing frozen shipped fixtures.';

const breakingShapeMessage = (store: string, detail: string) =>
  `Breaking durable-shape change detected on ${store} (${detail}). ${DIRECTIVE}`;

const checkFrozenRecord = (
  name: string,
  schema: z.ZodType,
  sample: unknown
): string | undefined => {
  const parsed = schema.safeParse(sample);
  return parsed.success
    ? undefined
    : breakingShapeMessage(name, parsed.error.issues[0]?.message ?? "invalid");
};

const missingRollbackInputsOf = (
  durablePaths: readonly string[],
  covered: ReadonlySet<string>
): string[] => durablePaths.filter((p) => !covered.has(p));

describe("unified data-migration gate (strict + unhobbled)", () => {
  test("every durable schema and migration file is covered by rollback-shape.ts", () => {
    const covered = new Set(rollbackInputs(LIFE_CODE_DIR));
    const recordFiles = repoFiles(
      LIFE_CODE_DIR,
      ["apps/server/src/records"],
      [".ts"]
    ).filter((f) => !f.endsWith(".test.ts"));
    const requiredDurable = [
      ...recordFiles,
      "apps/server/src/core/settings.ts",
      "apps/server/src/agent-service-reads/agent-service-schema.ts",
      "apps/server/src/agent-service-reads/agent-service-shape.ts",
      "apps/server/src/agent-service/store/store-step.ts",
      "apps/server/src/memory/ledger/instructions.ts",
      "apps/server/src/memory/owner-requests/submitted-request-events.ts",
      "apps/server/src/memory/units/told-life.ts",
      "apps/server/src/memory/index/memory-store.ts",
      "apps/server/src/memory/matters/matter-index-schema.ts",
      "apps/server/src/memory/store/projection.ts",
      "apps/server/src/sources/voice-server/voice-store.ts",
      "apps/server/src/sources/archive/archive-store.ts",
    ];
    const missing = missingRollbackInputsOf(requiredDurable, covered);
    expect(
      missing,
      missing.length > 0
        ? breakingShapeMessage(
            missing.join(", "),
            "missing from scripts/packaging/rollback-shape.ts"
          )
        : undefined
    ).toStrictEqual([]);

    // Mutation self-test: an uncovered durable schema file is caught immediately.
    expect(
      missingRollbackInputsOf(["apps/server/src/records/new-store.ts"], covered)
    ).toStrictEqual(["apps/server/src/records/new-store.ts"]);
  });

  test("frozen v0.14 records parse strictly or upgrade cleanly through their forward converters", () => {
    const fixture = FrozenRecordsFixture.parse(
      JSON.parse(readFileSync(join(FIXTURE_DIR, "records.json"), "utf8"))
    );
    const schemaByName = new Map(ROWS.map((r) => [r.name, r.schema]));

    // Every frozen v0.14 record must remain parseable (Category A passes silently; breaking Category C/D fails loudly).
    const failures: string[] = [];
    for (const [name, sample] of Object.entries(fixture.records)) {
      const schema = schemaByName.get(name);
      if (!schema) {
        failures.push(
          breakingShapeMessage(
            name,
            "schema removed from stored-record-schemas.ts without retiring its frozen generation"
          )
        );
        continue;
      }
      const problem = checkFrozenRecord(`v0.14:${name}`, schema, sample);
      if (problem !== undefined) {
        failures.push(problem);
      }
    }
    expect(failures).toStrictEqual([]);

    // Pre-Ask.visual owner request lines (v0.14) parse strictly under current SubmittedRequestEvent.
    for (const line of fixture.ownerRequestsPreVisual) {
      const problem = checkFrozenRecord(
        "v0.14:requests-for-owner.jsonl",
        SubmittedRequestEvent,
        line
      );
      expect(problem).toBeUndefined();
    }

    // Frozen v0.14 instructions v1 lines convert cleanly to strict v2 OwnerInstruction lines.
    const v1Jsonl = `${fixture.instructionsV1.map((l) => JSON.stringify(l)).join("\n")}\n`;
    const converted = convertedFileOf(v1Jsonl);
    expect(converted.changed).toBe(fixture.instructionsV1.length);
    for (const raw of converted.text.trim().split("\n")) {
      expect(OwnerInstruction.safeParse(JSON.parse(raw)).success).toBe(true);
    }

    // Frozen v0.14 settings (current + legacy Flash OpenRouter) parse/convert strictly.
    expect(
      checkFrozenRecord(
        "v0.14:settings.json",
        Settings,
        fixture.settings.current
      )
    ).toBeUndefined();
    using dir = testWorkspace();
    const legacyPath = join(dir.path, "settings.json");
    writeFileSync(
      legacyPath,
      JSON.stringify(fixture.settings.legacyFlashOpenRouter, null, 2)
    );
    const convertedSettings = readSettings(legacyPath);
    expect(convertedSettings.openrouter).toBeUndefined();
    expect(convertedSettings.agentService?.defaultSelection?.model).toBe(
      PI_FLASH
    );

    // Mutation self-test: tightening or renaming a field on a strict schema immediately trips the gate with DIRECTIVE.
    const tightened = z
      .object({
        from: z.string(),
        renamedTimezone: z.string(),
        schemaVersion: z.literal(1),
      })
      .strict();
    const mutatedProblem = checkFrozenRecord(
      "v0.14:Zone",
      tightened,
      fixture.records.Zone
    );
    expect(mutatedProblem).toContain("Breaking durable-shape change detected");
    expect(mutatedProblem).toContain(".claude/rules/memory.md");
  });

  test("frozen v0.14 watch/voice.sqlite v1 refolds cleanly while preserving Life-owned seen_at and marks", () => {
    using dir = testWorkspace();
    const voicePath = join(dir.path, "voice.sqlite");
    const seed = new Database(voicePath);
    seed.run(readFileSync(join(FIXTURE_DIR, "watch-voice-v1.sql"), "utf8"));
    seed.close();

    const { db } = openStore(dir.path);
    try {
      expect(
        db
          .query<{ seen_at: string }, []>(
            "select seen_at from refold_turn_seen where job_id = 'job_made_up_1' and turn_index = 0"
          )
          .get()?.seen_at
      ).toBe("2026-10-09T10:00:15.000Z");
      expect(
        db
          .query<{ refs: string }, []>(
            "select refs from marks where job_id = 'job_made_up_1' and turn_index = 0"
          )
          .get()?.refs
      ).toBe('["ask:made-up-1"]');
    } finally {
      db.close();
    }
  });

  test("stale derived index.sqlite (old PRAGMA user_version) auto-rebuilds cleanly to MEMORY_STORE_VERSION", () => {
    using dir = testWorkspace();
    const indexPath = join(dir.path, "index.sqlite");
    const stale = new Database(indexPath);
    stale.run("create table legacy_table (id text primary key)");
    stale.run("pragma user_version = 1");
    stale.close();

    const { db, rebuilt } = openMemoryStore(indexPath);
    try {
      expect(rebuilt).toBe(true);
      expect(readUserVersion(db)).toBe(MEMORY_STORE_VERSION);
      expect(
        db
          .query<{ name: string }, []>(
            "select name from sqlite_master where type = 'table' and name = 'legacy_table'"
          )
          .get()
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  test("shipped v0.14 /host-update payloads remain readable and keep the closed v0.14 phase set", () => {
    const fixture = FrozenHostUpdateFixture.parse(
      JSON.parse(readFileSync(join(FIXTURE_DIR, "host-update.json"), "utf8"))
    );
    const closed = new Set(fixture.closedPhases);
    using dir = testWorkspace();
    const statusPath = join(dir.path, "status.json");
    for (const sample of fixture.statuses) {
      writeFileSync(statusPath, JSON.stringify(sample));
      const read = readHostUpdateStatus(dir.path, 1_797_948_005_000);
      expect(
        read,
        `v0.14 /host-update sample ${JSON.stringify(sample)}`
      ).toBeDefined();
      expect(closed.has(read?.status.phase ?? "")).toBe(true);
    }
  });
});

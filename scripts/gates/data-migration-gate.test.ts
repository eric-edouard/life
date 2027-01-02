import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { SCHEMA } from "@life/server/src/agent-service-reads/agent-service-schema";
import { repoFiles } from "@life/server/src/core/git";
import { sha256Of } from "@life/server/src/core/hash";
import * as logModule from "@life/server/src/core/log";
import { PI_FLASH } from "@life/server/src/core/model-selection";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  APP_MACHINE_DIR,
  isPathInAppMachineDir,
} from "@life/server/src/core/platform";
import {
  migrateSettingsFile,
  readSettings,
  Settings,
  writeSettings,
} from "@life/server/src/core/settings";
import { restore } from "@life/server/src/host/backups/restore";
import {
  HOST_UPDATE_PHASES,
  readHostUpdateStatus,
} from "@life/server/src/host/updates/host-update-status";
import { runStartupAdmission } from "@life/server/src/host/updates/startup-admission";
import {
  readNextScreenSeq,
  readPendingScreenBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  readSyncedPhotoHashes,
  satellitePaths,
} from "@life/server/src/host/watcher/satellite-store";
import {
  deletionsOf,
  isGone,
} from "@life/server/src/memory/corrections/deletions";
import { preserveComputerCallTwinDeletions } from "@life/server/src/memory/delete-from-memory";
import {
  MEMORY_STORE_VERSION,
  openMemoryStore,
} from "@life/server/src/memory/index/memory-store";
import { convertedFileOf } from "@life/server/src/memory/matters/convert-instructions-v2";
import { OwnerInstruction } from "@life/server/src/memory/matters/instructions";
import { SubmittedRequestEvent } from "@life/server/src/memory/owner-requests/submitted-request-events";
import { readUserVersion } from "@life/server/src/memory/store/projection";
import { voiceUnitId } from "@life/server/src/memory/units/unit-ids";
import { ChatMarksFile } from "@life/server/src/records/chat-mark";
import { Correction } from "@life/server/src/records/correction";
import { ROWS } from "@life/server/src/test-data/stored-record-schemas";
import { voiceDbOf } from "@life/server/src/test-data/voice-store-test-db";
import { openStore } from "@life/server/src/voice-server/voice-store";
import { BLOCKS } from "@life/server/src/wire/answer-blocks";
import { z } from "zod";

import { feed } from "../../apps/voice-server/src/reads/feed";
import { removeComputerCallAudio } from "../../apps/voice-server/src/store/audio/import-staging";
import {
  COMPUTER_CALL_AUDIO_PURGE_PENDING,
  connect,
  migrateDb,
} from "../../packages/voice-db/src";
import {
  intelligenceRuns,
  transcripts,
} from "../../packages/voice-db/src/schema";
import { rollbackInputs } from "../packaging/rollback-shape";
import { testWorkspace } from "../shared/test-workspace";

// Strict, unhobbled, unified data-shape migration gate (.claude/rules/memory.md, "Changing stored data?"):
// - Category A (additive .optional() fields): frozen shipped fixtures still parse strictly -> passes with zero ceremony.
// - Category B (derived SQLite user_version bumps): stale stores auto-rebuild cleanly -> passes with zero ceremony.
// - Category C/D (breaking durable-shape changes without a forward migration step): fails loudly with one unified directive.

/** The choices shipped in v0.14 that convert: "Everything" (22 Dec 2026), and where dictation was heard (dropped, 23 Dec 2026). */
const CONVERTED_CHOICES = [
  { preferences: { minInterruptImpact: "low" } },
  { phone: { dictation: "apple" } },
  { phone: { dictation: "host" } },
  { phone: { dictation: "remote" } },
];
const FIXTURE_DIR = join(LIFE_CODE_DIR, "fixtures/migrations/v0.14");

const FrozenRecordsFixture = z.object({
  correctionVariants: z.array(z.record(z.string(), z.unknown())),
  generation: z.string(),
  instructionsV1: z.array(z.record(z.string(), z.unknown())),
  ownerRequestsPreVisual: z.array(z.record(z.string(), z.unknown())),
  records: z.record(z.string(), z.unknown()),
  settings: z.object({
    current: z.record(z.string(), z.unknown()),
    legacyFlashOpenRouter: z.record(z.string(), z.unknown()),
    selectableChoiceVariants: z.array(z.record(z.string(), z.unknown())),
    withOptionalFields: z.record(z.string(), z.unknown()),
  }),
});

const FrozenHelperFixture = z.object({
  config: z.record(z.string(), z.unknown()),
  pendingScreenBatch: z.record(z.string(), z.unknown()),
  seq: z.record(z.string(), z.unknown()),
  spool: z.array(z.record(z.string(), z.unknown())),
  syncedPhotosSql: z.string(),
  token: z.record(z.string(), z.unknown()),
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
      "apps/server/src/host/backups/code-save-schema.ts",
      "apps/server/src/core/settings-schema.ts",
      "apps/server/src/agent-service-reads/agent-service-schema.ts",
      "apps/server/src/agent-service-reads/agent-service-shape.ts",
      "apps/server/src/agent-service/store/store-step.ts",
      "apps/server/src/host/updates/convert-agent-notes.ts",
      "apps/server/src/host/updates/convert-chat-marks.ts",
      "apps/server/src/memory/matters/convert-daily-todo-limit.ts",
      "apps/server/src/memory/matters/convert-instructions-v2.ts",
      "apps/server/src/memory/matters/instructions.ts",
      "apps/server/src/memory/owner-requests/submitted-request-events.ts",
      "apps/server/src/memory/units/told-life.ts",
      "apps/server/src/memory/index/memory-store.ts",
      "apps/server/src/memory/matters/matter-index-schema.ts",
      "apps/server/src/memory/store/projection.ts",
      "apps/server/src/voice-server/voice-store.ts",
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

    // Mutation self-test: removing an actual required converter or adding an uncovered durable schema is caught.
    const withoutConverter = new Set(covered);
    withoutConverter.delete(
      "apps/server/src/memory/matters/convert-instructions-v2.ts"
    );
    expect(
      missingRollbackInputsOf(requiredDurable, withoutConverter)
    ).toStrictEqual([
      "apps/server/src/memory/matters/convert-instructions-v2.ts",
    ]);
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

    // Every Correction discriminated-union variant (including strict `deleted` with long `said`, `cuts`, `refs`, `keptMatterVersions`) is frozen and verified!
    const expectedCorrectionKinds = [
      "wrong",
      "not-important",
      "outdated",
      "keep-mine",
      "this-is",
      "not-this-person",
      "same-person",
      "reread",
      "observations-restored",
      "matter-direction",
      "matter-important",
      "owner-request-dismissed",
      "deferred",
      "step-not-yet",
      "matter-reopened",
      "move-ended",
      "not-at-organization",
      "closeness",
      "deleted",
    ];
    const coveredCorrectionKinds = new Set<string>();
    for (const sample of fixture.correctionVariants) {
      const kind = typeof sample.kind === "string" ? sample.kind : "unknown";
      coveredCorrectionKinds.add(kind);
      const problem = checkFrozenRecord(
        `v0.14:Correction(${kind})`,
        Correction,
        sample
      );
      expect(problem).toBeUndefined();
    }
    for (const kind of expectedCorrectionKinds) {
      expect(coveredCorrectionKinds.has(kind)).toBe(true);
    }
    // Regression self-test: tightening `deleted.said` max length (300 -> 100) immediately fails the gate on the frozen `deleted` sample.
    const deletedSample = fixture.correctionVariants.find(
      (s) => s.kind === "deleted"
    );
    expect(deletedSample).toBeDefined();
    const tightenedDeleted = z.object({
      kind: z.literal("deleted"),
      said: z.string().trim().min(1).max(100),
    });
    expect(
      checkFrozenRecord(
        "v0.14:Correction(deleted:tightened)",
        tightenedDeleted,
        deletedSample
      )
    ).toContain("Breaking durable-shape change detected");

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

    // Frozen v0.14 settings (current, full optional-fields coverage across all 36 v0.14 keys, + legacy Flash OpenRouter) parse/convert strictly.
    // What was retired after v0.14 (the pacing numbers, `mail`) leaves through the settings converter; everything else is as frozen.
    using numbers = testWorkspace();
    const numbersPath = join(numbers.path, "settings.json");
    /** `frozen` as the settings converter leaves it on disk. */
    const convertedOf = (frozen: unknown) => {
      writeFileSync(numbersPath, JSON.stringify(frozen));
      expect(migrateSettingsFile(numbersPath, numbers.path).changed).toBe(true);
      return z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(numbersPath, "utf8")));
    };
    const current = convertedOf(fixture.settings.current);
    expect(
      checkFrozenRecord("v0.14:settings.json", Settings, current)
    ).toBeUndefined();
    // The report by email starts off; its old sender is kept so its past mails stay out of memory.
    expect([
      current.mail,
      current.nightlyReportAccount,
      current.pastReportSender,
    ]).toEqual([undefined, undefined, "alerts@life.example.test"]);
    const withOptionalFields = convertedOf(fixture.settings.withOptionalFields);
    expect(
      checkFrozenRecord(
        "v0.14:settings.json(optional)",
        Settings,
        withOptionalFields
      )
    ).toBeUndefined();
    // Every top-level key shipped in v0.14 is represented in `withOptionalFields` (future additive optional keys remain zero-ceremony).
    const coveredSettingsKeys = new Set(Object.keys(withOptionalFields));
    expect(coveredSettingsKeys.size).toBeGreaterThanOrEqual(36);
    const omittedProblems = Object.keys(Settings.shape)
      .filter((key) => coveredSettingsKeys.has(key))
      .map((shippedKey) => {
        const omitted = z
          .object(
            Object.fromEntries(
              Object.entries(Settings.shape).filter(
                ([key]) => key !== shippedKey
              )
            )
          )
          .strict();
        return {
          problem: checkFrozenRecord(
            `v0.14:settings.json(omit:${shippedKey})`,
            omitted,
            withOptionalFields
          ),
          shippedKey,
        };
      })
      .filter(
        ({ problem }) =>
          !(
            problem?.includes("Breaking durable-shape change detected") ?? false
          )
      );
    expect(omittedProblems).toStrictEqual([]);
    // Every shipped nested user-selectable setting choice (e.g. phone.pendantLight=35, voice.transcriber, todoList, engine, sources) must remain strictly parseable!
    for (const [
      idx,
      variant,
    ] of fixture.settings.selectableChoiceVariants.entries()) {
      const problem = checkFrozenRecord(
        `v0.14:settings.json(variant:${idx})`,
        Settings,
        CONVERTED_CHOICES.some((choice) => isDeepStrictEqual(variant, choice))
          ? convertedOf(variant)
          : variant
      );
      expect(problem).toBeUndefined();
    }
    // Every nested phone setting shipped in v0.14 is represented in `withOptionalFields.phone`, and removing a nested choice (like phone.pendantLight = 35) trips the gate!
    const phoneSample = z
      .record(z.string(), z.unknown())
      .parse(withOptionalFields.phone);
    expect(Object.keys(phoneSample).length).toBeGreaterThanOrEqual(11);
    const narrowedPendantLight = z.object({
      phone: z
        .object({
          pendantLight: z
            .union([z.literal(10), z.literal(65), z.literal(100)])
            .optional(),
        })
        .strict(),
    });
    const pendant35Sample = fixture.settings.selectableChoiceVariants.find(
      (v) =>
        typeof v.phone === "object" &&
        v.phone !== null &&
        "pendantLight" in v.phone &&
        v.phone.pendantLight === 35
    );
    expect(pendant35Sample).toBeDefined();
    expect(
      checkFrozenRecord(
        "v0.14:settings.json(phone.pendantLight:35)",
        narrowedPendantLight,
        pendant35Sample
      )
    ).toContain("Breaking durable-shape change detected");

    // Category A (additive .optional() field) passes automatically with zero ceremony.
    const additiveSettings = Settings.extend({
      futureOptionalFlag: z.boolean().optional(),
    });
    expect(
      checkFrozenRecord(
        "v0.14:settings.json(additive)",
        additiveSettings,
        withOptionalFields
      )
    ).toBeUndefined();
    // Explicit regression checks for `budget` and `updateChecks` removal.
    for (const removed of [
      Settings.omit({ budget: true }),
      Settings.omit({ updateChecks: true }),
    ]) {
      const removedProblem = checkFrozenRecord(
        "v0.14:settings.json(optional)",
        removed,
        withOptionalFields
      );
      expect(removedProblem).toContain(
        "Breaking durable-shape change detected"
      );
      expect(removedProblem).toContain(".claude/rules/memory.md");
    }
    using dir = testWorkspace();
    const legacyPath = join(dir.path, "settings.json");
    writeFileSync(
      legacyPath,
      JSON.stringify(fixture.settings.legacyFlashOpenRouter, null, 2)
    );
    expect(() => readSettings(legacyPath)).toThrow();
    const migratedSettings = migrateSettingsFile(legacyPath, dir.path);
    expect(migratedSettings.changed).toBe(true);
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

  test("settings.json as v0.12's init wrote it upgrades to the current schema", () => {
    using dir = testWorkspace();
    const path = join(dir.path, "settings.json");
    const frozen = {
      agentReportSenders: [],
      agentService: { runtimes: {} },
      budget: { monthlyUsd: 20 },
      engine: "codex",
      memoryLanguage: "English",
      messaging: { agentReplies: false, readReceipts: {}, typing: {} },
      sources: ["told-life", "agent"],
    };
    writeFileSync(path, JSON.stringify(frozen));
    expect(() => readSettings(path)).toThrow();
    expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
    expect(readSettings(path)).toEqual(
      Settings.parse({
        ...frozen,
        agentService: { defaultSelection: { instanceId: "codex" } },
        phone: { siri: true },
      })
    );
  });

  test.each(["scribe", "speech"] as const)(
    "legacy connector: false and voice.transcriber (%s) convert once behind a dated backup",
    (transcriber) => {
      using dir = testWorkspace();
      const path = join(dir.path, "settings.json");
      const frozen = {
        connector: false,
        voice: { speakers: true, transcriber },
      };
      writeFileSync(path, JSON.stringify(frozen));
      expect(() => readSettings(path)).toThrow();
      const migrated = migrateSettingsFile(path, dir.path);
      expect(migrated.changed).toBe(true);
      const copies = readdirSync(dir.path).filter((f) =>
        f.startsWith("settings.json.before-")
      );
      expect(copies.length).toBe(1);
      expect(readSettings(path)).toEqual(
        Settings.parse({
          connector: { off: true },
          phone: { siri: true },
          voice: { speakers: true },
        })
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    }
  );

  // Regression case dictation-has-no-choice (it was dictation-names-no-maker): each value ever stored is dropped.
  test.each(["apple", "phone", "host", "remote"])(
    "where dictation was heard (%s) is dropped once, and a dated copy keeps it",
    (stored) => {
      using dir = testWorkspace();
      const path = join(dir.path, "settings.json");
      const frozen = z
        .object({
          settings: z.object({
            withOptionalFields: z.looseObject({
              phone: z.looseObject({ dictation: z.string() }),
            }),
          }),
        })
        .parse(
          JSON.parse(readFileSync(join(FIXTURE_DIR, "records.json"), "utf8"))
        ).settings.withOptionalFields;
      expect(frozen.phone.dictation).toBe("apple");
      frozen.phone.dictation = stored;
      const before = JSON.stringify(frozen);
      writeFileSync(path, before);
      expect(() => readSettings(path)).toThrow();
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const once = readFileSync(path, "utf8");
      // Nothing else of `phone` moved.
      const { dictation: _, ...kept } = frozen.phone;
      expect(readSettings(path).phone).toEqual(
        Settings.parse({ phone: kept }).phone
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(once);
      const copies = readdirSync(dir.path).filter((f) =>
        /^settings\.json\.before-conversion-\d{4}-\d{2}-\d{2}-/u.test(f)
      );
      expect(copies).toHaveLength(1);
      expect(readFileSync(join(dir.path, copies[0] ?? ""), "utf8")).toBe(
        before
      );
      // With no other phone setting an existing file keeps Siri on; one with `siri: false` matches a fresh install.
      writeFileSync(path, JSON.stringify({ phone: { dictation: stored } }));
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      expect(readSettings(path).phone).toEqual({ siri: true });
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);

      writeFileSync(
        path,
        JSON.stringify({ phone: { dictation: stored, siri: false } })
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const fresh = join(dir.path, "fresh.json");
      writeSettings(fresh, { phone: { siri: false } });
      expect(readFileSync(path, "utf8")).toBe(readFileSync(fresh, "utf8"));
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    }
  );

  test("frozen v0.14 watch/voice.sqlite v1 refolds cleanly while preserving Life-owned seen_at and marks", () => {
    using dir = testWorkspace();
    const voicePath = join(dir.path, "voice.sqlite");
    const seed = new Database(voicePath);
    seed.run(readFileSync(join(FIXTURE_DIR, "watch-voice-v1.sql"), "utf8"));
    seed.close();

    const db = voiceDbOf(openStore(dir.path));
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

  test("a transcript as v0.10's voice server stored it, plain JSON, reads after the archive's migration", () => {
    const db = connect(":memory:");
    migrateDb(db);
    db.$client.run("pragma foreign_keys = off");
    const parsed = { languageCode: "en", turns: [], words: [] };
    const raw = { text: "Hello from v0.10." };
    db.$client.run(
      "insert into transcripts (job_id, language_code, parsed, parser_version, raw, created_at) values ('sample', 'en', ?, 1, ?, 1000)",
      [JSON.stringify(parsed), JSON.stringify(raw)]
    );
    const read = (): unknown =>
      db
        .select({ parsed: transcripts.parsed, raw: transcripts.raw })
        .from(transcripts)
        .all();
    expect(read).toThrow();
    migrateDb(db);
    expect(read()).toEqual([{ parsed, raw }]);
    db.$client.close(true);
  });

  test("intelligence_runs with pre-v6 speaker kinds migrate idempotently behind one backup to speakerIdentities", () => {
    using dir = testWorkspace();
    const archivePath = join(dir.path, "archive.sqlite");
    const db = connect(archivePath);
    try {
      migrateDb(db);
      const jobId = "11111111-1111-4111-8111-111111111111";
      const convId = "22222222-2222-4222-8222-222222222222";
      db.insert(intelligenceRuns)
        .values({
          conversationId: convId,
          model: "claude-sonnet-5-5",
          promptVersion: 5,
          provider: "claude-code",
          result: {
            speakerKinds: [{ jobId, kind: "media", speakerLabel: "speaker_1" }],
            title: { evidenceTurnIds: [0], text: "Morning" },
          },
          state: "valid",
          turns: [{ capturedAt: null, jobId, turnIndex: 0 }],
        })
        .run();
      migrateDb(db);
      const once = db
        .select({ result: intelligenceRuns.result })
        .from(intelligenceRuns)
        .all();
      expect(once).toEqual([
        {
          result: {
            speakerIdentities: [
              {
                evidenceTurnIds: [],
                jobId,
                kind: "media",
                name: null,
                personId: null,
                speakerLabel: "speaker_1",
                withOwner: null,
              },
            ],
            title: { evidenceTurnIds: [0], text: "Morning" },
          },
        },
      ]);
      const backups = readdirSync(dir.path).filter((f) =>
        f.startsWith("archive.before-speaker-kinds.")
      );
      expect(backups).toHaveLength(1);
      // Idempotent: second run makes no changes and creates no second backup.
      migrateDb(db);
      expect(
        readdirSync(dir.path).filter((f) =>
          f.startsWith("archive.before-speaker-kinds.")
        )
      ).toHaveLength(1);
    } finally {
      db.$client.close(true);
    }
  });

  test("chat marks as v0.10 wrote them, with Archive automatically on, keep every mark and become a filter", async () => {
    using dir = testWorkspace();
    const path = join(dir.path, "chat-marks.json");
    const start = () =>
      runStartupAdmission({
        dataDir: join(dir.path, "data"),
        stateDir: dir.path,
      });
    const kept = {
      changed: [{ scope: "list", seq: 1 }],
      chats: { "chat:whatsapp|made-up": { archived: true, pinned: 1 } },
      people: {},
      seq: 1,
      sources: { line: { notify: "quiet" as const } },
    };
    const frozen = { ...kept, archiveKinds: ["business"] };
    writeFileSync(path, JSON.stringify(frozen));
    expect(ChatMarksFile.safeParse(frozen).success).toBe(false);
    await start();
    const converted = readFileSync(path, "utf8");
    const { filters, ...rest } = ChatMarksFile.parse(JSON.parse(converted));
    expect(rest).toEqual(kept);
    expect(filters?.map((f) => [f.id, f.on])).toEqual([
      ["cf_ads", true],
      ["cf_business", true],
    ]);
    await start();
    expect(readFileSync(path, "utf8")).toBe(converted);
    const copies = readdirSync(dir.path).filter((f) =>
      f.includes("before-conversion")
    );
    expect(copies).toHaveLength(1);
    expect(
      JSON.parse(readFileSync(join(dir.path, copies[0] ?? ""), "utf8"))
    ).toEqual(frozen);
  });

  test("instructions whose last line was cut short still convert, the cut line kept as it is", () => {
    const line = {
      at: "2026-12-10T09:00:00Z",
      effect: "tell",
      id: "ins_000000000001",
      said: "just tell me about travel",
      schemaVersion: 1,
      scope: "all",
      text: "About travel.",
    };
    const cut = '{"at":"2026-12-1';
    const once = convertedFileOf(`${JSON.stringify(line)}\n${cut}`);
    expect([once.changed, once.lines]).toEqual([1, 1]);
    expect(once.text.endsWith(`\n${cut}`)).toBe(true);
    // Already v2: a cut line alone never stops a start.
    const again = convertedFileOf(once.text);
    expect([again.changed, again.text]).toEqual([0, once.text]);
    expect(() => convertedFileOf(`${cut}\n`)).toThrow();
  });

  test("only the old flash alias converts on startup, preserving selected OpenRouter models and past turns", async () => {
    using dir = testWorkspace();
    const folder = join(dir.path, "agent-service");
    mkdirSync(folder);
    const path = join(folder, "agent-service.sqlite");
    const seed = new Database(path);
    seed.run(SCHEMA);
    seed.run(
      `insert into agent (id, brief, runtime, folder, model, status, created_at) values
        ('agt_flash', 'b', 'pi', '/tmp/a', '${PI_FLASH}', 'active', '2026-12-18T09:00:00Z'),
        ('agt_none', 'b', 'pi', '/tmp/b', null, 'active', '2026-12-18T09:00:00Z'),
        ('agt_other', 'b', 'pi', '/tmp/c', 'openrouter/made-up/model', 'active', '2026-12-18T09:00:00Z'),
        ('agt_v010', 'b', 'pi', '/tmp/d', 'flash', 'active', '2026-12-17T09:00:00Z'),
        ('agt_claude', 'b', 'claudeAgent', '/tmp/e', 'made-up-claude', 'active', '2026-12-18T09:00:00Z')`
    );
    seed.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, runtime, model) values (1, 'agt_other', 'asg_a', 'tick', '2026-12-18T14:00:00Z', '2026-12-18T14:01:00Z', 'pi', 'openrouter/made-up/model')"
    );
    seed.run("pragma user_version = 23");
    seed.close();
    for (const migrated of [true, false]) {
      const { agentServiceMigrated } = await runStartupAdmission({
        dataDir: join(dir.path, "data"),
        stateDir: dir.path,
      });
      expect(agentServiceMigrated).toBe(migrated);
    }
    const db = new Database(path, { readonly: true });
    expect(
      Object.fromEntries(
        db
          .query<[string, string | null], []>("select id, model from agent")
          .values()
      )
    ).toEqual({
      agt_claude: "made-up-claude",
      agt_flash: PI_FLASH,
      agt_none: null,
      agt_other: "openrouter/made-up/model",
      agt_v010: PI_FLASH,
    });
    expect(db.query("select model from turn").values()).toEqual([
      ["openrouter/made-up/model"],
    ]);
    db.close();
    expect(
      readdirSync(folder).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });

  test("a stored answer holding a block retired after v24 reads as Markdown after the start, behind one copy", async () => {
    using dir = testWorkspace();
    const folder = join(dir.path, "agent-service");
    mkdirSync(folder);
    const path = join(folder, "agent-service.sqlite");
    const seed = new Database(path);
    seed.run(SCHEMA);
    seed.run(
      "insert into thread_entry (asked_at, answer) values ('2026-12-01T00:00:00Z', ?)",
      [
        '```life:table\n{"columns":["Bead","Bags"],"from":"life:obs_000000000001","rows":[["Tila",19]],"total":19}\n```',
      ]
    );
    seed.run("pragma user_version = 24");
    seed.close();
    const start = () =>
      runStartupAdmission({
        dataDir: join(dir.path, "data"),
        stateDir: dir.path,
      });
    expect((await start()).agentServiceMigrated).toBe(true);
    expect((await start()).agentServiceMigrated).toBe(false);
    const db = new Database(path, { readonly: true });
    expect(db.query("select answer from thread_entry").values()).toEqual([
      [
        "| Bead | Bags |\n| --- | ---: |\n| Tila | 19 |\n| **Total** | **19** |\n\n[Source](life:obs_000000000001)",
      ],
    ]);
    db.close();
    expect(
      readdirSync(folder).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });

  test("stored answers holding phrase, which_person or settings.offer retired at v31 convert to Markdown behind one copy", async () => {
    using dir = testWorkspace();
    const folder = join(dir.path, "agent-service");
    mkdirSync(folder);
    const path = join(folder, "agent-service.sqlite");
    const seed = new Database(path);
    seed.run(SCHEMA);
    for (const answer of [
      '```life:phrase\n{"lang":"th","mine":"Thank you","text":"ขอบคุณ","to":"the driver"}\n```',
      '```life:which_person\n{"people":[{"name":"Kit Moreau","line":"Google contact"},{"name":"Kit Laurent","line":"your sister"}]}\n```',
      '```life:settings\n{"keys":["connection"],"offer":{"key":"quiet","label":"Keep Sam quiet?"}}\n```',
      '```life:settings\n{"offer":{"key":"quiet","label":"Keep Sam quiet?"}}\n```',
      '```life:settings\n{"keys":["connection"]}\n```',
      "```life:phrase\n{not json\n```",
    ]) {
      seed.run(
        "insert into thread_entry (asked_at, answer) values ('2026-12-25T00:00:00Z', ?)",
        [answer]
      );
    }
    seed.run("pragma user_version = 30");
    seed.close();
    const start = () =>
      runStartupAdmission({
        dataDir: join(dir.path, "data"),
        stateDir: dir.path,
      });
    expect((await start()).agentServiceMigrated).toBe(true);
    expect((await start()).agentServiceMigrated).toBe(false);
    const db = new Database(path, { readonly: true });
    expect(
      db.query("select answer from thread_entry order by id").values()
    ).toEqual([
      ["**ขอบคุณ** (the driver)\n\n*Thank you*"],
      ["- **Kit Moreau** (Google contact)\n- **Kit Laurent** (your sister)"],
      ['```life:settings\n{"keys":["connection"]}\n```\n\nKeep Sam quiet?'],
      ["Keep Sam quiet?"],
      ['```life:settings\n{"keys":["connection"]}\n```'],
      ["```\n{not json\n```"],
    ]);
    db.close();
    expect(
      readdirSync(folder).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });

  test.each([true, false])(
    "retired voice.listensToCalls (%s) is dropped once behind a dated backup with fresh-install parity",
    (enabled) => {
      using dir = testWorkspace();
      const path = join(dir.path, "settings.json");
      const withSibling = {
        voice: { listensToCalls: enabled, speakers: true },
      };
      const before = JSON.stringify(withSibling);
      writeFileSync(path, before);
      expect(() => readSettings(path)).toThrow();
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const once = readFileSync(path, "utf8");
      expect(readSettings(path)).toEqual(
        Settings.parse({ phone: { siri: true }, voice: { speakers: true } })
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(once);
      const copies = readdirSync(dir.path).filter((f) =>
        /^settings\.json\.before-conversion-\d{4}-\d{2}-\d{2}-/u.test(f)
      );
      expect(copies).toHaveLength(1);
      expect(readFileSync(join(dir.path, copies[0] ?? ""), "utf8")).toBe(
        before
      );

      // When `listensToCalls` was the only voice key, converted output matches a fresh install byte-for-byte when `phone.siri` is false.
      writeFileSync(
        path,
        JSON.stringify({
          phone: { siri: false },
          voice: { listensToCalls: enabled },
        })
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const fresh = join(dir.path, "fresh.json");
      writeSettings(fresh, { phone: { siri: false } });
      expect(readFileSync(path, "utf8")).toBe(readFileSync(fresh, "utf8"));
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    }
  );

  test("existing settings without phone.siri migrate to on once with a dated backup, while explicit false stays", () => {
    using dir = testWorkspace();
    const path = join(dir.path, "settings.json");
    const legacy = JSON.stringify({ engine: "claude" });
    writeFileSync(path, legacy);
    expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
    const once = readFileSync(path, "utf8");
    expect(readSettings(path).phone).toEqual({ siri: true });
    expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(once);
    const copies = readdirSync(dir.path).filter((f) =>
      /^settings\.json\.before-conversion-\d{4}-\d{2}-\d{2}-/u.test(f)
    );
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(dir.path, copies[0] ?? ""), "utf8")).toBe(legacy);

    writeFileSync(
      path,
      JSON.stringify({ engine: "claude", phone: { siri: false } })
    );
    expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    expect(readSettings(path).phone).toEqual({ siri: false });
  });

  test("stored answers naming a retired or renamed setting in life:settings convert behind one copy", async () => {
    using dir = testWorkspace();
    const folder = join(dir.path, "agent-service");
    mkdirSync(folder);
    const path = join(folder, "agent-service.sqlite");
    const seed = new Database(path);
    seed.run(SCHEMA);
    for (const answer of [
      '```life:settings\n{"keys":["voice.listensToCalls"]}\n```',
      '```life:settings\n{"keys":["host.screenOnPhone","voice.listensToCalls"]}\n```',
      '```life:settings\n{"keys":["connection"]}\n```',
      '```life:settings\n{"keys":["mail"]}\n```',
    ]) {
      seed.run(
        "insert into thread_entry (asked_at, answer) values ('2026-12-28T00:00:00Z', ?)",
        [answer]
      );
    }
    seed.run("pragma user_version = 31");
    seed.close();
    const start = () =>
      runStartupAdmission({
        dataDir: join(dir.path, "data"),
        stateDir: dir.path,
      });
    expect((await start()).agentServiceMigrated).toBe(true);
    expect((await start()).agentServiceMigrated).toBe(false);
    const db = new Database(path, { readonly: true });
    const rows = db
      .query<[string], []>("select answer from thread_entry order by id")
      .values();
    db.close();
    expect(rows).toEqual([
      ["Call recording (removed)"],
      ['```life:settings\n{"keys":["host.screenOnPhone"]}\n```'],
      ['```life:settings\n{"keys":["connection"]}\n```'],
      ['```life:settings\n{"keys":["nightlyReportAccount"]}\n```'],
    ]);
    // Remaining settings blocks still parse strictly under current BLOCKS.settings.body.
    const settingsPayloads = rows
      .map(([text]) =>
        typeof text === "string"
          ? /^```life:settings\n([\s\S]+)\n```$/u.exec(text)?.[1]
          : undefined
      )
      .filter((payload): payload is string => payload !== undefined);
    expect(settingsPayloads).toHaveLength(3);
    expect(
      settingsPayloads.every(
        (payload) => BLOCKS.settings.body.safeParse(JSON.parse(payload)).success
      )
    ).toBe(true);
    expect(
      readdirSync(folder).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });

  test("startup admission deletes known call-sound spool files across active and retired spools, preserves unrecognized files and symlinks, and never touches live APP_MACHINE_DIR from a checkout", async () => {
    // Checkout isolation guard.
    expect(isPathInAppMachineDir(join(APP_MACHINE_DIR, "call-sound"))).toBe(
      true
    );

    // 1. Active `call-sound` and previously retired `call-sound.retired-*` holding only known files are deleted whole.
    using emptyDir = testWorkspace();
    const emptySpool = join(emptyDir.path, "call-sound");
    const priorRetired = join(
      emptyDir.path,
      "call-sound.retired-2026-12-28-00-00-00.000Z-abc"
    );
    mkdirSync(emptySpool);
    mkdirSync(priorRetired);
    writeFileSync(
      join(emptySpool, "sent.json"),
      JSON.stringify({ next: 1, source: "computer:test" })
    );
    writeFileSync(join(emptySpool, "000000000001-1735344000000.part"), "tmp");
    writeFileSync(join(emptySpool, "000000000001-1735344000000"), "opus-bytes");
    writeFileSync(join(priorRetired, "000000000002-1735344001000"), "old-opus");
    await runStartupAdmission({
      dataDir: join(emptyDir.path, "data"),
      machineDir: emptyDir.path,
      stateDir: join(emptyDir.path, "state"),
    });
    expect(readdirSync(emptyDir.path).includes("call-sound")).toBe(false);
    expect(
      readdirSync(emptyDir.path).some((f) =>
        f.startsWith("call-sound.retired-")
      )
    ).toBe(false);

    // 2. Known call-sound files are removed while unrecognized files and symlinks are preserved untouched.
    using mixedDir = testWorkspace();
    const activeSpool = join(mixedDir.path, "call-sound");
    const outsideFile = join(mixedDir.path, "outside.txt");
    mkdirSync(activeSpool);
    writeFileSync(outsideFile, "untouched-outside");
    writeFileSync(
      join(activeSpool, "000000000001-1735344000000"),
      "opus-bytes"
    );
    writeFileSync(join(activeSpool, "keep-me.txt"), "unrecognized");
    symlinkSync(outsideFile, join(activeSpool, "000000000009-1735344009000"));
    await runStartupAdmission({
      dataDir: join(mixedDir.path, "data"),
      machineDir: mixedDir.path,
      stateDir: join(mixedDir.path, "state"),
    });
    expect(existsSync(join(activeSpool, "000000000001-1735344000000"))).toBe(
      false
    );
    expect(readFileSync(join(activeSpool, "keep-me.txt"), "utf8")).toBe(
      "unrecognized"
    );
    expect(readFileSync(outsideFile, "utf8")).toBe("untouched-outside");

    // 3. Unreadable spool and locked file removal: log failure, preserve contents, never block startup.
    const logged: { data: Record<string, unknown>; kind: string }[] = [];
    const logSpy = spyOn(logModule, "log").mockImplementation((kind, data) => {
      logged.push({ data: data ?? {}, kind });
    });
    try {
      using lockedDir = testWorkspace();
      const lockedMachine = join(lockedDir.path, "machine");
      const lockedSpool = join(lockedMachine, "call-sound");
      mkdirSync(lockedSpool, { recursive: true });
      writeFileSync(
        join(lockedSpool, "000000000002-1735344001000"),
        "unsent-audio"
      );
      chmodSync(lockedSpool, 0o555);
      try {
        await runStartupAdmission({
          dataDir: join(lockedDir.path, "data"),
          machineDir: lockedMachine,
          stateDir: join(lockedDir.path, "state"),
        });
      } finally {
        chmodSync(lockedSpool, 0o755);
      }
      expect(
        readFileSync(join(lockedSpool, "000000000002-1735344001000"), "utf8")
      ).toBe("unsent-audio");
      expect(
        logged.some(
          (entry) =>
            entry.kind === "call-sound.spool.failed" &&
            entry.data.action === "remove"
        )
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  test("preserveComputerCallTwinDeletions preserves Pendant twins across refs, cuts, conversation-days, and 2s fallback, is idempotent, and refuses incomplete/missing stores", async () => {
    using dir = testWorkspace();
    const dataDir = join(dir.path, "data");
    const stateDir = join(dir.path, "state");
    const machineDir = join(dir.path, "machine");
    mkdirSync(join(dataDir, "memory"), { recursive: true });
    mkdirSync(join(stateDir, "watch"), { recursive: true });
    mkdirSync(join(machineDir, "voice"), { recursive: true });

    const isoAt = (s: number) =>
      new Date(Date.UTC(2026, 11, 24, 10, 0, s)).toISOString();
    writeFileSync(
      join(dataDir, "memory", "zones.jsonl"),
      `${JSON.stringify({ from: "2026-01-01T00:00:00.000Z", tz: "UTC" })}\n`
    );

    const seedVoiceV4 = (refolding: number) => {
      const db = new Database(join(stateDir, "watch", "voice.sqlite"));
      db.run(`
        drop table if exists conversations;
        drop table if exists turns;
        drop table if exists transcription_jobs;
        drop table if exists feed_state;
        create table conversations (id text primary key, start_at text not null, end_at text not null, kind text not null, state text not null, successor text, closed integer not null default 0);
        create table turns (job_id text not null, turn_index integer not null, conversation_id text not null, start_at text not null, person_id text, person_name text, is_owner integer not null default 0, end_at text, seen_at text, speaker_basis text, speaker_label text, is_no_one integer not null default 0, primary key (job_id, turn_index));
        create table transcription_jobs (id text primary key, ended_on_silence integer, state text, source_id text, first_page integer, last_page integer, capture_start text, capture_end text, wake_start_at text, wake_end_at text, wake_speech_end_at text, wake_closed integer);
        create table feed_state (id integer primary key check (id = 1), refolding integer not null);
        insert into feed_state values (1, ${refolding});
        pragma user_version = 4;
      `);
      // Computer recording + Pendant recording covering:
      // - turn 0 (10..15s): direct ref deletion on computer
      // - turn 1 (30..35s): cut on computer
      // - turn 2 (50..55s): conversation-day unit deletion on computer
      // - turn 3 (70..73s vs Pendant 74..76s): 1s gap -> within 2s SAME_ASK_S fallback (no direct IS_COPY match!)
      // - turn 4 (90..95s): NOT deleted -> Pendant twin must NOT be deleted!
      db.run(
        `insert into conversations values
          ('mac-conv', ?, ?, 'conversation', 'summarized', null, 1),
          ('mac-unit-conv', ?, ?, 'conversation', 'summarized', null, 1),
          ('pen-conv', ?, ?, 'conversation', 'summarized', null, 1)`,
        [isoAt(0), isoAt(120), isoAt(45), isoAt(60), isoAt(0), isoAt(120)]
      );
      db.run(
        `insert into transcription_jobs (id, state, source_id, capture_start, capture_end) values
          ('jm', 'completed', 'computer:mac-1', ?, ?),
          ('jm-unit', 'completed', 'computer:mac-1', ?, ?),
          ('jp', 'completed', 'pendant-1', ?, ?)`,
        [isoAt(0), isoAt(120), isoAt(45), isoAt(60), isoAt(0), isoAt(120)]
      );
      db.run(
        `insert into turns (job_id, turn_index, conversation_id, start_at, end_at, is_owner) values
          ('jm', 0, 'mac-conv', ?, ?, 1),
          ('jm', 1, 'mac-conv', ?, ?, 1),
          ('jm-unit', 0, 'mac-unit-conv', ?, ?, 1),
          ('jm', 3, 'mac-conv', ?, ?, 1),
          ('jm', 4, 'mac-conv', ?, ?, 1),
          ('jp', 0, 'pen-conv', ?, ?, 1),
          ('jp', 1, 'pen-conv', ?, ?, 1),
          ('jp', 2, 'pen-conv', ?, ?, 1),
          ('jp', 3, 'pen-conv', ?, ?, 1),
          ('jp', 4, 'pen-conv', ?, ?, 1)`,
        [
          isoAt(10),
          isoAt(15),
          isoAt(30),
          isoAt(35),
          isoAt(50),
          isoAt(55),
          isoAt(70),
          isoAt(73),
          isoAt(90),
          isoAt(95),
          isoAt(10),
          isoAt(15),
          isoAt(30),
          isoAt(35),
          isoAt(50),
          isoAt(55),
          isoAt(74),
          isoAt(76),
          isoAt(90),
          isoAt(95),
        ]
      );
      db.close(true);
    };

    const unitId = voiceUnitId("mac-unit-conv", "2026-12-24");
    writeFileSync(
      join(dataDir, "memory", "corrections.jsonl"),
      `${JSON.stringify({
        at: "2026-12-24T12:00:00.000Z",
        cuts: [
          {
            digest: "0000000000000001",
            from: 0,
            ref: `jm:1@${isoAt(30)}`,
            to: 5,
          },
        ],
        kind: "deleted",
        oldHashes: [],
        refs: [`jm:0@${isoAt(10)}`, unitId, `jm:3@${isoAt(70)}`],
        said: "deadbeef00000001",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      })}\n`
    );

    // 1. Missing watch/voice.sqlite while voice archive exists must refuse!
    writeFileSync(join(machineDir, "voice", "archive.sqlite"), "placeholder");
    await expect(
      preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir,
        machineDir,
        now: () => Date.parse("2026-12-28T01:00:00.000Z"),
        stateDir,
      })
    ).rejects.toThrow("watch/voice.sqlite is missing");

    // 2. Mid-refold (refolding = 1) store must refuse!
    seedVoiceV4(1);
    await expect(
      preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir,
        machineDir,
        now: () => Date.parse("2026-12-28T01:00:00.000Z"),
        stateDir,
      })
    ).rejects.toThrow("mid-refold");

    // 3. Interrupted incremental sync (refolding = 0, but cursor.json has more=true OR lags behind archive maxSeq) must refuse!
    seedVoiceV4(0);
    writeFileSync(
      join(stateDir, "watch", "cursor.json"),
      JSON.stringify({ cursor: "50", more: true })
    );
    await expect(
      preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir,
        machineDir,
        now: () => Date.parse("2026-12-28T01:00:00.000Z"),
        stateDir,
      })
    ).rejects.toThrow("mid-incremental-sync");

    writeFileSync(
      join(stateDir, "watch", "cursor.json"),
      JSON.stringify({ cursor: "50.10" })
    );
    await expect(
      preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir,
        machineDir,
        now: () => Date.parse("2026-12-28T01:00:00.000Z"),
        stateDir,
      })
    ).rejects.toThrow("lags behind voice archive");

    // 3b. Cursor ahead of archive (feed treats as restore requiring replay from 0) must also refuse!
    writeFileSync(
      join(stateDir, "watch", "cursor.json"),
      JSON.stringify({ cursor: "76.50", more: false })
    );
    await expect(
      preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir,
        machineDir,
        now: () => Date.parse("2026-12-28T01:00:00.000Z"),
        stateDir,
      })
    ).rejects.toThrow("ahead of voice archive");

    // 4. Caught-up v4 store with a real full-pull `seq.began` cursor ("75.50") covering archive maxSeq preserves all 4 Pendant twins!
    writeFileSync(
      join(stateDir, "watch", "cursor.json"),
      JSON.stringify({ cursor: "75.50", more: false })
    );
    const first = await preserveComputerCallTwinDeletions({
      archiveState: { hasComputerCalls: true, maxSeq: 75 },
      commit: false,
      dataDir,
      machineDir,
      now: () => Date.parse("2026-12-28T01:00:00.000Z"),
      stateDir,
    });
    expect(first).toBe(4);
    const lines = readFileSync(
      join(dataDir, "memory", "corrections.jsonl"),
      "utf8"
    )
      .trim()
      .split("\n")
      .map((l) => Correction.parse(JSON.parse(l)));
    expect(lines).toHaveLength(2);
    const deletions = deletionsOf(lines);
    expect(isGone("jp:0", deletions)).toBe(true);
    expect(isGone("jp:1", deletions)).toBe(true);
    expect(isGone("jp:2", deletions)).toBe(true);
    expect(isGone("jp:3", deletions)).toBe(true);
    expect(isGone("jp:4", deletions)).toBe(false);

    // 5. Re-running is a 100% idempotent no-op!
    const second = await preserveComputerCallTwinDeletions({
      archiveState: { hasComputerCalls: true, maxSeq: 75 },
      commit: false,
      dataDir,
      machineDir,
      now: () => Date.parse("2026-12-28T01:01:00.000Z"),
      stateDir,
    });
    expect(second).toBe(0);
    expect(
      readFileSync(join(dataDir, "memory", "corrections.jsonl"), "utf8")
        .trim()
        .split("\n")
    ).toHaveLength(2);

    // 6. Production restore() path with an incoming voice archive (`voiceArchivePath`, exercising real `voice-server archive-seq`):
    //    refuses lagging and ahead-of-archive cursors without mutating target, and preserves twins on matching `seq.began` cursor.
    const srcInstall = {
      archive: join(dir.path, "restore-src-archive"),
      data: join(dir.path, "restore-src-data"),
      state: join(dir.path, "restore-src-state"),
    };
    mkdirSync(join(srcInstall.data, "memory"), { recursive: true });
    mkdirSync(join(srcInstall.state, "watch"), { recursive: true });
    mkdirSync(srcInstall.archive, { recursive: true });
    copyFileSync(
      join(dataDir, "memory", "zones.jsonl"),
      join(srcInstall.data, "memory", "zones.jsonl")
    );
    writeFileSync(
      join(srcInstall.data, "memory", "corrections.jsonl"),
      `${
        readFileSync(join(dataDir, "memory", "corrections.jsonl"), "utf8")
          .trim()
          .split("\n")[0]
      }\n`
    );
    copyFileSync(
      join(stateDir, "watch", "voice.sqlite"),
      join(srcInstall.state, "watch", "voice.sqlite")
    );
    // Real voice archive with a computer:* source and max(change_log.seq) = 75.
    const incomingVoiceDb = join(dir.path, "incoming-voice-archive.sqlite");
    const vdb = connect(incomingVoiceDb);
    migrateDb(vdb);
    const vNow = Date.parse("2026-12-25T10:00:00.000Z");
    vdb.$client.run(
      "insert into sources (id, created_at, updated_at) values ('computer:mac-1', ?, ?)",
      [vNow, vNow]
    );
    vdb.$client.run(
      "insert into change_log (seq, kind, ref, at) values (75, 'job', 'j-comp', ?)",
      [vNow]
    );
    vdb.$client.close(true);

    const runStagedRestoreWithCursor = async (
      cursorValue: string,
      label: string
    ) => {
      const stagedExport = join(dir.path, `export-${label}`);
      mkdirSync(join(stagedExport, "data", "memory"), { recursive: true });
      mkdirSync(join(stagedExport, "state", "watch"), { recursive: true });
      copyFileSync(
        join(srcInstall.data, "memory", "zones.jsonl"),
        join(stagedExport, "data", "memory", "zones.jsonl")
      );
      copyFileSync(
        join(srcInstall.data, "memory", "corrections.jsonl"),
        join(stagedExport, "data", "memory", "corrections.jsonl")
      );
      copyFileSync(
        join(srcInstall.state, "watch", "voice.sqlite"),
        join(stagedExport, "state", "watch", "voice.sqlite")
      );
      writeFileSync(
        join(stagedExport, "state", "watch", "cursor.json"),
        JSON.stringify({ cursor: cursorValue, more: false })
      );
      const relFiles = [
        "data/memory/corrections.jsonl",
        "data/memory/zones.jsonl",
        "state/watch/cursor.json",
        "state/watch/voice.sqlite",
      ];
      const files = await Promise.all(
        relFiles.map(async (rel) => {
          const full = join(stagedExport, rel);
          const st = statSync(full);
          return {
            mtime: st.mtimeMs,
            path: rel,
            sha256: await sha256Of(full),
            size: st.size,
          };
        })
      );
      const vCheck = new Database(
        join(stagedExport, "state", "watch", "voice.sqlite"),
        { readonly: true }
      );
      const voiceRows = Object.fromEntries(
        vCheck
          .query<{ name: string }, []>(
            "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'"
          )
          .all()
          .map(({ name }) => [
            name,
            vCheck
              .query<{ n: number }, []>(`select count(*) as n from "${name}"`)
              .get()?.n ?? 0,
          ])
      );
      vCheck.close();
      writeFileSync(
        join(stagedExport, "manifest.json"),
        JSON.stringify(
          {
            counts: {
              head: null,
              lines: {
                "memory/corrections.jsonl": 1,
                "memory/zones.jsonl": 1,
              },
              rows: {
                "state/watch/voice.sqlite": voiceRows,
              },
            },
            createdAt: "2026-12-28T01:00:00.000Z",
            files,
            format: 1,
            leftOut: [],
          },
          null,
          2
        )
      );
      const destInstall = {
        archive: join(dir.path, `dest-archive-${label}`),
        data: join(dir.path, `dest-data-${label}`),
        state: join(dir.path, `dest-state-${label}`),
      };
      mkdirSync(destInstall.archive, { recursive: true });
      mkdirSync(destInstall.data, { recursive: true });
      mkdirSync(destInstall.state, { recursive: true });
      await restore(stagedExport, destInstall, {
        voiceArchivePath: incomingVoiceDb,
      });
      return destInstall;
    };

    await expect(runStagedRestoreWithCursor("50.10", "lag")).rejects.toThrow(
      "lags behind voice archive"
    );
    expect(
      existsSync(join(dir.path, "dest-data-lag", "memory", "corrections.jsonl"))
    ).toBe(false);

    await expect(runStagedRestoreWithCursor("90.50", "ahead")).rejects.toThrow(
      "ahead of voice archive"
    );
    expect(
      existsSync(
        join(dir.path, "dest-data-ahead", "memory", "corrections.jsonl")
      )
    ).toBe(false);

    const restoredOk = await runStagedRestoreWithCursor("75.50", "ok");
    const restoredLines = readFileSync(
      join(restoredOk.data, "memory", "corrections.jsonl"),
      "utf8"
    )
      .trim()
      .split("\n")
      .map((l) => Correction.parse(JSON.parse(l)));
    expect(restoredLines).toHaveLength(2);
    expect(isGone("jp:0", deletionsOf(restoredLines))).toBe(true);
    expect(isGone("jp:3", deletionsOf(restoredLines))).toBe(true);
    expect(isGone("jp:4", deletionsOf(restoredLines))).toBe(false);
  });

  test("migrateDb + removeComputerCallAudio purge computer:* calls behind a restorable pre-DDL backup, emit feed removals, protect shared keys & symlinks, survive post-commit crash, and stay idempotent", async () => {
    using dir = testWorkspace();
    const dbPath = join(dir.path, "archive.sqlite");
    const audioDir = join(dir.path, "audio");
    const externalDir = join(dir.path, "external-do-not-touch");
    mkdirSync(audioDir, { recursive: true });
    mkdirSync(externalDir, { recursive: true });

    // Pre-existing unrelated backup must NEVER be silently reused.
    writeFileSync(
      join(dir.path, "archive.before-delete-computer-calls.old.sqlite"),
      "unrelated-prior"
    );

    const db = connect(dbPath);
    migrateDb(db);
    const now = new Date("2026-12-25T10:00:00.000Z").getTime();
    const compJob = "11111111-1111-4111-8111-111111111111";
    const compConv = "00000000-0000-8001-8000-000000000001";
    const compChap = "22222222-2222-4222-8222-222222222222";
    const compRun = "33333333-3333-4333-8333-333333333333";
    const compSample = "44444444-4444-4444-8444-444444444444";
    const compPassage = "55555555-5555-4555-8555-555555555555";
    const penJob = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const penConv = "00000000-0000-8000-8000-000000000001";
    const penSample = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const omiJob = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const impJob = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const personId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

    const putAudio = (key: string, body: string) => {
      const abs = join(audioDir, key);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    };

    // Audio files: computer-only (including a non-prefix jobs/*.ogg key!), shared keys across all 4 tables, and kept Pendant/Omi/import files.
    const compBlockKey = `blocks/computer:mac-1/1-aaa.ogg`;
    const compFragKey = `fragments/computer:mac-1/1-bbb.ogg`;
    const compPageKey = `pages/computer:mac-1/1-ccc.bin`;
    const compLegacyKey = `jobs/computer-legacy-only.ogg`;
    const compPackKey = `blocks/computer:mac-1/comp-only-pack.ogg`;
    const sharedJobKey = `blocks/computer:mac-1/shared-job.ogg`;
    const sharedFragKey = `fragments/computer:mac-1/shared-frag.ogg`;
    const sharedPageKey = `pages/computer:mac-1/shared-page.bin`;
    const sharedPackKey = `blocks/computer:mac-1/shared-pack.ogg`;
    const penBlockKey = `blocks/pendant-1/1-pen.ogg`;
    const omiBlockKey = `blocks/android-omi-abc/1-omi.ogg`;
    const impKey = `jobs/import-keep.ogg`;
    for (const [k, v] of [
      [compBlockKey, "comp-block"],
      [compFragKey, "comp-frag"],
      [compPageKey, "comp-page"],
      [compLegacyKey, "comp-legacy"],
      [compPackKey, "comp-pack"],
      [sharedJobKey, "keep-shared-job"],
      [sharedFragKey, "keep-shared-frag"],
      [sharedPageKey, "keep-shared-page"],
      [sharedPackKey, "keep-shared-pack"],
      [penBlockKey, "keep-pendant"],
      [omiBlockKey, "keep-omi"],
      [impKey, "keep-import"],
    ] as const) {
      putAudio(k, v);
    }
    // Symlink trap under AUDIO_DIR/blocks/computer:symlink -> externalDir.
    writeFileSync(join(externalDir, "precious.ogg"), "do-not-delete");
    symlinkSync(externalDir, join(audioDir, "blocks", "computer:symlink"));

    // Seed DB with full computer:* graph + Pendant + android-omi-* + import:* + shared person + shared keys.
    db.$client.run(
      `insert into people (id, name, aliases, created_at, updated_at) values (?, 'Sample Speaker', '[]', ?, ?)`,
      [personId, now, now]
    );
    db.$client.run(
      `insert into sources (id, created_at, updated_at) values
        ('computer:mac-1', ?, ?), ('pendant-1', ?, ?), ('android-omi-abc', ?, ?), ('import:old-1', ?, ?)`,
      [now, now, now, now, now, now, now, now]
    );
    const insertJob = db.$client.query(
      `insert into transcription_jobs
        (id, source_id, object_key, audio_sha256, state, capture_start, capture_end, admitted_at, billable_seconds, prepared_duration_seconds, settings, settings_hash, created_at, updated_at)
       values (?, ?, ?, ?, 'completed', ?, ?, ?, 10.0, 10.0, '{"keyterms":[],"languageCode":null,"numSpeakers":null}', 'sh', ?, ?)`
    );
    for (const [id, src, key, sha, s, e] of [
      [compJob, "computer:mac-1", compBlockKey, "sha1", now, now + 10_000],
      [
        "12121212-1212-4121-8121-121212121212",
        "computer:mac-1",
        compLegacyKey,
        "sha2",
        now + 1000,
        now + 2000,
      ],
      [penJob, "pendant-1", penBlockKey, "sha3", now, now + 10_000],
      [omiJob, "android-omi-abc", omiBlockKey, "sha4", now, now + 10_000],
      [impJob, "import:old-1", impKey, "sha5", now, now + 10_000],
      [
        "99999999-9999-4999-8999-999999999999",
        "pendant-1",
        sharedJobKey,
        "sha6",
        now + 5000,
        now + 6000,
      ],
    ] as const) {
      insertJob.run(id, src, key, sha, s, e, now, now, now);
    }
    db.$client.run(
      `insert into speech_fragments (id, source_id, pages, object_key, audio_sha256, capture_start, capture_end, map, job_id, created_at) values
        ('f1111111-1111-4111-8111-111111111111', 'computer:mac-1', '[[1,1]]', ?, 's1', ?, ?, '{"segments":[[0,2000]],"separatorMs":0}', ?, ?),
        ('f2222222-2222-4222-8222-222222222222', 'pendant-1', '[[2,2]]', ?, 's2', ?, ?, '{"segments":[[0,2000]],"separatorMs":0}', null, ?)`,
      [
        compFragKey,
        now,
        now + 2000,
        compJob,
        now,
        sharedFragKey,
        now,
        now + 2000,
        now,
      ]
    );
    db.$client.run(
      `insert into raw_pages (source_id, page_index, codec, object_key, offset, length, sha256, received_at) values
        ('computer:mac-1', 1, 'computer', ?, 0, 10, 'p1', ?),
        ('android-omi-abc', 1, 'omi', ?, 0, 10, 'p2', ?)`,
      [compPageKey, now, sharedPageKey, now]
    );
    db.$client.run(
      `insert into backup_files (key, kind, source_id, name, sha256, bytes, created_at) values
        (?, 'pack', 'pendant-1', 'p1', 'b1', 10, ?),
        ('blocks/computer:mac-1/comp-only-pack.ogg', 'pack', 'computer:mac-1', 'c1', 'b2', 10, ?)`,
      [sharedPackKey, now, now]
    );
    db.$client.run(
      `insert into conversations (id, source_id, capture_started_at, capture_ended_at, kind, state, created_at, updated_at) values
        (?, 'computer:mac-1', ?, ?, 'conversation', 'summarized', ?, ?),
        (?, 'pendant-1', ?, ?, 'conversation', 'summarized', ?, ?)`,
      [
        compConv,
        now,
        now + 10_000,
        now,
        now,
        penConv,
        now,
        now + 10_000,
        now,
        now,
      ]
    );
    db.$client.run(
      `insert into chapters (id, conversation_id, start_at, end_at, title, summary, updated_at) values
        (?, ?, ?, ?, 'Call', 'Summary', ?)`,
      [compChap, compConv, now, now + 10_000, now]
    );
    db.$client.run(
      `insert into intelligence_runs (id, conversation_id, state, provider, model, prompt_version, raw, turns, created_at, updated_at) values
        (?, ?, 'valid', 'openrouter', 'm1', 12, '[]', '[]', ?, ?)`,
      [compRun, compConv, now, now]
    );
    db.$client.run(
      `insert into intelligence_calls (run_id, stage, key, call, created_at) values
        (?, 'summarize', 'k1', '{}', ?)`,
      [compRun, now]
    );
    db.$client.run(
      `insert into transcripts (job_id, raw, parsed, language_code, parser_version, created_at) values
        (?, '{}', '{"turns":[]}', 'en', 1, ?),
        (?, '{}', '{"turns":[]}', 'en', 1, ?)`,
      [compJob, now, penJob, now]
    );
    db.$client.run(
      `insert into turns (job_id, turn_index, speaker_label, start_at, end_at, language, text, words) values
        (?, 0, 'A', ?, ?, 'en', 'secret call', '[]'),
        (?, 0, 'A', ?, ?, 'en', 'pendant speech', '[]')`,
      [compJob, now, now + 3000, penJob, now, now + 3000]
    );
    db.$client.run(
      `insert into speaker_assignments (id, job_id, speaker_label, status, source, person_id, updated_at) values
        ('a1', ?, 'A', 'confirmed', 'owner', ?, ?),
        ('a2', ?, 'A', 'confirmed', 'owner', ?, ?)`,
      [compJob, personId, now, penJob, personId, now]
    );
    db.$client.run(
      `insert into voice_samples (id, job_id, conversation_id, turn_index, speaker_label, duration_seconds, embedding, model_id, model_revision, created_at) values
        (?, ?, ?, 0, 'A', 3.0, '[0.1]', 'm', '1', ?),
        (?, ?, ?, 0, 'A', 3.0, '[0.2]', 'm', '1', ?)`,
      [compSample, compJob, compConv, now, penSample, penJob, penConv, now]
    );
    db.$client.run(
      `insert into voice_profiles (id, person_id, sample_id, created_at) values
        ('vp1', ?, ?, ?),
        ('vp2', ?, ?, ?)`,
      [personId, compSample, now, personId, penSample, now]
    );
    db.$client.run(
      `insert into search_passages (id, conversation_id, job_id, first_turn, last_turn, language_code, model, person_ids, speakers, text, text_hash, embedding, created_at) values
        (?, ?, ?, 0, 0, 'en', 'm', '[]', '[]', 'computer secret words', 'h1', zeroblob(4), ?)`,
      [compPassage, compConv, compJob, now]
    );
    db.$client.run(
      `insert into search_passage_people (person_id, passage_id) values (?, ?)`,
      [personId, compPassage]
    );
    db.$client.run(
      `insert into search_index (conversation_id, model, indexed_at) values (?, 'm', ?)`,
      [compConv, now]
    );
    db.$client.run(
      `insert into page_pieces (source_id, first_page, last_page, span_first, start_at, end_at, speech) values ('computer:mac-1', 1, 1, 1, ?, ?, '[]')`,
      [now, now + 1000]
    );
    db.$client.run(
      `insert into timeline_spans (source_id, first_page, start_at, end_at, facts, updated_at) values ('computer:mac-1', 1, ?, ?, '{}', ?)`,
      [now, now + 1000, now]
    );
    db.$client.run(
      `insert into button_presses (id, source_id, pressed_at, received_at) values ('bp1', 'computer:mac-1', ?, ?)`,
      [now, now]
    );
    db.$client.run(
      `insert into hey_life_wake (ask_id, source_id, wake_start) values ('ask-1', 'computer:mac-1', ?)`,
      [now]
    );
    const seqBefore =
      db.$client
        .query<{ s: number }, []>(
          "select coalesce(max(seq), 0) as s from change_log"
        )
        .get()?.s ?? 0;

    // 1. Run migrateDb (DB commits purge + creates fresh unique backupDir + pending audio manifest).
    migrateDb(db);

    const backupDirs = readdirSync(dir.path).filter(
      (f) =>
        f.startsWith("archive.before-delete-computer-calls.") &&
        !f.endsWith(".sqlite")
    );
    expect(backupDirs).toHaveLength(1);
    const backupDir = join(dir.path, backupDirs[0] ?? "");
    expect(existsSync(join(backupDir, "archive.sqlite"))).toBe(true);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      true
    );

    // 2. Verify 0 computer:* rows remain, integrity ok, and Pendant/Omi/import/people survive untouched.
    expect(
      db.$client
        .query<{ n: number }, []>(
          "select count(*) as n from sources where id like 'computer:%'"
        )
        .get()?.n
    ).toBe(0);
    expect(
      db.$client
        .query<{ n: number }, []>(
          "select count(*) as n from transcription_jobs where source_id like 'computer:%'"
        )
        .get()?.n
    ).toBe(0);
    expect(
      db.$client
        .query<{ n: number }, [string]>(
          "select count(*) as n from conversations where id = ?"
        )
        .get(compConv)?.n
    ).toBe(0);
    expect(
      db.$client
        .query<{ n: number }, []>("select count(*) as n from people")
        .get()?.n
    ).toBe(1);
    expect(
      db.$client
        .query<{ id: string }, []>("select id from voice_profiles")
        .all()
        .map((r) => r.id)
    ).toEqual(["vp2"]);
    expect(
      db.$client
        .query<{ id: string }, []>("select id from sources order by id")
        .all()
        .map((r) => r.id)
    ).toEqual(["android-omi-abc", "import:old-1", "pendant-1"]);
    expect(
      db.$client
        .query<{ integrity_check: string }, []>("pragma integrity_check")
        .get()?.integrity_check
    ).toBe("ok");

    // 3. Verify GET /changes (`feed()`) emits `removed` for conversation, chapter, job, and turn!
    const page = feed(db, seqBefore, 100);
    expect(page.removed).toContainEqual({
      kind: "conversation",
      ref: compConv,
    });
    expect(page.removed).toContainEqual({ kind: "chapter", ref: compChap });
    expect(page.removed).toContainEqual({ kind: "job", ref: compJob });
    expect(page.removed).toContainEqual({ kind: "turn", ref: `${compJob}:0` });

    // 4a. Unavailable or symlinked audio root must preserve the pending manifest so legacy non-prefix keys are not lost!
    const missingAudioRes = await removeComputerCallAudio(
      dbPath,
      join(dir.path, "missing-audio-root")
    );
    expect(missingAudioRes.removed).toBe(0);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      true
    );
    const symlinkAudioRoot = join(dir.path, "symlinked-audio-root");
    symlinkSync(audioDir, symlinkAudioRoot);
    const symlinkAudioRes = await removeComputerCallAudio(
      dbPath,
      symlinkAudioRoot
    );
    expect(symlinkAudioRes.removed).toBe(0);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      true
    );

    // 4a-ii. Simulate host startup (`voice.ts:607`/`698`) recreating an empty audio root via `mkdirSync` while the
    //        real audio directory is unavailable, AND a new unrelated Pendant pack arriving inside that recreated
    //        directory: pending manifest must STILL retain unresolved legacy `jobs/*.ogg` keys until the original
    //        audio root returns!
    const parkedAudio = join(dir.path, "audio-temporarily-unavailable");
    renameSync(audioDir, parkedAudio);
    mkdirSync(audioDir, { recursive: true });
    const emptyRecreatedRes = await removeComputerCallAudio(dbPath, audioDir);
    expect(emptyRecreatedRes.removed).toBe(0);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      true
    );
    // Even after a referenced Pendant recording / pack appears in the recreated directory, unresolved legacy keys stay queued!
    putAudio(penBlockKey, "new-pendant-in-recreated-root");
    putAudio("raw/pendant-1/new-pack.pack", "new-pack");
    const populatedRecreatedRes = await removeComputerCallAudio(
      dbPath,
      audioDir
    );
    expect(populatedRecreatedRes.removed).toBe(0);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      true
    );
    const pendingAfterRecreated = z
      .object({ keys: z.array(z.string()) })
      .parse(
        JSON.parse(
          readFileSync(
            join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING),
            "utf8"
          )
        )
      );
    expect(pendingAfterRecreated.keys).toContain(compLegacyKey);
    rmSync(audioDir, { force: true, recursive: true });
    renameSync(parkedAudio, audioDir);

    // 4b. Simulate crash after DB commit, then run removeComputerCallAudio on next start with the real audioDir.
    const audioRes = await removeComputerCallAudio(dbPath, audioDir);
    expect(audioRes.backupDir).toBe(backupDir);
    expect(audioRes.removed).toBe(5);
    expect(audioRes.preserved).toBe(4);
    expect(existsSync(join(dir.path, COMPUTER_CALL_AUDIO_PURGE_PENDING))).toBe(
      false
    );

    // Purged computer-only audio moved into backupDir/audio/* and gone from AUDIO_DIR.
    for (const k of [
      compBlockKey,
      compFragKey,
      compPageKey,
      compLegacyKey,
      compPackKey,
    ]) {
      expect(existsSync(join(audioDir, k))).toBe(false);
      expect(existsSync(join(backupDir, "audio", k))).toBe(true);
    }
    // Shared keys across ALL 4 tables AND Pendant/Omi/import files AND symlink target are preserved!
    for (const k of [
      sharedJobKey,
      sharedFragKey,
      sharedPageKey,
      sharedPackKey,
      penBlockKey,
      omiBlockKey,
      impKey,
    ]) {
      expect(existsSync(join(audioDir, k))).toBe(true);
    }
    expect(readFileSync(join(externalDir, "precious.ogg"), "utf8")).toBe(
      "do-not-delete"
    );

    // 5. Full restore proof: copying backupDir/archive.sqlite + audio back restores exact pre-migration state.
    const restoreDbPath = join(dir.path, "restored.sqlite");
    copyFileSync(join(backupDir, "archive.sqlite"), restoreDbPath);
    const restored = connect(restoreDbPath, { readonly: true });
    expect(
      restored.$client
        .query<{ n: number }, []>(
          "select count(*) as n from transcription_jobs where source_id = 'computer:mac-1'"
        )
        .get()?.n
    ).toBe(2);
    expect(readFileSync(join(backupDir, "audio", compLegacyKey), "utf8")).toBe(
      "comp-legacy"
    );
    restored.$client.close(true);

    // 6. Idempotency: re-running migrateDb + removeComputerCallAudio creates zero new backups or change_log rows.
    const seqAfter =
      db.$client
        .query<{ s: number }, []>(
          "select coalesce(max(seq), 0) as s from change_log"
        )
        .get()?.s ?? 0;
    migrateDb(db);
    const secondAudio = await removeComputerCallAudio(dbPath, audioDir);
    expect(secondAudio.removed).toBe(0);
    expect(
      db.$client
        .query<{ s: number }, []>(
          "select coalesce(max(seq), 0) as s from change_log"
        )
        .get()?.s
    ).toBe(seqAfter);
    expect(
      readdirSync(dir.path).filter(
        (f) =>
          f.startsWith("archive.before-delete-computer-calls.") &&
          !f.endsWith(".sqlite")
      )
    ).toHaveLength(1);
    db.$client.close(true);

    // 7. Checkout isolation: removeComputerCallAudio refuses paths inside APP_MACHINE_DIR from a git checkout.
    await expect(
      removeComputerCallAudio(
        join(APP_MACHINE_DIR, "voice", "archive.sqlite"),
        audioDir
      )
    ).rejects.toThrow("Life.app");
    await expect(
      removeComputerCallAudio(dbPath, join(APP_MACHINE_DIR, "voice", "audio"))
    ).rejects.toThrow("Life.app");
  });

  test("stale derived index.sqlite (old PRAGMA user_version) auto-rebuilds cleanly to MEMORY_STORE_VERSION", () => {
    using dir = testWorkspace();
    const indexPath = join(dir.path, "index.sqlite");
    const stale = new Database(indexPath);
    stale.run("create table units (id text primary key)");
    stale.run("insert into units (id) values ('stale-sentinel')");
    stale.run("pragma user_version = 1");
    stale.close();

    const { db, rebuilt } = openMemoryStore(indexPath);
    try {
      expect(rebuilt).toBe(true);
      expect(readUserVersion(db)).toBe(MEMORY_STORE_VERSION);
      expect(
        db
          .query<{ id: string }, []>(
            "select id from units where id = 'stale-sentinel'"
          )
          .get()
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  test("a helper Mac's files as v1.5 wrote them keep its pairing, its unsent captures and its synced photos", () => {
    const fixture = FrozenHelperFixture.parse(
      JSON.parse(
        readFileSync(
          join(LIFE_CODE_DIR, "fixtures/migrations/v1.5/helper.json"),
          "utf8"
        )
      )
    );
    using workspace = testWorkspace();
    const root = join(workspace.path, "satellite");
    mkdirSync(root, { recursive: true });
    const files = satellitePaths(root);
    const put = (path: string, value: unknown) =>
      writeFileSync(path, `${JSON.stringify(value)}\n`);
    put(files.config, fixture.config);
    put(files.token, fixture.token);
    put(files.pendingScreenBatch, fixture.pendingScreenBatch);
    put(files.seq, fixture.seq);
    writeFileSync(
      files.screenSpool,
      fixture.spool.map((i) => `${JSON.stringify(i)}\n`).join("")
    );
    const db = new Database(files.photoSyncDb);
    db.run(fixture.syncedPhotosSql);
    db.close();

    expect(readSatelliteConfig(root)).toMatchObject(fixture.config);
    expect(readSatelliteToken(root)).toMatchObject(fixture.token);
    expect(readScreenSpool(root)).toMatchObject(fixture.spool);
    expect(readPendingScreenBatch(root)).toMatchObject(
      fixture.pendingScreenBatch
    );
    expect(readNextScreenSeq(root)).toBe(8);
    expect(readSyncedPhotoHashes(root).get("photo-1")?.contentHash).toBe(
      "made-up-hash"
    );
  });

  test("shipped v0.14 /host-update payloads remain readable and keep the closed v0.14 phase set", () => {
    const fixture = FrozenHostUpdateFixture.parse(
      JSON.parse(readFileSync(join(FIXTURE_DIR, "host-update.json"), "utf8"))
    );
    const closed = new Set(fixture.closedPhases);
    // Current production phase enum must match the closed v0.14 set exactly (never expand phase; use optional refinement fields).
    expect<string[]>([...HOST_UPDATE_PHASES].sort()).toStrictEqual(
      [...fixture.closedPhases].sort()
    );
    // Mutation self-test: expanding the closed phase set with `"migrating"` fails immediately.
    expect([...HOST_UPDATE_PHASES, "migrating"].sort()).not.toStrictEqual(
      [...fixture.closedPhases].sort()
    );

    using dir = testWorkspace();
    const statusPath = join(dir.path, "status.json");
    const exercised = new Set<string>();
    for (const sample of fixture.statuses) {
      writeFileSync(statusPath, JSON.stringify(sample));
      const read = readHostUpdateStatus(dir.path, 1_797_948_005_000);
      expect(
        read,
        `v0.14 /host-update sample ${JSON.stringify(sample)}`
      ).toBeDefined();
      const phase = read?.status.phase ?? "";
      expect(closed.has(phase)).toBe(true);
      exercised.add(phase);
    }
    // Every closed phase must be exercised by a frozen sample.
    expect([...exercised].sort()).toStrictEqual(
      [...fixture.closedPhases].sort()
    );
  });
});

import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { SCHEMA } from "@life/server/src/agent-service-reads/agent-service-schema";
import { repoFiles } from "@life/server/src/core/git";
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
import {
  HOST_UPDATE_PHASES,
  readHostUpdateStatus,
} from "@life/server/src/host/updates/host-update-status";
import { runStartupAdmission } from "@life/server/src/host/updates/startup-admission";
import {
  MEMORY_STORE_VERSION,
  openMemoryStore,
} from "@life/server/src/memory/index/memory-store";
import { convertedFileOf } from "@life/server/src/memory/matters/convert-instructions-v2";
import { OwnerInstruction } from "@life/server/src/memory/matters/instructions";
import { SubmittedRequestEvent } from "@life/server/src/memory/owner-requests/submitted-request-events";
import { readUserVersion } from "@life/server/src/memory/store/projection";
import { ChatMarksFile } from "@life/server/src/records/chat-mark";
import { Correction } from "@life/server/src/records/correction";
import { ROWS } from "@life/server/src/test-data/stored-record-schemas";
import { voiceDbOf } from "@life/server/src/test-data/voice-store-test-db";
import { openStore } from "@life/server/src/voice-server/voice-store";
import { BLOCKS } from "@life/server/src/wire/answer-blocks";
import { z } from "zod";

import { connect, migrateDb } from "../../packages/voice-db/src";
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
      "apps/server/src/core/settings-schema.ts",
      "apps/server/src/agent-service-reads/agent-service-schema.ts",
      "apps/server/src/agent-service-reads/agent-service-shape.ts",
      "apps/server/src/agent-service/store/store-step.ts",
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
    expect(
      checkFrozenRecord(
        "v0.14:settings.json",
        Settings,
        fixture.settings.current
      )
    ).toBeUndefined();
    // The pacing numbers retired after v0.14 leave through the settings converter; everything else is as frozen.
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
      // With no other phone setting the file is a fresh install's, and one without the choice is left alone.
      writeFileSync(path, JSON.stringify({ phone: { dictation: stored } }));
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const fresh = join(dir.path, "fresh.json");
      writeSettings(fresh, {});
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
        Settings.parse({ voice: { speakers: true } })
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

      // When `listensToCalls` was the only voice key, converted output matches a fresh install byte-for-byte.
      writeFileSync(
        path,
        JSON.stringify({ voice: { listensToCalls: enabled } })
      );
      expect(migrateSettingsFile(path, dir.path).changed).toBe(true);
      const fresh = join(dir.path, "fresh.json");
      writeSettings(fresh, {});
      expect(readFileSync(path, "utf8")).toBe(readFileSync(fresh, "utf8"));
      expect(migrateSettingsFile(path, dir.path).changed).toBe(false);
    }
  );

  test("stored answers holding retired voice.listensToCalls in life:settings convert at v32 behind one copy", async () => {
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
    ]);
    // Remaining settings blocks still parse strictly under current BLOCKS.settings.body.
    const settingsPayloads = rows
      .map(([text]) =>
        typeof text === "string"
          ? /^```life:settings\n([\s\S]+)\n```$/u.exec(text)?.[1]
          : undefined
      )
      .filter((payload): payload is string => payload !== undefined);
    expect(settingsPayloads).toHaveLength(2);
    expect(
      settingsPayloads.every(
        (payload) => BLOCKS.settings.body.safeParse(JSON.parse(payload)).success
      )
    ).toBe(true);
    expect(
      readdirSync(folder).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });

  test("startup admission removes empty call-sound spool, retires unsent/unrecognized files, and never touches live APP_MACHINE_DIR from a checkout", async () => {
    // Checkout isolation guard.
    expect(isPathInAppMachineDir(join(APP_MACHINE_DIR, "call-sound"))).toBe(
      true
    );

    // 1. Metadata/partial-only spool is deleted cleanly.
    using emptyDir = testWorkspace();
    const emptySpool = join(emptyDir.path, "call-sound");
    mkdirSync(emptySpool);
    writeFileSync(
      join(emptySpool, "sent.json"),
      JSON.stringify({ next: 1, source: "computer:test" })
    );
    writeFileSync(join(emptySpool, "000000000001-1735344000000.part"), "tmp");
    await runStartupAdmission({
      dataDir: join(emptyDir.path, "data"),
      machineDir: emptyDir.path,
      stateDir: join(emptyDir.path, "state"),
    });
    expect(readdirSync(emptyDir.path).includes("call-sound")).toBe(false);

    // 2. Spool with unsent page files or unrecognized files is retired whole, preserving all contents.
    using nonEmptyDir = testWorkspace();
    const activeSpool = join(nonEmptyDir.path, "call-sound");
    mkdirSync(activeSpool);
    writeFileSync(
      join(activeSpool, "000000000001-1735344000000"),
      "opus-bytes"
    );
    writeFileSync(join(activeSpool, "keep-me.txt"), "unrecognized");
    await runStartupAdmission({
      dataDir: join(nonEmptyDir.path, "data"),
      machineDir: nonEmptyDir.path,
      stateDir: join(nonEmptyDir.path, "state"),
    });
    const entries = readdirSync(nonEmptyDir.path);
    expect(entries.includes("call-sound")).toBe(false);
    const retired = entries.filter((f) => f.startsWith("call-sound.retired-"));
    expect(retired).toHaveLength(1);
    const retiredDir = join(nonEmptyDir.path, retired[0] ?? "");
    expect(
      readFileSync(join(retiredDir, "000000000001-1735344000000"), "utf8")
    ).toBe("opus-bytes");
    expect(readFileSync(join(retiredDir, "keep-me.txt"), "utf8")).toBe(
      "unrecognized"
    );

    // 3. Unreadable spool (not a directory / read failure): logs failure, preserves path, never blocks startup.
    const logged: { data: Record<string, unknown>; kind: string }[] = [];
    const logSpy = spyOn(logModule, "log").mockImplementation((kind, data) => {
      logged.push({ data: data ?? {}, kind });
    });
    try {
      using unreadableDir = testWorkspace();
      const unreadableSpool = join(unreadableDir.path, "call-sound");
      writeFileSync(unreadableSpool, "preserved-bytes");
      await runStartupAdmission({
        dataDir: join(unreadableDir.path, "data"),
        machineDir: unreadableDir.path,
        stateDir: join(unreadableDir.path, "state"),
      });
      expect(readFileSync(unreadableSpool, "utf8")).toBe("preserved-bytes");
      expect(
        logged.some(
          (entry) =>
            entry.kind === "call-sound.spool.failed" &&
            entry.data.action === "read" &&
            entry.data.path === unreadableSpool
        )
      ).toBe(true);

      // 4. Failed retirement (parent directory read-only): logs failure, preserves unsent audio, never blocks startup.
      using lockedDir = testWorkspace();
      const lockedMachine = join(lockedDir.path, "machine");
      const lockedSpool = join(lockedMachine, "call-sound");
      mkdirSync(lockedSpool, { recursive: true });
      writeFileSync(
        join(lockedSpool, "000000000002-1735344001000"),
        "unsent-audio"
      );
      chmodSync(lockedMachine, 0o555);
      try {
        await runStartupAdmission({
          dataDir: join(lockedDir.path, "data"),
          machineDir: lockedMachine,
          stateDir: join(lockedDir.path, "state"),
        });
      } finally {
        chmodSync(lockedMachine, 0o755);
      }
      expect(
        readFileSync(join(lockedSpool, "000000000002-1735344001000"), "utf8")
      ).toBe("unsent-audio");
      expect(
        logged.some(
          (entry) =>
            entry.kind === "call-sound.spool.failed" &&
            entry.data.action === "retire" &&
            entry.data.pages === 1 &&
            entry.data.path === lockedSpool
        )
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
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

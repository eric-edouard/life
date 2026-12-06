import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "@life/server/src/core/files";
import { deletionsOf } from "@life/server/src/memory/deletions";
import { OwnerInstruction } from "@life/server/src/memory/instructions";
import { projectMatterLog } from "@life/server/src/memory/matters/matter-events";
import { readOpenMattersIndexed } from "@life/server/src/memory/matters/matter-index";
import { readMatters } from "@life/server/src/memory/matters/matter-store";
import { Matter } from "@life/server/src/records/matter-version";
import { Correction, Observation } from "@life/server/src/records/observation";
import { envOf } from "./replay";
import {
  hasPendingMatterMigration,
  MATTERS_PROMPT,
  MatterBatch,
  MatterDirectionBatch,
  migratedWhatToAskOf,
  runMatterMigrationInDir,
} from "./replay-matters-migrate";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-attn-mig-"));
  dirs.push(d);
  mkdirSync(join(d, "memory"), { recursive: true });
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

describe("attention migration", () => {
  test("migratedWhatToAskOf replaces only live non-expired non-deleted rules", () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const out = migratedWhatToAskOf(
      [
        {
          effect: "what-to-ask",
          id: "ins_111111111111",
          said: "Don't ask about routine chores",
          scope: "all",
          text: "Skip routine chores",
        },
        {
          effect: "what-to-ask",
          id: "ins_222222222222",
          said: "Expired rule",
          scope: "all",
          text: "Expired",
          until: "2026-12-01T00:00:00.000Z",
        },
        {
          effect: "what-to-ask",
          id: "ins_333333333333",
          said: "Deleted rule",
          scope: "all",
          text: "Deleted",
        },
      ],
      new Set(["ins_333333333333"]),
      now
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      effect: "suppress",
      replaces: "ins_111111111111",
      said: "Don't ask about routine chores",
      scope: "all",
      text: "Skip routine chores",
    });
  });

  test("runMatterMigrationInDir seeds open matters, skips closed, migrates what-to-ask, and is idempotent", () => {
    const dir = tempDir();
    const mem = join(dir, "memory");
    const now = new Date("2026-12-02T12:00:00.000Z");

    appendJsonl(join(mem, "matters.jsonl"), MatterBatch, [
      {
        at: "2026-12-01T08:00:00.000Z",
        madeBy: {
          engine: "openrouter",
          model: "test",
          prompt: MATTERS_PROMPT,
          run: "r1",
        },
        matters: [
          {
            areas: ["finance"],
            id: "matter_aaaaaaaaaaaa",
            name: "Open tax filing",
            projects: [],
            steps: [
              {
                day: "2026-12-01",
                quote: "Send receipts to accountant",
                ref: "obs_111111111111",
              },
            ],
          },
          {
            areas: ["finance"],
            id: "matter_bbbbbbbbbbbb",
            name: "Already closed errand",
            projects: [],
            steps: [
              {
                day: "2026-11-28",
                quote: "Pay parking ticket",
                ref: "obs_222222222222",
              },
            ],
          },
        ],
        offered: ["obs_111111111111", "obs_222222222222"],
        schemaVersion: 1,
      },
    ]);
    appendJsonl(join(mem, "matter-directions.jsonl"), MatterDirectionBatch, [
      {
        at: "2026-12-01T09:00:00.000Z",
        directions: [
          {
            goal: "Submit Q4 receipts",
            matter: "matter_aaaaaaaaaaaa",
            nextStep: { kind: "do", text: "Email receipts to accountant" },
            steps: ["obs_111111111111"],
          },
        ],
        madeBy: {
          engine: "openrouter",
          model: "test",
          prompt: "memory-matter-directions.v4",
          run: "r2",
        },
        schemaVersion: 1,
      },
    ]);
    appendJsonl(join(mem, "corrections.jsonl"), Correction, [
      {
        at: "2026-12-01T10:00:00.000Z",
        kind: "outdated",
        observations: ["obs_222222222222"],
        schemaVersion: 1,
      },
      {
        at: "2026-12-01T10:05:00.000Z",
        important: true,
        kind: "matter-important",
        matter: "matter_aaaaaaaaaaaa",
        schemaVersion: 1,
        steps: ["obs_111111111111"],
      },
    ]);
    appendJsonl(join(mem, "instructions.jsonl"), OwnerInstruction, [
      {
        at: "2026-11-25T10:00:00.000Z",
        effect: "what-to-ask",
        id: "ins_aaaaaaaaaaaa",
        said: "Stop nagging about groceries",
        schemaVersion: 1,
        scope: "all",
        text: "Do not interrupt about groceries",
      },
    ]);

    expect(hasPendingMatterMigration(dir, now)).toBe(true);
    const first = runMatterMigrationInDir(dir, now);
    expect(first).toEqual({
      instructionsMigrated: 1,
      mattersRestored: 1,
      mattersSeeded: 1,
    });
    expect(existsSync(join(mem, "matter-versions.jsonl"))).toBe(true);

    const seeded = readMatters(
      deletionsOf([]),
      undefined,
      join(mem, "matter-versions.jsonl")
    );
    expect(seeded).toHaveLength(1);
    expect(seeded[0]?.id).toBe("matter_aaaaaaaaaaaa");
    expect(seeded[0]?.goal).toBe("Submit Q4 receipts");
    expect(seeded[0]?.impact).toBe("high");
    expect(seeded[0]?.state).toBe("offered");
    expect(seeded[0]?.notifiedAt).toBe(now.toISOString());
    expect(seeded[0]?.steps.map((s) => s.ref)).toEqual(["obs_111111111111"]);

    // Second run is a complete no-op.
    expect(hasPendingMatterMigration(dir, now)).toBe(false);
    const second = runMatterMigrationInDir(dir, now);
    expect(second).toEqual({
      instructionsMigrated: 0,
      mattersRestored: 0,
      mattersSeeded: 0,
    });
  });

  test("the restore puts back the seed's dropped due days, kinds, people and a deadline still ahead, once", () => {
    const dir = tempDir();
    const mem = join(dir, "memory");
    const now = new Date("2026-12-03T12:00:00.000Z");
    const observation = (id: string, when: string): Observation => ({
      area: null,
      at: "2026-11-20T10:00:00.000Z",
      confidence: 1,
      date: "2026-11-20",
      id,
      importance: 2,
      madeBy: {
        engine: "openrouter" as const,
        model: "test",
        prompt: "memory-extract.v8",
        run: "r",
        unitHash: "h",
      },
      quote: "I'll send it",
      schemaVersion: 1,
      source: { channel: "whatsapp", ref: "m1" },
      speaker: "person:ana-test",
      subjects: [],
      text: "Promised to send the form",
      type: "promise",
      tz: "UTC",
      unit: "unit_000000000001",
      validFrom: null,
      validTo: null,
      when,
    });
    mkdirSync(join(mem, "observations"));
    appendJsonl(join(mem, "observations", "2026-11.jsonl"), Observation, [
      observation("obs_111111111111", "2026-12-20"),
      observation("obs_222222222222", "2026-11-25"),
    ]);
    const seeded = {
      areas: [],
      at: "2026-12-02T12:00:00.000Z",
      deadline: null,
      delivery: "offer" as const,
      evidence: "strong" as const,
      feedback: null,
      goal: "Send the form",
      id: "matter_cccccccccccc",
      impact: "medium" as const,
      materialChange: "none" as const,
      matterKey: "migrated:matter_cccccccccccc",
      nextLook: null,
      notifiedAt: "2026-12-02T12:00:00.000Z",
      notifiedDeadline: null,
      notifiedVersions: null,
      people: [],
      policyHash: "0000000000000000",
      projects: [],
      rev: 1,
      schemaVersion: 1 as const,
      snoozedUntil: null,
      sources: [
        { at: "2026-11-20T00:00:00.000Z", sourceRef: "obs_111111111111" },
      ],
      state: "offered" as const,
      steps: [
        { kind: "to_do" as const, ref: "obs_111111111111" },
        { kind: "to_do" as const, ref: "obs_222222222222" },
      ],
      title: "Send the form",
      unknowns: [],
    };
    const file = join(mem, "matter-versions.jsonl");
    appendJsonl(file, Matter, [seeded]);

    expect(hasPendingMatterMigration(dir, now)).toBe(true);
    expect(runMatterMigrationInDir(dir, now).mattersRestored).toBe(1);
    const [restored] = readMatters(deletionsOf([]), undefined, file);
    expect(restored?.rev).toBe(2);
    expect(restored?.people).toEqual(["person:ana-test"]);
    expect(restored?.steps).toEqual([
      { due: "2026-12-20", kind: "promise", ref: "obs_111111111111" },
      { due: "2026-11-25", kind: "promise", ref: "obs_222222222222" },
    ]);
    // The passed day stays on its step; the deadline is the one still ahead, checked a day before.
    expect(restored?.deadline).toBe("2026-12-20T12:00:00.000Z");
    expect(restored?.nextLook).toBe("2026-12-19T12:00:00.000Z");
    expect(hasPendingMatterMigration(dir, now)).toBe(false);
  });
});

test("replay-upgrade-writes-matter-log", async () => {
  const dir = tempDir();
  const env = envOf(dir);
  const memory = join(env.LIFE_OWNER_DATA_DIR, "memory");
  mkdirSync(memory, { recursive: true });
  const at = "2026-12-01T12:00:00.000Z";
  writeFileSync(env.LIFE_REPLAY_CLOCK, at);
  const source = { at, sourceRef: "msg:whatsapp|form" };
  const open = Matter.parse({
    areas: [],
    at,
    delivery: "offer",
    evidence: "strong",
    goal: "File the form",
    id: "matter_aaaaaaaaaaaa",
    impact: "medium",
    matterKey: "file-form",
    nextStep: { kind: "do", text: "Send the form" },
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    sources: [source],
    state: "open",
    steps: [{ kind: "promise", ref: "obs_111111111111" }],
    title: "Form",
  });
  const closed = Matter.parse({
    ...open,
    closedAt: at,
    closedBy: "life",
    closingRefs: ["msg:whatsapp|receipt"],
    id: "matter_bbbbbbbbbbbb",
    matterKey: "sent-form",
    sources: [source, { at, sourceRef: "msg:whatsapp|receipt" }],
    state: "done",
    steps: [],
  });
  appendJsonl(join(memory, "matter-versions.jsonl"), Matter, [open, closed]);
  const upgrade = () =>
    Bun.$`bun scripts/replay-upgrade.ts`
      .env({
        ...process.env,
        ...env,
        NODE_ENV: "development",
      })
      .quiet();
  await upgrade();
  const log = join(memory, "matter-log.jsonl");
  const index = join(dir, "matter-index.json");
  const d = deletionsOf([]);
  expect(
    projectMatterLog(d, undefined, log).matters.map((m) => [
      m.id,
      m.lifecycle,
      m.matterKey,
    ])
  ).toEqual([
    [open.id, "open", open.matterKey],
    [closed.id, "closed", closed.matterKey],
  ]);
  expect(readOpenMattersIndexed(d, log, index).map((m) => m.id)).toEqual([
    open.id,
  ]);
  expect(existsSync(index)).toBe(true);
  const before = readFileSync(log);
  await upgrade();
  expect(readFileSync(log)).toEqual(before);
});

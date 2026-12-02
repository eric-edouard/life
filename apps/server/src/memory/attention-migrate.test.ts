import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../core/files";
import { MatterBatch, MatterDirectionBatch } from "../records/matter";
import { Correction } from "../records/observation";
import {
  hasPendingAttentionMigration,
  migratedWhatToAskOf,
  runAttentionMigrationInDir,
} from "./attention-migrate";
import { readAttentionMatters } from "./attention-store";
import { deletionsOf } from "./deletions";
import { OwnerInstruction } from "./instructions";
import { MATTERS_PROMPT } from "./matters";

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

  test("runAttentionMigrationInDir seeds open matters, skips closed, migrates what-to-ask, and is idempotent", () => {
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

    expect(hasPendingAttentionMigration(dir, now)).toBe(true);
    const first = runAttentionMigrationInDir(dir, now);
    expect(first).toEqual({ instructionsMigrated: 1, mattersSeeded: 1 });
    expect(existsSync(join(mem, "attention-matters.jsonl"))).toBe(true);

    const seeded = readAttentionMatters(
      deletionsOf([]),
      undefined,
      join(mem, "attention-matters.jsonl")
    );
    expect(seeded).toHaveLength(1);
    expect(seeded[0]?.id).toBe("matter_aaaaaaaaaaaa");
    expect(seeded[0]?.goal).toBe("Submit Q4 receipts");
    expect(seeded[0]?.impact).toBe("high");
    expect(seeded[0]?.state).toBe("offered");
    expect(seeded[0]?.notifiedAt).toBe(now.toISOString());
    expect(seeded[0]?.steps.map((s) => s.ref)).toEqual(["obs_111111111111"]);

    // Second run is a complete no-op.
    expect(hasPendingAttentionMigration(dir, now)).toBe(false);
    const second = runAttentionMigrationInDir(dir, now);
    expect(second).toEqual({ instructionsMigrated: 0, mattersSeeded: 0 });
  });
});

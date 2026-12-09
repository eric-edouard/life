import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MatterUpsert } from "../../records/matter-version";
import { seedMatters } from "../../test-data/test-matters";
import { deletionsOf, NO_DELETIONS } from "../deletions";
import { CORRECTIONS, MATTER_LOG, recordCorrection } from "../memory-files";
import { appendMatterEvent } from "./matter-events";
import { readMatterNow } from "./matter-folds";
import { applyUpsert } from "./matter-state";
import { readMattersNow } from "./matter-store";
import { laterMatterOf, laterUntilOf } from "./matters";

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-folds-"));
  dirs.push(dir);
  return join(dir, "matter-log.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

// A matter merged into another (`merged_into`): what was keyed to its id holds on the matter it went into.

const POLICY = "abcdef0123456789";
const FOLD_AT = "2026-12-04T09:00:00.000Z";

/** A made-up open matter: one source, one step, its own person. */
const matterOf = (
  n: number,
  extra: Partial<typeof MatterUpsert._input> = {}
) => {
  const r = applyUpsert(
    undefined,
    MatterUpsert.parse({
      evidence: "strong",
      goal: `Service ${n} is paid`,
      impact: n === 2 ? "high" : "low",
      matterKey: `service-${n}`,
      people: [`person:p${n}`],
      sources: [{ at: `2026-12-0${n}T08:00:00Z`, sourceRef: `msg:mail|m${n}` }],
      steps: [{ kind: "to_do", ref: `obs_00000000000${n}` }],
      title: `Pay service ${n}`,
      ...extra,
    }),
    { at: `2026-12-0${n}T09:00:00Z`, policyHash: POLICY }
  );
  if (!r.ok) {
    throw new Error("expected a matter");
  }
  return r.matter;
};

const deleted = (refs: string[]) =>
  deletionsOf([
    {
      at: "2026-12-05T00:00:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "remove",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

/** Three matters, the second merged into the first, in the log at `file`. */
function folded(file: string) {
  const [a, b, c] = [matterOf(1), matterOf(2), matterOf(3)];
  seedMatters([a, b, c], file);
  appendMatterEvent(
    {
      at: FOLD_AT,
      by: "code",
      into: a.id,
      kind: "merged_into",
      matterId: b.id,
    },
    { file }
  );
  return { a, b, c };
}

test("a merged matter reads as gone, and its id as the matter it went into", () => {
  const file = tempFile();
  const { a, b, c } = folded(file);
  const live = readMattersNow(NO_DELETIONS, undefined, file);
  expect(live.map((m) => m.id)).toEqual([a.id, c.id]);
  expect(readMatterNow(NO_DELETIONS, file)(b.id)).toBe(a.id);
  expect(readMatterNow(NO_DELETIONS, file)(c.id)).toBe(c.id);
});

test("deleting the survivor hides what went into it", () => {
  const file = tempFile();
  const { a, b } = folded(file);
  const gone = readMattersNow(deleted([a.id]), undefined, file);
  expect(gone.some((m) => m.id === a.id || m.id === b.id)).toBe(false);
});

test("his Later on a matter merged since holds on the matter it went into, even read before the merge in one process", async () => {
  try {
    const [a, b] = [matterOf(1), matterOf(2)];
    await recordCorrection({
      kind: "deferred",
      ref: `move:${b.id}/obs_000000000002`,
      until: "2099-01-01T00:00:00.000Z",
    });
    expect(laterUntilOf(`move:${b.id}/obs_000000000002`)).toBeDefined();
    folded(MATTER_LOG);
    expect(laterUntilOf(`move:${a.id}/obs_000000000002`)).toBeDefined();
  } finally {
    rmSync(CORRECTIONS, { force: true });
    rmSync(MATTER_LOG, { force: true });
  }
});

test("his Later on a new matter check, from before its line named a matter, holds the matter it was folded into", () => {
  const foldedInto = new Map([["matter_aaaaaaaaaaaa", "matter_bbbbbbbbbbbb"]]);
  const matterNow = <T extends string | undefined>(id: T) =>
    (foldedInto.get(id ?? "") ?? id) as T;
  expect(laterMatterOf("matter_aaaaaaaaaaaa", matterNow)).toBe(
    "matter_bbbbbbbbbbbb"
  );
  expect(laterMatterOf("matter_cccccccccccc", matterNow)).toBe(
    "matter_cccccccccccc"
  );
});

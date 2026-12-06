import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AttentionMatter, AttentionUpsert } from "../records/attention";
import { applyUpsert } from "./attention-state";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import { deletionsOf, NO_DELETIONS } from "./deletions";
import { readMatterNow } from "./matter-folds";
import { laterUntilOf } from "./matters";
import {
  ATTENTION_MATTERS,
  CORRECTIONS,
  recordCorrection,
} from "./memory-files";

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-folds-"));
  dirs.push(dir);
  return join(dir, "attention-matters.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

// Matters folded by the retired group by ending (deleted 6 Dec 2026) stay stored: their reading is tested here.

const POLICY = "abcdef0123456789";
const FOLD_AT = "2026-12-04T09:00:00.000Z";

/** A made-up open matter: one source, one step, its own person. */
const matterOf = (
  n: number,
  extra: Partial<typeof AttentionUpsert._input> = {}
) => {
  const r = applyUpsert(
    undefined,
    AttentionUpsert.parse({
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

/** A fold as stored: the survivor's next version holding the other's step, source and person; the other `foldedInto` it. */
const foldRevs = (
  a: AttentionMatter,
  b: AttentionMatter
): AttentionMatter[] => [
  {
    ...a,
    at: FOLD_AT,
    people: [...a.people, ...b.people],
    rev: a.rev + 1,
    sources: [...a.sources, ...b.sources],
    steps: [...a.steps, ...b.steps],
    title: "Fix the card",
  },
  { ...b, at: FOLD_AT, foldedInto: a.id, rev: b.rev + 1 },
];

/** Three matters, the first two folded into the oldest, in `file`. */
function folded(file: string) {
  const [a, b, c] = [matterOf(1), matterOf(2), matterOf(3)];
  for (const m of [a, b, c, ...foldRevs(a, b)]) {
    appendAttentionMatter(m, file);
  }
  return { a, b, c };
}

test("a stored fold reads as the oldest id with every step; the other reads as gone", () => {
  const file = tempFile();
  const { a, b, c } = folded(file);
  const live = readAttentionMatters(NO_DELETIONS, undefined, file);
  expect(live.map((m) => m.id)).toEqual([a.id, c.id]);
  const survivor = live[0] as AttentionMatter;
  expect(survivor.title).toBe("Fix the card");
  expect(survivor.steps.map((s) => s.ref)).toEqual([
    "obs_000000000001",
    "obs_000000000002",
  ]);
  expect(readMatterNow(NO_DELETIONS, file)(b.id)).toBe(a.id);
  expect(readMatterNow(NO_DELETIONS, file)(c.id)).toBe(c.id);
});

test("a deletion taking the survivor back before its fold brings the folded matter back as it was", () => {
  const file = tempFile();
  const { a, b, c } = folded(file);
  // The folded version cites m2: deleting it takes the survivor back to its first version; b's own versions cite m2
  // too, so it stays hidden, never resurrected around the deletion.
  const live = readAttentionMatters(deleted(["msg:mail|m2"]), undefined, file);
  expect(live.map((m) => [m.id, m.rev])).toEqual([
    [a.id, 1],
    [c.id, 1],
  ]);
  // A deletion of the survivor's step alone (b's versions do not cite it): b reads again as it was.
  const back = readAttentionMatters(
    deleted(["obs_000000000001"]),
    undefined,
    file
  );
  expect(back.map((m) => [m.id, m.rev])).toEqual([
    [b.id, 1],
    [c.id, 1],
  ]);
  // What is keyed to b (a card, a Later) holds on b again, as the read does.
  const d = deleted(["obs_000000000001"]);
  expect(readMatterNow(d, file)(b.id)).toBe(b.id);
});

test("deleting the survivor hides what it absorbed", () => {
  const file = tempFile();
  const { a, b } = folded(file);
  const gone = readAttentionMatters(deleted([a.id]), undefined, file);
  expect(gone.some((m) => m.id === a.id || m.id === b.id)).toBe(false);
});

test("the absorbed matter's own later version brings it back", () => {
  const file = tempFile();
  const { b } = folded(file);
  appendAttentionMatter(
    { ...b, at: "2026-12-06T00:00:00.000Z", rev: b.rev + 2 },
    file
  );
  expect(
    readAttentionMatters(NO_DELETIONS, undefined, file).some(
      (m) => m.id === b.id
    )
  ).toBe(true);
  expect(readMatterNow(NO_DELETIONS, file)(b.id)).toBe(b.id);
});

test("his Later on a matter folded since holds on the matter it went into, even read before the fold in one process", async () => {
  try {
    const [a, b] = [matterOf(1), matterOf(2)];
    await recordCorrection({
      kind: "deferred",
      ref: `move:${b.id}/obs_000000000002`,
      until: "2099-01-01T00:00:00.000Z",
    });
    expect(laterUntilOf(`move:${b.id}/obs_000000000002`)).toBeDefined();
    for (const m of [a, b, ...foldRevs(a, b)]) {
      appendAttentionMatter(m, ATTENTION_MATTERS);
    }
    expect(laterUntilOf(`move:${a.id}/obs_000000000001`)).toBeDefined();
  } finally {
    rmSync(CORRECTIONS, { force: true });
    rmSync(ATTENTION_MATTERS, { force: true });
  }
});

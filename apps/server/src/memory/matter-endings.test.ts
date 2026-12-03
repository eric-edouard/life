import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AttentionMatter, AttentionUpsert } from "../records/attention";
import { applyUpsert } from "./attention-state";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import { deletionsOf, NO_DELETIONS } from "./deletions";
import { foldOf, oneCallOf } from "./matter-endings";
import { readMatterNow } from "./matter-folds";
import { laterUntilOf } from "./matters";
import {
  ATTENTION_MATTERS,
  CORRECTIONS,
  recordCorrection,
} from "./memory-files";

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-endings-"));
  dirs.push(dir);
  return join(dir, "attention-matters.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const POLICY = "abcdef0123456789";
const MADE_BY = {
  engine: "claude" as const,
  model: "m",
  prompt: "p",
  run: "r",
};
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

/** Three matters, the first two folded into the oldest, in `file`. */
function folded(file: string) {
  const [a, b, c] = [matterOf(1), matterOf(2), matterOf(3)];
  for (const m of [a, b, c]) {
    appendAttentionMatter(m, file);
  }
  const revs = foldOf(
    {
      goal: "The card works again",
      matters: [a.id, b.id],
      title: "Fix the card",
    },
    [a, b, c],
    FOLD_AT,
    MADE_BY,
    () => "0123456789abcdef"
  );
  for (const r of revs) {
    appendAttentionMatter(r, file);
  }
  return { a, b, c, revs };
}

test("a fold keeps the oldest id and every step, source and person; the other reads as gone", () => {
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
  expect(survivor.sources).toHaveLength(2);
  expect(survivor.people).toEqual(["person:p1", "person:p2"]);
  expect(survivor.impact).toBe("high");
  expect(survivor.policyHash).toBe("0123456789abcdef");
  expect(readMatterNow(NO_DELETIONS, file)(b.id)).toBe(a.id);
  expect(readMatterNow(NO_DELETIONS, file)(c.id)).toBe(c.id);
});

test("a fold of a matter no longer open, or of one matter, writes nothing", () => {
  const [a, b] = [matterOf(1), { ...matterOf(2), state: "done" as const }];
  const group = { goal: "g", matters: [a.id, b.id], title: "t" };
  expect(foldOf(group, [a, b], FOLD_AT, MADE_BY, () => POLICY)).toEqual([]);
  expect(
    foldOf(
      { ...group, matters: [a.id, "matter_000000000000"] },
      [a],
      FOLD_AT,
      MADE_BY,
      () => POLICY
    )
  ).toEqual([]);
});

test("a deletion taking the survivor back before its fold brings the folded matter back as it was", () => {
  const file = tempFile();
  const { a, b, c } = folded(file);
  // The folded revision cites m2: deleting it takes the survivor back to its first revision; b's own revisions cite m2
  // too, so it stays hidden, never resurrected around the deletion.
  const live = readAttentionMatters(deleted(["msg:mail|m2"]), undefined, file);
  expect(live.map((m) => [m.id, m.rev])).toEqual([
    [a.id, 1],
    [c.id, 1],
  ]);
  // A deletion of the survivor's step alone (b's revisions do not cite it): b reads again as it was.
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

test("the absorbed matter's own later revision brings it back", () => {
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

// Regression (the legacy matters step, 19 Nov handover "Seen, not fixed"): a size cap opened new matters for one ending.
test("no size cap splits one ending: a long store goes in one call, a long matter folds whole", () => {
  const many = Array.from({ length: 60 }, (_, i) => {
    const n = (i % 9) + 1;
    return matterOf(n, {
      sources: [
        {
          at: `2026-12-0${n}T08:00:00Z`,
          quote: "The renewal failed again, the card was declined.",
          sourceRef: `msg:mail|m${n}`,
        },
      ],
    });
  });
  const full = JSON.stringify(oneCallOf(many, 1e9)).length;
  expect(oneCallOf(many, full - 1)).toHaveLength(60);
  expect(() => oneCallOf(many, 10)).toThrow();
  const steps = Array.from({ length: 45 }, (_, i) => ({
    kind: "to_do" as const,
    ref: `obs_9${String(i).padStart(11, "0")}`,
  }));
  const areas = ["home", "money", "work", "health", "travel"];
  const [a, b] = [matterOf(1, { areas, steps }), matterOf(2, { areas })];
  const [survivor, absorbed] = foldOf(
    { goal: "g", matters: [a.id, b.id], title: "t" },
    [a, b],
    FOLD_AT,
    MADE_BY,
    () => POLICY
  );
  expect(survivor?.steps).toHaveLength(46);
  expect(survivor?.areas).toEqual(areas);
  expect(absorbed?.foldedInto).toBe(a.id);
});

// Regression (same handover): a step brought its unit's whole episode, so one matter collected unrelated ones.
test("a step joins a matter only on its own ending, never because it shares a source with one", () => {
  const file = tempFile();
  const shared = { at: "2026-12-01T08:00:00Z", sourceRef: "msg:mail|m1" };
  const a = matterOf(1);
  const b = matterOf(2);
  const rider = matterOf(3, { sources: [shared] });
  for (const m of [a, b, rider]) {
    appendAttentionMatter(m, file);
  }
  for (const r of foldOf(
    { goal: "g", matters: [a.id, b.id], title: "t" },
    [a, b, rider],
    FOLD_AT,
    MADE_BY,
    () => POLICY
  )) {
    appendAttentionMatter(r, file);
  }
  const live = readAttentionMatters(NO_DELETIONS, undefined, file);
  expect(live.find((m) => m.id === a.id)?.steps.map((s) => s.ref)).toEqual([
    "obs_000000000001",
    "obs_000000000002",
  ]);
  expect(live.find((m) => m.id === rider.id)?.steps).toEqual(rider.steps);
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
    for (const m of [
      a,
      b,
      ...foldOf(
        { goal: "g", matters: [a.id, b.id], title: "t" },
        [a, b],
        FOLD_AT,
        MADE_BY,
        () => POLICY
      ),
    ]) {
      appendAttentionMatter(m, ATTENTION_MATTERS);
    }
    expect(laterUntilOf(`move:${a.id}/obs_000000000001`)).toBeDefined();
  } finally {
    rmSync(CORRECTIONS, { force: true });
    rmSync(ATTENTION_MATTERS, { force: true });
  }
});

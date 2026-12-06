import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttentionUpsert } from "../records/attention";
import type { Correction } from "../records/observation";
import { applyUpsert } from "./attention-state";
import {
  appendAttentionMatter,
  attentionShownLayers,
  keptMatterVersionsOf,
  readAttentionMatters,
} from "./attention-store";
import { copyMatchOf } from "./delete-from-memory";
import { deletionsOf, NO_DELETIONS, refKeyOf } from "./deletions";

// A deleted source drops only its own step and evidence (owner's ruling, prompts audit): the matter reads on without
// them, unless its own words hold the deleted words; deletions before this rule keep hiding what they reached.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const AT = "2026-12-01T10:00:00Z";
const KEPT = "msg:gmail|m-quote";
const GONE = "msg:whatsapp|w-plan";
const GONE_STEP = "obs_0000000000b2";

/** One matter on two messages, a step on each, in a file of its own. */
function storedMatter(title: string) {
  const dir = mkdtempSync(join(tmpdir(), "life-attention-deletion-"));
  dirs.push(dir);
  const file = join(dir, "attention-matters.jsonl");
  const made = applyUpsert(
    undefined,
    AttentionUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Get the roof fixed before the rains",
      impact: "high",
      matterKey: "roof-repair",
      people: ["person:p-roofer"],
      primary: KEPT,
      sources: [
        { at: AT, quote: "Quote attached: roof repair", sourceRef: KEPT },
        { at: AT, quote: "we could start on Monday", sourceRef: GONE },
      ],
      steps: [
        { kind: "to_do", ref: "obs_0000000000b1" },
        { kind: "to_do", ref: GONE_STEP },
      ],
      title,
    }),
    { at: AT, policyHash: "abcdef0123456789" }
  );
  if (!made.ok) {
    throw new Error("expected a matter");
  }
  appendAttentionMatter(made.matter, file);
  return { file, matter: made.matter };
}

/** The deletion line of `GONE` and its fact, as the door writes it: the versions it keeps decided on `words`. */
function deletionOf(file: string, words: string[], decided: boolean) {
  const gone = new Set([GONE, GONE_STEP].map(refKeyOf));
  const isReached = (ref: string) => gone.has(refKeyOf(ref));
  const reached = attentionShownLayers(file)
    .filter((l) => l.units.some(isReached))
    .map((l) => l.id);
  const kept = decided
    ? keptMatterVersionsOf(
        reached,
        copyMatchOf(words, []),
        isReached,
        NO_DELETIONS,
        file
      )
    : [];
  const keptKeys = new Set(kept.map((k) => k.key));
  const line: Correction = {
    at: "2026-12-02T09:00:00Z",
    cuts: [],
    ...(kept.length > 0 && { keptMatterVersions: kept }),
    kind: "deleted",
    oldHashes: [],
    refs: [GONE, GONE_STEP],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: reached.filter((k) => !keptKeys.has(k)),
    withSources: false,
  };
  return deletionsOf([line]);
}

test("case deleted-source-drops-own-step: a matter reads on without the deleted source and its step", () => {
  const { file, matter } = storedMatter("Fix the roof");
  const d = deletionOf(file, ["we could start on Monday"], true);
  const [read] = readAttentionMatters(d, undefined, file);
  expect(read?.id).toBe(matter.id);
  expect(read?.title).toBe("Fix the roof");
  expect(read?.sources.map((s) => s.sourceRef)).toEqual([KEPT]);
  expect(read?.steps.map((s) => s.ref)).toEqual(["obs_0000000000b1"]);
  expect(read?.primarySource).toBe(KEPT);
});

test("case old-deletion-stays-hidden: a deletion before the rule (no kept versions) hides the matter whole", () => {
  const { file } = storedMatter("Fix the roof");
  expect(
    readAttentionMatters(
      deletionOf(file, ["we could start on Monday"], false),
      undefined,
      file
    )
  ).toEqual([]);
});

test("case title-holds-deleted-words-hidden: a matter whose own words hold the deleted words stays hidden whole", () => {
  const { file } = storedMatter("Start the roof on Monday");
  const d = deletionOf(file, ["the roof on Monday"], true);
  expect(readAttentionMatters(d, undefined, file)).toEqual([]);
});

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttentionUpsert } from "../records/attention";
import { applyUpsert } from "./attention-state";
import {
  appendAttentionMatter,
  attentionDeletionLayers,
  endAttentionSteps,
  readAttentionMatters,
  reopenAttentionMatter,
} from "./attention-store";
import { cutOf, deletionsOf, NO_DELETIONS } from "./deletions";
import { attentionPolicyHash } from "./instructions";

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-attention-store-"));
  dirs.push(dir);
  return join(dir, "attention-matters.jsonl");
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const POLICY = "abcdef0123456789";

test("appendAttentionMatter + readAttentionMatters projects latest unaffected revision and hides deleted/cut sources", () => {
  const file = tempFile();
  const rev1Res = applyUpsert(
    undefined,
    AttentionUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Send signed contract to Person One",
      impact: "high",
      matterKey: "p-one-contract",
      people: ["person:inf_111"],
      sources: [
        {
          at: "2026-12-01T08:00:00Z",
          channel: "whatsapp",
          quote: "Please send the signed contract",
          sourceRef: "msg:whatsapp|w1",
        },
      ],
      steps: [{ kind: "promise", ref: "obs_000000000010" }],
      title: "Signed contract for Person One",
    }),
    { at: "2026-12-01T09:00:00Z", policyHash: POLICY }
  );
  if (!rev1Res.ok) {
    throw new Error("expected rev1");
  }
  const rev1 = rev1Res.matter;
  appendAttentionMatter(rev1, file);

  const rev2Res = applyUpsert(
    rev1,
    AttentionUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Send signed contract with private salary addendum",
      impact: "high",
      matterKey: "p-one-contract",
      people: ["person:inf_111"],
      sources: [
        ...rev1.sources,
        {
          at: "2026-12-01T10:00:00Z",
          channel: "voice",
          quote: "private salary addendum",
          sourceRef: "job1:4@2026-12-01T10:00:00Z",
        },
      ],
      steps: [{ kind: "promise", ref: "obs_000000000010" }],
      title: "Signed contract + salary addendum",
    }),
    { at: "2026-12-01T10:30:00Z", policyHash: POLICY }
  );
  if (!rev2Res.ok) {
    throw new Error("expected rev2");
  }
  const rev2 = rev2Res.matter;
  appendAttentionMatter(rev2, file);

  // Without deletions: rev2 is live, and refOf dynamically folds person:inf_111.
  const live = readAttentionMatters(
    NO_DELETIONS,
    (r) => (r === "person:inf_111" ? "person:p-one" : r),
    file
  );
  expect(live).toHaveLength(1);
  expect(live[0]?.rev).toBe(2);
  expect(live[0]?.people).toEqual(["person:p-one"]);

  // Cutting words inside the voice turn cited by rev2 hides rev2 and falls back to unaffected rev1.
  const voiceCut = deletionsOf([
    {
      at: "2026-12-01T11:00:00Z",
      cuts: [
        cutOf(
          "job1:4@2026-12-01T10:00:00Z",
          "private salary addendum",
          0,
          "private salary".length
        ),
      ],
      kind: "deleted",
      oldHashes: [],
      refs: [],
      said: "remove that",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const afterCut = readAttentionMatters(voiceCut, undefined, file);
  expect(afterCut).toHaveLength(1);
  expect(afterCut[0]?.rev).toBe(1);
  expect(afterCut[0]?.title).toBe("Signed contract for Person One");

  // Deleting the message cited by rev1 too hides the matter whole.
  const bothGone = deletionsOf([
    {
      at: "2026-12-01T11:05:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|w1", "job1:4@2026-12-01T10:00:00Z"],
      said: "remove both",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(readAttentionMatters(bothGone, undefined, file)).toEqual([]);

  // Deleting the matter id itself hides every revision.
  const matterGone = deletionsOf([
    {
      at: "2026-12-01T11:10:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [rev1.id],
      said: "delete matter",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(readAttentionMatters(matterGone, undefined, file)).toEqual([]);

  // Deletion layers include both step refs and source refs for planDeletion cascade.
  const layers = attentionDeletionLayers(NO_DELETIONS, file);
  expect(layers).toEqual([
    {
      id: rev1.id,
      steps: [
        "obs_000000000010",
        "msg:whatsapp|w1",
        "job1:4@2026-12-01T10:00:00Z",
        "job1:4",
      ],
    },
  ]);
});

test("attentionPolicyHash is scoped per subject so unrelated rules do not invalidate other matters", () => {
  const rules = [
    {
      effect: "suppress" as const,
      id: "ins_000000000001",
      scope: "all",
      text: "Skip solo coding tasks",
    },
    {
      effect: "catch" as const,
      id: "ins_000000000002",
      scope: "person:p-one",
      text: "Always catch messages from Person One",
    },
  ];
  const one1 = attentionPolicyHash({ people: ["person:p-one"] }, rules);
  const two1 = attentionPolicyHash({ people: ["person:p-two"] }, rules);
  expect(one1).not.toBe(two1);

  // Adding a rule scoped to person:p-one changes their hash but leaves person:p-two untouched.
  const withMoreOne = [
    ...rules,
    {
      effect: "suppress" as const,
      id: "ins_000000000003",
      scope: "person:p-one",
      text: "Ignore forwarded newsletters from Person One",
    },
  ];
  expect(
    attentionPolicyHash({ people: ["person:p-one"] }, withMoreOne)
  ).not.toBe(one1);
  expect(attentionPolicyHash({ people: ["person:p-two"] }, withMoreOne)).toBe(
    two1
  );
});

test("endAttentionSteps closes only named steps on multi-step matters and reopenAttentionMatter rejects all closingRefs", () => {
  const file = tempFile();
  const baseUpsert = AttentionUpsert.parse({
    delivery: "offer",
    evidence: "strong",
    goal: "Complete two steps",
    impact: "medium",
    matterKey: "multi-step-test",
    sources: [
      {
        at: "2026-12-01T08:00:00.000Z",
        channel: "whatsapp",
        quote: "Do both tasks",
        sourceRef: "msg:whatsapp|w1",
      },
    ],
    steps: [
      { kind: "to_do", ref: "msg:whatsapp|w1" },
      { kind: "to_do", ref: "msg:whatsapp|w2" },
    ],
    title: "Two tasks",
  });
  const created = applyUpsert(undefined, baseUpsert, {
    at: "2026-12-01T08:00:00.000Z",
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected upsert ok");
  }
  const multi = created.matter;
  appendAttentionMatter(multi, file);

  const partial = endAttentionSteps(multi.id, ["msg:whatsapp|w1"], false, {
    file,
    now: new Date("2026-12-02T10:00:00.000Z"),
  });
  expect(partial?.state).toBe("open");
  expect(partial?.steps.find((s) => s.ref === "msg:whatsapp|w1")?.ending).toBe(
    "done"
  );
  expect(
    partial?.steps.find((s) => s.ref === "msg:whatsapp|w2")?.ending
  ).toBeUndefined();

  const full = endAttentionSteps(multi.id, ["msg:whatsapp|w2"], false, {
    file,
    now: new Date("2026-12-02T10:05:00.000Z"),
  });
  expect(full?.state).toBe("done");

  const prob = {
    ...multi,
    closedAt: "2026-12-02T11:00:00.000Z",
    closingRefs: ["msg:whatsapp|c1", "msg:whatsapp|c2"],
    id: "matter_444444444444",
    state: "probably_done" as const,
  };
  appendAttentionMatter(prob, file);
  const reopened = reopenAttentionMatter(prob.id, {
    file,
    now: new Date("2026-12-02T11:10:00.000Z"),
  });
  expect(reopened?.state).toBe("open");
  expect(reopened?.rejectedClosures).toEqual([
    "msg:whatsapp|c1",
    "msg:whatsapp|c2",
  ]);
});

import { expect, test } from "bun:test";
import { AttentionUpsert } from "../records/attention";
import {
  AttentionEvalFixture,
  diffShadowMatters,
  runAttentionFixture,
  scoreAttentionRun,
  summarizeAttentionPopulation,
} from "./attention-eval";
import { applyUpsert } from "./attention-state";

const NOW = "2026-12-02T10:00:00Z";
const POLICY = "0123456789abcdef";

const makeInitialMatter = (key: string, sourceRef: string) => {
  const res = applyUpsert(
    undefined,
    AttentionUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: `Handle ${key}`,
      impact: "high",
      matterKey: key,
      people: ["person:p-one"],
      sources: [
        {
          at: "2026-12-01T09:00:00Z",
          channel: "gmail",
          quote: "Please pay invoice 42.",
          sourceRef,
        },
      ],
      title: `Matter ${key}`,
    }),
    { at: "2026-12-01T10:00:00Z", policyHash: POLICY }
  );
  if (!res.ok) {
    throw new Error(res.reason);
  }
  return res.matter;
};

test("runAttentionFixture scores recall, precision, closureRecall, and zero falseCloses/unnecessaryAsks on a clean multi-channel run", async () => {
  const existing = makeInitialMatter("elec-invoice", "msg:gmail|inv-42");
  const fixture = AttentionEvalFixture.parse({
    arm: "engine",
    batches: [
      [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "voice",
          people: ["person:p-two"],
          sourceRef: "job_9:12@2026-12-02T09:00:00Z",
          text: "I will send Person Two the signed lease tonight.",
        },
        {
          at: "2026-12-02T09:05:00Z",
          channel: "whatsapp",
          people: ["person:p-one"],
          sourceRef: "msg:whatsapp|chatter-1",
          text: "Haha nice weather today!",
        },
      ],
    ],
    cohort: 1,
    expectedClosures: [{ clearProof: true, matterId: existing.id }],
    expectedMatters: [
      {
        critical: true,
        id: "exp-lease",
        matterKey: "send-signed-lease",
        shouldOffer: true,
        sourceRefs: ["job_9:12@2026-12-02T09:00:00Z"],
      },
    ],
    forbiddenSourceRefs: ["msg:whatsapp|chatter-1"],
    id: "heavy-day-1",
    initialMatters: [existing],
    name: "Heavy multi-channel day with voice promise and payment closure",
    now: NOW,
    readers: {
      appointments: [],
      payments: [
        {
          amount: 120,
          at: "2026-12-02T08:30:00Z",
          id: "pay_elec_42",
          merchant: "Electric Co",
          note: "Invoice 42",
        },
      ],
      search: {},
      units: {},
    },
  });

  const { metrics } = await runAttentionFixture(fixture, {
    filterAsk: () => Promise.resolve({ review: true }),
    observerAsk: (_payload, round) => {
      if (round === 1) {
        return Promise.resolve({
          need: [{ kind: "payments", query: "Electric" }],
        });
      }
      return Promise.resolve({
        resolves: [
          {
            evidence: "strong",
            id: existing.id,
            sources: [
              {
                at: "2026-12-02T08:30:00Z",
                channel: "payments",
                sourceRef: "pay_elec_42",
              },
            ],
          },
        ],
        upserts: [
          {
            delivery: "offer",
            evidence: "strong",
            goal: "Send signed lease to Person Two tonight",
            impact: "high",
            matterKey: "send-signed-lease",
            people: ["person:p-two"],
            sources: [
              {
                at: "2026-12-02T09:00:00Z",
                channel: "voice",
                quote: "I will send Person Two the signed lease tonight.",
                sourceRef: "job_9:12@2026-12-02T09:00:00Z",
              },
            ],
            title: "Send signed lease",
          },
        ],
      });
    },
  });

  expect(metrics.recall).toBe(1);
  expect(metrics.precision).toBe(1);
  expect(metrics.criticalMissed).toBe(0);
  expect(metrics.closureRecall).toBe(1);
  expect(metrics.falseCloses).toBe(0);
  expect(metrics.unnecessaryAsks).toBe(0);
  expect(metrics.unwanted).toBe(0);
  expect(metrics.duplicateNudges).toBe(0);
});

test("scoreAttentionRun and summarizeAttentionPopulation catch criticalMissed, falseCloses, unnecessaryAsks, unwanted offers, and duplicateNudges", () => {
  const closedUncertain = {
    ...makeInitialMatter("elec-invoice", "msg:gmail|inv-42"),
    state: "probably_done" as const,
  };
  const falselyClosed = {
    ...makeInitialMatter("still-open", "msg:whatsapp|open-1"),
    state: "done" as const,
  };
  const spamOffer = makeInitialMatter("chatter", "msg:whatsapp|chatter-1");

  const fixture = AttentionEvalFixture.parse({
    arm: "baseline",
    batches: [
      [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "voice",
          sourceRef: "job_9:99@2026-12-02T09:00:00Z",
          text: "Call clinic tomorrow morning.",
        },
      ],
    ],
    cohort: 1,
    expectedClosures: [{ clearProof: true, matterId: closedUncertain.id }],
    expectedMatters: [
      {
        critical: true,
        id: "missed-voice",
        shouldOffer: true,
        sourceRefs: ["job_9:99@2026-12-02T09:00:00Z"],
      },
      {
        critical: false,
        id: "still-open-exp",
        matterKey: "still-open",
        shouldOffer: true,
        sourceRefs: ["msg:whatsapp|open-1"],
      },
    ],
    forbiddenSourceRefs: ["msg:whatsapp|chatter-1"],
    id: "regression-day",
    initialMatters: [],
    name: "Regression fixture",
    now: NOW,
  });

  const m = scoreAttentionRun(fixture, {
    costUsd: 0.04,
    finalMatters: [closedUncertain, falselyClosed, spamOffer],
    offerCounts: new Map([[spamOffer.id, 3]]),
    rejected: [],
    rounds: 2,
    seconds: 1.5,
  });

  expect(m.criticalMissed).toBe(1);
  expect(m.falseCloses).toBe(1);
  expect(m.unnecessaryAsks).toBe(1);
  expect(m.unwanted).toBe(1);
  expect(m.duplicateNudges).toBe(2);
  expect(m.falsePrepared).toBe(1);

  const summary = summarizeAttentionPopulation([m]);
  expect(summary.arms).toHaveLength(1);
  expect(summary.arms[0]?.arm).toBe("baseline");
  expect(summary.arms[0]?.criticalMissed).toBe(1);
  expect(summary.arms[0]?.falseCloses).toBe(1);
  expect(summary.arms[0]?.unnecessaryAsks).toBe(1);
  expect(summary.arms[0]?.duplicates).toBe(2);
  expect(summary.arms[0]?.costUsd).toBe(0.04);
});

test("diffShadowMatters compares shadow AttentionMatters against legacy Matters by id or ref", () => {
  const shared = makeInitialMatter("shared-inv", "msg:gmail|inv-1");
  const shadowOnly = makeInitialMatter(
    "new-voice",
    "job_1:1@2026-12-02T09:00:00Z"
  );
  const closedShadow = {
    ...makeInitialMatter("old-done", "msg:gmail|done-1"),
    state: "done" as const,
  };

  const diff = diffShadowMatters(
    [shared, shadowOnly, closedShadow],
    [
      {
        id: shared.id,
        name: "Shared invoice",
        steps: [
          { day: "2026-12-01", quote: "Invoice 1", ref: "msg:gmail|inv-1" },
        ],
      },
      {
        id: "matter_111111111111",
        name: "Legacy only item",
        steps: [{ day: "2026-12-01", quote: "Legacy", ref: "obs_legacy" }],
      },
    ]
  );

  expect(diff.shadowOpen).toBe(2);
  expect(diff.shadowClosed).toBe(1);
  expect(diff.legacyCount).toBe(2);
  expect(diff.matched).toBe(1);
  expect(diff.shadowOnlyOpen).toHaveLength(1);
  expect(diff.legacyOnly).toHaveLength(1);
});

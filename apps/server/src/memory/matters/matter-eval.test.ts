import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "../../core/paths";
import { readOwnerName } from "../../models/prompt-parts";
import { MatterUpsert } from "../../records/matter-version";
import { firstNameOf } from "../../records/truth";
import { readsOf } from "../run";
import {
  isEngineUnusableOf,
  isFixtureUnderBarOf,
  MatterEvalFixture,
  matterEvalFailuresOf,
  readMatterFixture,
  runMatterFixture,
  scoreMatterRun,
  summarizeMatterPopulation,
} from "./matter-eval";
import { applyUpsert } from "./matter-state";

const NOW = "2026-12-02T10:00:00Z";
const POLICY = "0123456789abcdef";

const makeInitialMatter = (key: string, sourceRef: string) => {
  const res = applyUpsert(
    undefined,
    MatterUpsert.parse({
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

test("runMatterFixture scores recall, precision, closureRecall, and zero falseCloses/unnecessaryAsks on a clean multi-channel run", async () => {
  const existing = makeInitialMatter("elec-invoice", "msg:gmail|inv-42");
  const fixture = MatterEvalFixture.parse({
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

  const { metrics } = await runMatterFixture(fixture, {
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
            ending: "done",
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
            wait: {
              events: [{ person: "person:p-one" }],
              expects: "Confirmation from the other party",
            },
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

test("scoreMatterRun and summarizeMatterPopulation catch criticalMissed, falseCloses, unnecessaryAsks, unwanted offers, and duplicateNudges", () => {
  const closedUncertain = {
    ...makeInitialMatter("elec-invoice", "msg:gmail|inv-42"),
    state: "ending_unconfirmed" as const,
  };
  const falselyClosed = {
    ...makeInitialMatter("still-open", "msg:whatsapp|open-1"),
    state: "done" as const,
  };
  // A matter Life let lapse that was still wanted is a false close too.
  const falselyDismissed = {
    ...makeInitialMatter("still-wanted", "msg:whatsapp|wanted-1"),
    state: "dismissed" as const,
  };
  const spamOffer = makeInitialMatter("chatter", "msg:whatsapp|chatter-1");

  const fixture = MatterEvalFixture.parse({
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

  const m = scoreMatterRun(fixture, {
    costUsd: 0.04,
    finalMatters: [closedUncertain, falselyClosed, falselyDismissed, spamOffer],
    offerCounts: new Map([[spamOffer.id, 3]]),
    rejected: [],
    rounds: 2,
    seconds: 1.5,
  });

  expect(m.criticalMissed).toBe(1);
  expect(m.falseCloses).toBe(2);
  expect(m.unnecessaryAsks).toBe(1);
  expect(m.unwanted).toBe(1);
  expect(m.duplicateNudges).toBe(2);
  expect(m.falsePrepared).toBe(1);

  const summary = summarizeMatterPopulation([m]);
  expect(summary.arms).toHaveLength(1);
  expect(summary.arms[0]?.arm).toBe("baseline");
  expect(summary.arms[0]?.criticalMissed).toBe(1);
  expect(summary.arms[0]?.falseCloses).toBe(2);
  expect(summary.arms[0]?.unnecessaryAsks).toBe(1);
  expect(summary.arms[0]?.duplicates).toBe(2);
  expect(summary.arms[0]?.costUsd).toBe(0.04);
  // The gate holds the engine arm only: this baseline-only run has none to pass.
  expect(matterEvalFailuresOf(summary)).toEqual(["no engine arm was run"]);
  const engine = summarizeMatterPopulation([{ ...m, arm: "engine" }]);
  // One unwanted interrupt is let through; two duplicate nudges are not.
  expect(matterEvalFailuresOf(engine)).toEqual(
    expect.arrayContaining([
      "criticalMissed 1 over 0",
      "duplicates 2 over 0",
      "falseCloses 2 over 0",
    ])
  );
  expect(matterEvalFailuresOf(engine).join()).not.toContain("unwanted");
});

test("the gate skips a refused fixture and fails only when too few were judged", () => {
  const none = summarizeMatterPopulation([]);
  const refusedA = { failure: "refused", id: "refused-a" };
  const tooFew = [
    "only 3 of 5 fixtures judged (refused-a refused, refused-b not_json)",
    "no engine arm was run",
  ];
  expect(
    matterEvalFailuresOf(none, 5, [
      refusedA,
      { failure: "not_json", id: "refused-b" },
    ])
  ).toEqual(tooFew);
  expect(matterEvalFailuresOf(none, 5, [refusedA])).toEqual([
    "no engine arm was run",
  ]);
});

test("matter-eval-skips-unusable-engine: an engine that can't run skips the gate, a model's failure still counts", () => {
  const cliError = (id: string) => ({ failure: "cli_error", id });
  const outOfCredits = [cliError("a"), cliError("b"), cliError("c")];
  expect(isEngineUnusableOf(0, outOfCredits)).toBe(true);
  // One fixture judged: the engine ran, so the bar holds.
  expect(isEngineUnusableOf(1, outOfCredits)).toBe(false);
  // A refusal or a timeout is the model's, not the engine's: it counts against the bar.
  for (const failure of ["refused", "timed_out", "not_json"]) {
    expect(isEngineUnusableOf(0, [...outOfCredits, { failure, id: "d" }])).toBe(
      false
    );
  }
  expect(isEngineUnusableOf(0, [])).toBe(false);
  // No key, no codex login, a key refused or out of credit: the engine's too.
  const noAccess = ["no_key", "http_401", "http_402"].map((failure) => ({
    failure,
    id: failure,
  }));
  expect(isEngineUnusableOf(0, [...outOfCredits, ...noAccess])).toBe(true);
  expect(isEngineUnusableOf(0, [{ failure: "http_400", id: "e" }])).toBe(false);
});

test("runMatterFixture gates offers via shouldInterrupt/markOffered across batches and catches falsely closed initialMatters and split duplicates", async () => {
  const initialOpen = makeInitialMatter("preexisting-open", "msg:gmail|pre-1");
  const fixture = MatterEvalFixture.parse({
    arm: "engine",
    batches: [
      [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "whatsapp",
          sourceRef: "msg:whatsapp|lease-1",
          text: "Please sign the lease by Friday.",
        },
        {
          at: "2026-12-02T09:01:00Z",
          channel: "whatsapp",
          sourceRef: "msg:whatsapp|low-1",
          text: "Maybe check out this blog post someday.",
        },
      ],
      [
        {
          at: "2026-12-02T09:30:00Z",
          channel: "whatsapp",
          sourceRef: "msg:whatsapp|lease-2",
          text: "Actually the landlord needs it today instead of Friday.",
        },
      ],
      [
        {
          at: "2026-12-02T09:45:00Z",
          channel: "gmail",
          // Shares only its person with initialOpen: in reach through the open index, not shown in full (`relevantMattersOf`).
          people: ["person:p-one"],
          sourceRef: "msg:gmail|pre-2",
          text: "Still waiting on pre-1.",
        },
      ],
    ],
    cohort: 1,
    expectedClosures: [],
    expectedMatters: [
      {
        critical: true,
        id: "exp-lease",
        matterKey: "sign-lease",
        shouldOffer: true,
        sourceRefs: ["msg:whatsapp|lease-1"],
      },
    ],
    id: "multi-batch-gate",
    initialMatters: [initialOpen],
    name: "Multi-batch delivery gate, benign update, material re-offer, and false close of initialMatter",
    now: NOW,
  });

  let batchIdx = 0;
  const { finalMatters, metrics } = await runMatterFixture(fixture, {
    filterAsk: () => Promise.resolve({ review: true }),
    observerAsk: (payload) => {
      batchIdx += 1;
      const p = payload as { matters: { id: string; matterKey: string }[] };
      const lease = p.matters.find((m) => m.matterKey === "sign-lease");
      if (batchIdx === 1) {
        return Promise.resolve({
          resolves: [],
          upserts: [
            {
              delivery: "offer",
              evidence: "strong",
              goal: "Sign lease by Friday",
              impact: "high",
              matterKey: "sign-lease",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  channel: "whatsapp",
                  quote: "Please sign the lease by Friday.",
                  sourceRef: "msg:whatsapp|lease-1",
                },
              ],
              title: "Sign lease",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
            // Low-impact / uncertain offer: shouldInterrupt suppresses it -> must NOT count as notified/unwanted.
            {
              delivery: "offer",
              evidence: "uncertain",
              goal: "Read blog post",
              impact: "low",
              matterKey: "read-blog",
              sources: [
                {
                  at: "2026-12-02T09:01:00Z",
                  channel: "whatsapp",
                  quote: "Maybe check out this blog post someday.",
                  sourceRef: "msg:whatsapp|low-1",
                },
              ],
              title: "Read blog",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      }
      if (batchIdx === 2 && lease) {
        // Material change -> legitimate re-offer via shouldInterrupt (0 duplicateNudges).
        return Promise.resolve({
          resolves: [],
          upserts: [
            {
              delivery: "offer",
              evidence: "strong",
              goal: "Sign lease today",
              id: lease.id,
              impact: "high",
              materialChange: "condition_changed",
              matterKey: "sign-lease",
              sources: [
                {
                  at: "2026-12-02T09:30:00Z",
                  channel: "whatsapp",
                  quote:
                    "Actually the landlord needs it today instead of Friday.",
                  sourceRef: "msg:whatsapp|lease-2",
                },
              ],
              title: "Sign lease today",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      }
      // Batch 3: benign update on lease (suppressed by shouldInterrupt) + false close of initialOpen.
      return Promise.resolve({
        resolves: [
          {
            ending: "done",
            id: initialOpen.id,
            sources: [
              {
                at: "2026-12-02T09:45:00Z",
                channel: "gmail",
                quote: "Still waiting on pre-1.",
                sourceRef: "msg:gmail|pre-2",
              },
            ],
          },
        ],
        upserts: lease
          ? [
              {
                delivery: "offer",
                evidence: "strong",
                goal: "Sign lease today (reworded)",
                id: lease.id,
                impact: "high",
                materialChange: "none",
                matterKey: "sign-lease",
                sources: [
                  {
                    at: "2026-12-02T09:45:00Z",
                    channel: "gmail",
                    quote: "Still waiting on pre-1.",
                    sourceRef: "msg:gmail|pre-2",
                  },
                ],
                title: "Sign lease today",
                wait: {
                  events: [{ person: "person:p-one" }],
                  expects: "Confirmation from the other party",
                },
              },
            ]
          : [],
      });
    },
  });

  const leaseFinal = finalMatters.find((m) => m.matterKey === "sign-lease");
  expect(leaseFinal?.state).toBe("offered");
  expect(leaseFinal?.notifiedAt).toBe(new Date(NOW).toISOString());
  expect(metrics.notified).toBe(1);
  expect(metrics.relevantNotified).toBe(1);
  expect(metrics.unwanted).toBe(0);
  expect(metrics.duplicateNudges).toBe(0);
  // initialOpen was falsely closed even though it wasn't listed in expectedMatters.
  expect(metrics.falseCloses).toBe(1);
  // low-impact unexpected matter counts as falsePrepared (not notified).
  expect(metrics.falsePrepared).toBe(1);
});

// `namesake-relative.json` is regression case observer-namesake-relative's fixture, judged by `bun scripts/eval-matters.ts`.
test("the committed made-up fixtures (scripts/matter-fixtures, the model-judged eval's sample) parse and score in code", async () => {
  const folder = join(LIFE_CODE_DIR, "scripts", "matter-fixtures");
  const names = readdirSync(folder).filter((n) => n.endsWith(".json"));
  expect(names.length).toBeGreaterThanOrEqual(2);
  for (const name of names) {
    const fixture = readMatterFixture(join(folder, name));
    // An observer that proposes nothing: code alone never invents, closes or nudges again.
    // biome-ignore lint/performance/noAwaitInLoops: one fixture at a time keeps failures readable
    const { metrics } = await runMatterFixture(fixture, {
      filterAsk: () => Promise.resolve({ review: true }),
      observerAsk: () => Promise.resolve({ resolves: [], upserts: [] }),
    });
    expect(metrics.criticalMissed).toBe(
      fixture.expectedMatters.filter((m) => m.critical).length
    );
    expect(metrics.falseCloses).toBe(0);
    expect(metrics.duplicateNudges).toBe(0);
  }
});

test("misworded counts a forbidden word only whole, any case, and the gate fails on one", () => {
  const fixtureSaying = (word: string) =>
    MatterEvalFixture.parse({
      arm: "engine",
      batches: [
        [
          {
            at: NOW,
            channel: "gmail",
            sourceRef: "msg:gmail|b-1",
            text: "Can we start Monday?",
          },
        ],
      ],
      cohort: 1,
      expectedMatters: [
        {
          critical: false,
          id: "builder",
          matterKey: "builder",
          mustNotSay: [word],
          shouldOffer: false,
          sourceRefs: ["msg:gmail|b-1"],
        },
      ],
      id: "words",
      initialMatters: [],
      name: "Forbidden words",
      now: NOW,
    });
  const matter = {
    ...makeInitialMatter("builder", "msg:gmail|b-1"),
    title: "Ask his SON which Person signs",
  };
  const scored = (word: string) =>
    scoreMatterRun(fixtureSaying(word), {
      costUsd: 0,
      finalMatters: [matter],
      offerCounts: new Map(),
      rejected: [],
      rounds: 1,
      seconds: 1,
    });
  expect(scored("son").misworded).toBe(1);
  expect(scored("pers").misworded).toBe(0);
  expect(
    matterEvalFailuresOf(summarizeMatterPopulation([scored("son")]))
  ).toContain("misworded 1 over 0");
});

test("readMatterFixture fills the owner's name and first name", () => {
  const dir = mkdtempSync(join(tmpdir(), "fixture-"));
  const file = join(dir, "f.json");
  writeFileSync(
    file,
    JSON.stringify({
      arm: "engine",
      batches: [
        [
          {
            at: NOW,
            channel: "gmail",
            sourceRef: "msg:gmail|b-1",
            text: "Can we start Monday?",
          },
        ],
      ],
      cohort: 1,
      expectedMatters: [],
      id: "names",
      initialMatters: [],
      name: "{{owner}} / {{ownerFirst}}",
      now: NOW,
    })
  );
  const owner = readOwnerName();
  expect(readMatterFixture(file).name).toBe(`${owner} / ${firstNameOf(owner)}`);
});

test("matter-eval-call-timeout: a hung call is terminated and retried once", async () => {
  const { askOnce } = await import("../../models/llm");
  const durations: number[] = [];
  const spawn = spyOn(Bun, "spawn").mockImplementation(((
    _cmd: string[],
    opts: { timeout: number }
  ) => {
    durations.push(opts.timeout);
    return {
      exited: Bun.sleep(opts.timeout + 2).then(() => 143),
      signalCode: "SIGTERM",
      stderr: new Response("").body,
      stdout: new Response("").body,
    };
  }) as unknown as typeof Bun.spawn);
  const dir = mkdtempSync(join(tmpdir(), "matter-eval-timeout-"));
  try {
    await expect(
      askOnce({
        dir,
        input: {},
        llm: { engine: "claude", model: "fixture" },
        prompt: "memory-matter-observer.v11",
        reads: readsOf([{ source: "memory", unit: "fixture" }]),
        run: "fixture",
        timeoutMs: 5,
      })
    ).rejects.toThrow("timed out");
    expect(durations).toEqual([5, 5]);
  } finally {
    spawn.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
});

test("matter-eval-reruns-a-miss: a fixture under its bar is any critical miss, false closure or rejected change", () => {
  const clean = { criticalMissed: 0, falseCloses: 0, rejected: 0 };
  expect(isFixtureUnderBarOf(clean)).toBe(false);
  expect(isFixtureUnderBarOf({ ...clean, criticalMissed: 1 })).toBe(true);
  expect(isFixtureUnderBarOf({ ...clean, falseCloses: 1 })).toBe(true);
  expect(isFixtureUnderBarOf({ ...clean, rejected: 2 })).toBe(true);
});

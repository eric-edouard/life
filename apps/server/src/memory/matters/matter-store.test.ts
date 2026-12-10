import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/files";
import type { Matter } from "../../records/matter-version";
import { MatterUpsert } from "../../records/matter-version";
import { Correction } from "../../records/observation";
import { inputs } from "../../test-data/decisions-test-inputs";
import { matterNowOfFixture, seedMatters } from "../../test-data/test-matters";
import { decisionsOf, decisionsOnMatterOf } from "../decisions/decisions";
import { cutOf, type Deletions, deletionsOf, NO_DELETIONS } from "../deletions";
import { CORRECTIONS } from "../memory-files";
import { isInboxDecision } from "../opening-part";
import {
  endMatterSteps,
  recordMatterControl,
  reopenMatter,
} from "./matter-controls";
import {
  type GateMatter,
  readGateMatters,
  recordInboxDelivered,
  shouldInterrupt,
} from "./matter-delivery";
import { readUnmergedMattersIndexed } from "./matter-index-reads";
import { applyUpsert } from "./matter-state";
import { appendMatter, appendMatters, findMatter } from "./matter-store";
import { matterBookOf } from "./matters";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-store-"));
  dirs.push(dir);
  return dir;
};
/** A fresh matter log. */
const tempLog = () => join(tempDir(), "matter-log.jsonl");
const indexedMatters = (d: Deletions, file: string) =>
  readUnmergedMattersIndexed(d, file, join(file, "..", "matter-index.sqlite"));

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const POLICY = "abcdef0123456789";

test("the index projects unaffected log events and hides deleted/cut sources", () => {
  const file = tempLog();
  const rev1Res = applyUpsert(
    undefined,
    MatterUpsert.parse({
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
  seedMatters([rev1], file);

  const rev2Res = applyUpsert(
    rev1,
    MatterUpsert.parse({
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
  seedMatters([rev2], file);

  const live = indexedMatters(NO_DELETIONS, file);
  expect(live).toHaveLength(1);
  expect(live[0]?.title).toBe("Signed contract + salary addendum");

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
  const afterCut = indexedMatters(voiceCut, file);
  expect(afterCut).toHaveLength(1);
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
  expect(indexedMatters(bothGone, file)).toEqual([]);

  // Deleting the matter id itself hides every version.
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
  expect(indexedMatters(matterGone, file)).toEqual([]);
});

test("endMatterSteps closes only named steps on multi-step matters and reopenMatter rejects all closingRefs", () => {
  const file = tempLog();
  const baseUpsert = MatterUpsert.parse({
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
  seedMatters([multi], file);

  const partial = endMatterSteps(multi.id, ["msg:whatsapp|w1"], false, {
    file,
    now: new Date("2026-12-02T10:00:00.000Z"),
  });
  expect(partial?.now.lifecycle).toBe("open");
  expect(
    partial?.now.steps.find((s) =>
      s.refs.some((r) => r.ref === "msg:whatsapp|w1")
    )?.ending
  ).toBe("done");
  expect(
    partial?.now.steps.find((s) =>
      s.refs.some((r) => r.ref === "msg:whatsapp|w2")
    )?.ending
  ).toBeUndefined();

  const full = endMatterSteps(multi.id, ["msg:whatsapp|w2"], false, {
    file,
    now: new Date("2026-12-02T10:05:00.000Z"),
  });
  expect(full?.now.lifecycle).toBe("closed");

  const prob = {
    ...multi,
    closedAt: "2026-12-02T11:00:00.000Z",
    closingRefs: ["msg:whatsapp|c1", "msg:whatsapp|c2"],
    id: "matter_444444444444",
    sources: [
      ...multi.sources,
      ...["c1", "c2"].map((c) => ({
        at: "2026-12-02T10:30:00.000Z",
        channel: "whatsapp",
        quote: "All done",
        sourceRef: `msg:whatsapp|${c}`,
      })),
    ],
    state: "ending_unconfirmed" as const,
  };
  seedMatters([prob], file);
  const reopened = reopenMatter(prob.id, {
    file,
    now: new Date("2026-12-02T11:10:00.000Z"),
  });
  expect(reopened?.lifecycle).toBe("open");
  expect(reopened?.rejectedClosures).toEqual([
    "msg:whatsapp|c1",
    "msg:whatsapp|c2",
  ]);
});

/** Two readings in the log, the second citing a fact from a deleted unit. */
function deletedSecondVersion(file: string) {
  const rev1 = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Send contract",
      impact: "medium",
      matterKey: "obs-only-step",
      sources: [
        {
          at: "2026-12-01T08:00:00.000Z",
          channel: "whatsapp",
          quote: "Contract ready",
          sourceRef: "msg:whatsapp|keep1",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|keep1" }],
      title: "Contract",
    }),
    { at: "2026-12-01T08:00:00.000Z", policyHash: POLICY }
  );
  if (!rev1.ok) {
    throw new Error("expected ok");
  }
  const rev2 = applyUpsert(
    rev1.matter,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Send signed contract",
      id: rev1.matter.id,
      impact: "medium",
      matterKey: "obs-only-step",
      sources: [
        {
          at: "2026-12-01T09:00:00.000Z",
          channel: "whatsapp",
          quote: "Signed copy attached",
          sourceRef: "obs_000000000099",
        },
      ],
      steps: [{ kind: "to_do", ref: "obs_000000000099" }],
      title: "Contract",
    }),
    { at: "2026-12-01T09:00:00.000Z", policyHash: POLICY }
  );
  if (!rev2.ok) {
    throw new Error("expected ok");
  }
  seedMatters([rev1.matter], file);
  seedMatters([rev2.matter], file);
  const deletion = {
    at: "2026-12-01T10:00:00.000Z",
    cuts: [],
    kind: "deleted" as const,
    oldHashes: [],
    refs: ["unit_000000000099", "obs_000000000099"],
    said: "0123456789abcdef",
    schemaVersion: 1 as const,
    shown: [],
    withSources: false,
  };
  return {
    d: deletionsOf([deletion]),
    deletion,
    rev1: rev1.matter,
    rev2: rev2.matter,
  };
}

test("unit-deletion shown key hides only citing matter versions and falls back to rev1 (#1943): log events replace version keys", () => {
  const file = tempLog();
  const { d } = deletedSecondVersion(file);
  const live = indexedMatters(d, file);
  expect(live).toHaveLength(1);
  expect(live[0]?.goal).toBe("Send contract");
});

// Regression case attention-deletion-freezes-matter: the next write took the hidden rev's number, so his Done stayed hidden.
// In the log a deletion takes the events citing what goes; what is written after, and his Done, read on.
test("his Done after a deletion reads done: the log's revision counts what the deletion left", () => {
  const file = tempLog();
  const versions = tempLog();
  const { deletion, rev1, rev2 } = deletedSecondVersion(versions);
  seedMatters([rev1], file);
  const [before] = seedMatters([{ ...rev2, rev: 2 }], file);
  appendJsonl(CORRECTIONS, Correction, [
    { ...deletion, refs: ["obs_000000000099"], shown: [] },
  ]);
  try {
    const live = findMatter(rev1.id, file) as Matter;
    expect(live.rev).toBeLessThan(before?.rev ?? 0);
    expect(live.goal).toBe("Send contract");
    // A run's two versions worked out from the live one: the second carried along from where the first left it.
    const { stale, written } = appendMatters(
      [
        { ...live, rev: live.rev + 1, title: "Contract, again" },
        { ...live, rev: live.rev + 2, title: "Contract, settled" },
      ],
      file
    );
    expect(stale.size).toBe(0);
    expect(written.map((m) => m.title)).toEqual([
      "Contract, again",
      "Contract, settled",
    ]);
    const done = recordMatterControl(rev1.id, { kind: "handled" }, { file });
    expect(done?.isWritten).toBe(true);
    expect(findMatter(rev1.id, file)?.state).toBe("done");
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("a version written after the deletion under the hidden key (a matter frozen on disk) reads again; one before stays hidden: log writes read on", () => {
  const file = tempLog();
  const { d, rev1 } = deletedSecondVersion(file);
  const [before] = indexedMatters(d, file);
  expect(before?.goal).toBe("Send contract");
  recordMatterControl(rev1.id, { kind: "handled" }, { file });
  expect(indexedMatters(d, file)[0]?.lifecycle).toBe("closed");
});

test("recordInboxDelivered marks a matter shown when Desk is off (#1980)", () => {
  const file = tempLog();
  const created = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Reply to Person One",
      impact: "medium",
      matterKey: "inbox-offer",
      sources: [
        {
          at: "2026-12-01T08:00:00.000Z",
          channel: "whatsapp",
          quote: "Can you reply today?",
          sourceRef: "msg:whatsapp|m1",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
      title: "Reply to Person One",
    }),
    { at: "2026-12-01T08:00:00.000Z", policyHash: POLICY }
  );
  if (!created.ok) {
    throw new Error("expected ok");
  }
  seedMatters([created.matter], file);
  const now = new Date("2026-12-01T08:05:00.000Z");
  expect(recordInboxDelivered(now, file)).toBe(1);
  // Second pass does not re-offer the same unchanged version.
  expect(recordInboxDelivered(now, file)).toBe(0);
  const live = findMatter(created.matter.id, file);
  expect(live?.state).toBe("offered");
  expect(live?.notifiedAt).toBe(now.toISOString());
});

test("recordInboxDelivered marks no matter he closed since it was read: his Dismiss stands", () => {
  const file = tempLog();
  const { rev1 } = deletedSecondVersion(tempLog());
  const read = seedMatters([rev1], file).map((m) => ({
    ...m,
    delivery: "offer" as const,
    impact: "high" as const,
  }));
  recordMatterControl(rev1.id, { kind: "dismiss" }, { file });
  expect(
    recordInboxDelivered(
      new Date("2026-12-01T12:00:00.000Z"),
      file,
      read.map((m) => ({ ...matterNowOfFixture(m), delivered: undefined }))
    )
  ).toBe(0);
  expect(findMatter(rev1.id, file)?.state).toBe("dismissed");
});

const threadMatterOf = (ref: string, at: string, people: string[]) => {
  const res = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Pay the plumber",
      impact: "high",
      matterKey: `plumber-${ref}`,
      people,
      sources: [{ at, channel: "whatsapp", quote: "Pay me", sourceRef: ref }],
      steps: [{ kind: "to_do", ref }],
      title: "Pay the plumber",
    }),
    { at, policyHash: POLICY }
  );
  if (!res.ok) {
    throw new Error("expected ok");
  }
  return res.matter;
};

/** Life's close of `m` on a newer line `ref` of its thread (never its raising line alone), as `state`. */
const closedByLifeOf = (
  m: Matter,
  ref: string,
  state: "dismissed" | "done"
): Matter => ({
  ...m,
  at: "2026-12-01T09:00:00.000Z",
  closedAt: "2026-12-01T09:00:00.000Z",
  closedBy: "life",
  closingRefs: [ref],
  nextLook: null,
  rev: m.rev + 1,
  sources: [
    ...m.sources,
    {
      at: "2026-12-01T08:30:00.000Z",
      channel: "whatsapp",
      quote: "Sorted",
      sourceRef: ref,
    },
  ],
  state,
});

// Regression case attention-hidden-close-pings-again: deleting a closed matter's first source hid it whole, and the
// next message on its thread made a new matter that was pushed again.
test("a matter he closed, hidden whole by a deletion, keeps a new matter on its thread with its people quiet: it shows, never pushed", () => {
  const file = tempLog();
  const people = ["person:ana-test"];
  const first = threadMatterOf(
    "msg:whatsapp|w1",
    "2026-12-01T08:00:00.000Z",
    people
  );
  seedMatters([first], file);
  recordMatterControl(
    first.id,
    { kind: "handled" },
    {
      file,
      now: new Date("2026-12-01T09:00:00.000Z"),
    }
  );
  const d = deletionsOf([
    {
      at: "2026-12-02T08:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|w1"],
      said: "delete that",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const again = threadMatterOf(
    "msg:whatsapp|w2",
    "2026-12-03T08:00:00.000Z",
    people
  );
  seedMatters([again], file);
  const other = threadMatterOf("msg:whatsapp|w3", "2026-12-03T08:00:00.000Z", [
    "person:bo-test",
  ]);
  seedMatters([other], file);
  const now = new Date("2026-12-03T08:05:00.000Z");
  const live = readGateMatters(d, undefined, file);
  expect(live.map((m) => m.id).toSorted()).toEqual(
    [again.id, other.id].toSorted()
  );
  const shown = live.find((m) => m.id === again.id) as GateMatter;
  expect(shown.matterKey).toBe(again.matterKey);
  expect(shouldInterrupt(shown, now)).toBe(false);
  // Someone else on the same channel is no echo of his closure.
  expect(
    shouldInterrupt(live.find((m) => m.id === other.id) as GateMatter, now)
  ).toBe(true);
  // Past the span, the same people's new matter on that thread may push again.
  const late = threadMatterOf(
    "msg:whatsapp|w4",
    "2027-01-15T08:00:00.000Z",
    people
  );
  seedMatters([late], file);
  const lateRead = readGateMatters(d, undefined, file).find(
    (m) => m.id === late.id
  ) as GateMatter;
  expect(shouldInterrupt(lateRead, now)).toBe(true);
});

// hidden-closure-narrower (round 5, gap 2): only his own closure quiets the next matter, and never a strong, high-impact
// one with a deadline.
test("a hidden closure the model made quiets nothing; an urgent matter after his closure still pushes", () => {
  const file = tempLog();
  const ana = ["person:ana-test"];
  const cy = ["person:cy-test"];
  const his = threadMatterOf(
    "msg:whatsapp|h1",
    "2026-12-01T08:00:00.000Z",
    ana
  );
  seedMatters([his], file);
  recordMatterControl(
    his.id,
    { kind: "handled" },
    { file, now: new Date("2026-12-01T09:00:00.000Z") }
  );
  const model = threadMatterOf(
    "msg:whatsapp|m1",
    "2026-12-01T08:00:00.000Z",
    cy
  );
  const [modelLive] = seedMatters([model], file);
  // The model's close: fresh closing refs from its read (`closedVersionOf`).
  expect(
    appendMatter(
      closedByLifeOf(modelLive as Matter, "msg:whatsapp|m1b", "done"),
      file
    )
  ).toBeDefined();
  const d = deletionsOf([
    {
      at: "2026-12-02T08:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|h1", "msg:whatsapp|m1", "msg:whatsapp|m1b"],
      said: "delete those",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const at = "2026-12-03T08:00:00.000Z";
  const quiet = threadMatterOf("msg:whatsapp|h2", at, ana);
  const urgent = {
    ...threadMatterOf("msg:whatsapp|h3", at, ana),
    deadline: "2026-12-05T08:00:00.000Z",
  };
  const afterModel = threadMatterOf("msg:whatsapp|m2", at, cy);
  seedMatters([quiet, urgent, afterModel], file);
  const now = new Date("2026-12-03T08:05:00.000Z");
  const pushes = (id: string) =>
    shouldInterrupt(
      readGateMatters(d, undefined, file).find(
        (m) => m.id === id
      ) as GateMatter,
      now
    );
  expect(pushes(quiet.id)).toBe(false);
  expect(pushes(urgent.id)).toBe(true);
  expect(pushes(afterModel.id)).toBe(true);
});

// ending-asked-on-own-line: Life's lapse (`dismissed`, `closedBy`) is never his closure, so it quiets nothing.
test("a matter Life let lapse, hidden whole by a deletion, quiets nothing", () => {
  const file = tempLog();
  const ana = ["person:ana-test"];
  const lapsed = threadMatterOf(
    "msg:whatsapp|l1",
    "2026-12-01T08:00:00.000Z",
    ana
  );
  const [lapsedLive] = seedMatters([lapsed], file);
  expect(
    appendMatter(
      closedByLifeOf(lapsedLive as Matter, "msg:whatsapp|l1b", "dismissed"),
      file
    )
  ).toBeDefined();
  const d = deletionsOf([
    {
      at: "2026-12-02T08:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|l1", "msg:whatsapp|l1b"],
      said: "delete that",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const next = threadMatterOf(
    "msg:whatsapp|l2",
    "2026-12-03T08:00:00.000Z",
    ana
  );
  seedMatters([next], file);
  const read = readGateMatters(d, undefined, file).find(
    (m) => m.id === next.id
  ) as GateMatter;
  expect(shouldInterrupt(read, new Date("2026-12-03T08:05:00.000Z"))).toBe(
    true
  );
});

// Regression case ending-asked-on-own-line: a held matter asked him the morning after it was held, on its own raising line.
test("ending-check-unchanged-on-matter-now: closing surfaces without ask and missing closing source keeps fallbacks (#1988)", () => {
  const created = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: "Pay water bill",
      impact: "medium",
      matterKey: "water-bill",
      sources: [
        {
          at: "2026-12-01T08:00:00.000Z",
          channel: "whatsapp",
          quote: "Water bill paid?",
          sourceRef: "msg:whatsapp|wb1",
        },
        {
          at: "2026-12-02T09:00:00.000Z",
          channel: "whatsapp",
          quote: "Looks sorted",
          sourceRef: "msg:whatsapp|wb2",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|wb1" }],
      title: "Water bill",
    }),
    { at: "2026-12-01T08:00:00.000Z", policyHash: POLICY }
  );
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const held = {
    ...created.matter,
    closedAt: "2026-12-02T09:05:00.000Z",
    closingRefs: ["msg:whatsapp|wb2"],
    state: "ending_unconfirmed" as const,
  };
  const quiet = decisionsOf(
    inputs([], { heldMatter: [matterNowOfFixture(held)], matters: [] })
  );
  expect(quiet.some((c) => c.group === "ending")).toBe(true);
  const prob = { ...held, endingAskedAt: "2026-12-09T03:00:00.000Z" };
  const book = matterBookOf(
    [prob],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: [],
      refOf: (r) => r,
      retired: new Map(),
      todoItems: [],
    },
    "2026-12-02"
  );
  const checks = decisionsOf(
    inputs([], { heldMatter: [matterNowOfFixture(prob)], matters: book })
  );
  const ending = checks.find((c) => c.group === "ending" && c.ref === prob.id);
  expect(ending).toBeDefined();
  expect(ending?.question).toBe("Is this done?");
  // Its closing message is quoted with its source, linked.
  expect(ending?.context).toContain("> Looks sorted\n\n*[WhatsApp, ");
  expect(ending?.context).toEndWith("](life:msg:whatsapp|wb2)*");
  // A closing ref that opens nothing (a payment's id) is quoted by its day, unlinked.
  const paid = { ...prob, closingRefs: ["pay_tr_0001"] };
  const unlinked = decisionsOf(
    inputs([], { heldMatter: [matterNowOfFixture(paid)], matters: book })
  ).find((c) => c.group === "ending" && c.ref === prob.id);
  expect(unlinked?.context).not.toContain("(life:");
  expect(unlinked?.lifeLinks).toEqual([]);

  expect(ending?.matter?.id).toBe(prob.id);
  expect(ending && isInboxDecision(ending)).toBe(false);
  expect(decisionsOnMatterOf(checks, prob.id).map((c) => c.ref)).toContain(
    prob.id
  );
});

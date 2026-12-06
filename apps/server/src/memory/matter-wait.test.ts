import { expect, test } from "bun:test";
import {
  type AttentionMatter,
  AttentionUpsert,
  MatterWait,
} from "../records/attention";
import { markOffered, shouldInterrupt } from "./attention-delivery";
import {
  applyControl,
  applyResolve,
  applyUpsert,
  onWaitMatched,
  recheckOf,
  sourcesCheckedOf,
  withNextCheck,
} from "./attention-state";

// A matter's wait and its evidence checks (plan step 3): made-up people, chats and amounts.

const POLICY = "0123456789abcdef";
const T0 = "2026-11-28T10:00:00.000Z";
const T1 = "2026-11-28T12:00:00.000Z";
const T2 = "2026-11-29T09:00:00.000Z";
const REPLY = {
  ends: false,
  events: [{ from_me: false, person: "person:locksmith-one" }],
  expects: "The locksmith says when he can come",
};

const upsertOf = (wait?: unknown) =>
  AttentionUpsert.parse({
    evidence: "strong",
    goal: "The shop's door handle is repaired",
    impact: "medium",
    matterKey: "shop-door-handle",
    people: ["person:locksmith-one"],
    sources: [
      {
        at: "2026-11-28T09:00:00.000Z",
        quote: "the handle is broken",
        sourceRef: "msg:whatsapp|d1",
      },
    ],
    title: "Repair the shop's door handle",
    ...(wait ? { wait } : {}),
  });

const created = (wait?: unknown): AttentionMatter => {
  const r = applyUpsert(undefined, upsertOf(wait), {
    at: T0,
    policyHash: POLICY,
  });
  if (!r.ok) {
    throw new Error(r.reason);
  }
  return withNextCheck(r.matter);
};

const reply = (at: string) => ({ at, sourceRef: "msg:whatsapp|r1" });

test("every open matter is stored with a next check: its own, else a private recheck after its version; a closed one none", () => {
  const m = created();
  expect(m.nextCheck).toBe(recheckOf(m));
  expect(Date.parse(m.nextCheck ?? "")).toBeGreaterThan(Date.parse(T0));
  const done = withNextCheck(
    applyControl(m, { kind: "handled" }, { at: T1, policyHash: POLICY })
  );
  expect(done.nextCheck).toBeNull();
});

test("a wait holds since it was first given; the same wait given again keeps its since, a new one starts anew", () => {
  const m = created(REPLY);
  expect(m.wait?.since).toBe(T0);
  const again = applyUpsert(m, upsertOf(REPLY), { at: T1, policyHash: POLICY });
  expect(again.ok && again.matter.wait?.since).toBe(T0);
  const kept = applyUpsert(m, upsertOf(), { at: T1, policyHash: POLICY });
  expect(kept.ok && kept.matter.wait).toEqual(m.wait);
  const changed = applyUpsert(
    m,
    upsertOf({ ...REPLY, expects: "The locksmith sends a quote" }),
    { at: T1, policyHash: POLICY }
  );
  expect(changed.ok && changed.matter.wait?.since).toBe(T1);
});

test("the awaited reply makes the repair due now, no model call; silence leaves it to its due review", () => {
  const m = created(REPLY);
  // Silence: nothing matched, nothing written; it waits for its next check.
  expect(Date.parse(m.nextCheck ?? "")).toBeGreaterThan(Date.parse(T1));
  // The reply: due now, still open, so the observer rereads and resumes only if work remains.
  const due = onWaitMatched(m, reply(T1), { at: T1, policyHash: POLICY });
  expect(due?.state).toBe("open");
  expect(due?.nextCheck).toBe(T1);
  // Already due: nothing more to write.
  expect(
    due && onWaitMatched(due, reply(T1), { at: T1, policyHash: POLICY })
  ).toBeUndefined();
});

test("a wait that ends the matter closes it on the match, strong, citing the event; never on one he rejected; a closed matter keeps no wait", () => {
  const ends = { ...REPLY, ends: true };
  const m = created(ends);
  const closed = onWaitMatched(m, reply(T1), { at: T1, policyHash: POLICY });
  expect(closed?.state).toBe("done");
  expect(closed?.evidence).toBe("strong");
  expect(closed?.closingRefs).toEqual(["msg:whatsapp|r1"]);
  expect(closed?.wait).toBeUndefined();
  const handled = withNextCheck({ ...m, deferredAt: T1, state: "done" });
  expect(handled.wait).toBeUndefined();
  expect(handled.deferredAt).toBeUndefined();
  expect(
    onWaitMatched({ ...m, rejectedClosures: ["msg:whatsapp|r1"] }, reply(T1), {
      at: T1,
      policyHash: POLICY,
    })
  ).toBeUndefined();
  expect(
    closed && onWaitMatched(closed, reply(T2), { at: T2, policyHash: POLICY })
  ).toBeUndefined();
});

test("a wait that ends a matter must name who or what alone can supply it; pages and places are not read for a matter", () => {
  expect(
    MatterWait.safeParse({ ends: true, events: [{}], expects: "a reply" })
      .success
  ).toBe(false);
  expect(
    MatterWait.safeParse({
      ends: true,
      events: [{ channels: ["payments"], quantity: "eur_out" }],
      expects: "the deposit is paid",
    }).success
  ).toBe(false);
  expect(
    MatterWait.safeParse({
      ends: true,
      events: [
        {
          above: 249.995,
          below: 250.005,
          channels: ["payments"],
          quantity: "eur_out",
        },
      ],
      expects: "the deposit is paid",
    }).success
  ).toBe(true);
  expect(
    MatterWait.safeParse({
      events: [{ channels: ["places"] }],
      expects: "he is home",
    }).success
  ).toBe(false);
});

test("the observer may close on a source the matter already cites once it is read again, never on its stored text (the erased computer)", () => {
  const base = created();
  // The locksmith's later reply, already cited: newer than the line that raised the matter.
  const cited = {
    at: "2026-11-28T11:00:00.000Z",
    quote: "fixed the handle",
    sourceRef: "msg:whatsapp|d2",
  };
  const m = { ...base, sources: [...base.sources, cited] };
  const reread = new Map([
    [cited.sourceRef, { text: cited.quote, record: "raw" as const }],
  ]);
  const stored = applyResolve(
    m,
    { ending: "done", id: m.id, sources: [cited] },
    { at: T1, policyHash: POLICY, readInRun: new Map() }
  );
  expect(stored.ok).toBe(false);
  const r = applyResolve(
    m,
    { ending: "done", id: m.id, sources: [cited] },
    { at: T1, policyHash: POLICY, readInRun: reread }
  );
  expect(r.ok && r.matter.state).toBe("done");
  const fresh = applyResolve(
    m,
    {
      ending: "done",
      id: m.id,
      sources: [{ at: T1, sourceRef: "msg:whatsapp|new" }],
    },
    { at: T1, policyHash: POLICY, readInRun: new Map() }
  );
  expect(fresh.ok).toBe(false);
  // A step's ref is not a source: unread, it closes nothing.
  const stepped = {
    ...m,
    steps: [{ kind: "news" as const, ref: "obs_000000000001" }],
  } as AttentionMatter;
  const onStep = applyResolve(
    stepped,
    {
      ending: "done",
      id: m.id,
      sources: [{ at: T1, sourceRef: "obs_000000000001" }],
    },
    { at: T1, policyHash: POLICY, readInRun: new Map() }
  );
  expect(onStep.ok).toBe(false);
  // A cited source given back with another instant closes on the stored one, never a second copy of it.
  const drifted = applyResolve(
    m,
    { ending: "done", id: m.id, sources: [{ ...cited, at: T2 }] },
    { at: T1, policyHash: POLICY, readInRun: reread }
  );
  expect(drifted.ok && drifted.matter.sources).toEqual(m.sources);
});

test("Not now with no date defers: no lapse brings it back, only new evidence that changed something; offering ends the deferral", () => {
  const m = created();
  expect(shouldInterrupt(m, new Date(T0))).toBe(true);
  const deferred = withNextCheck(
    applyControl(m, { kind: "defer" }, { at: T1, policyHash: POLICY })
  );
  expect(deferred.deferredAt).toBe(T1);
  expect(shouldInterrupt(deferred, new Date(T1))).toBe(false);
  // Its private recheck comes and goes: still quiet.
  expect(shouldInterrupt(deferred, new Date("2027-01-15T00:00:00Z"))).toBe(
    false
  );
  // The same sources, upserted again with no change: quiet.
  const same = applyUpsert(deferred, upsertOf(), {
    at: T2,
    policyHash: POLICY,
  });
  expect(same.ok && shouldInterrupt(same.matter, new Date(T2))).toBe(false);
  // New evidence that changes something: it may ask again.
  const changed = applyUpsert(
    deferred,
    AttentionUpsert.parse({
      ...upsertOf(),
      materialChange: "condition_changed",
      sources: [
        ...upsertOf().sources,
        { at: T2, quote: "can you come Monday", sourceRef: "msg:whatsapp|n1" },
      ],
    }),
    { at: T2, policyHash: POLICY }
  );
  expect(changed.ok && shouldInterrupt(changed.matter, new Date(T2))).toBe(
    true
  );
  expect(
    changed.ok && markOffered(changed.matter, T2).deferredAt
  ).toBeUndefined();
});

test("a source read fresh in the run stays as read, so a newer version of a cited one advances the matter", () => {
  const m = created();
  const cited = m.sources[0] as AttentionMatter["sources"][number];
  const newer = { at: T2, sourceRef: cited.sourceRef };
  const read = new Map([[cited.sourceRef, { record: "raw" as const }]]);
  expect(sourcesCheckedOf(m, [newer], read).sources).toEqual([newer]);
  expect(sourcesCheckedOf(m, [newer], new Map()).sources).toEqual([cited]);
});

test("two stored versions of one source, given back unread, stay two", () => {
  const m = created();
  const cited = m.sources[0] as AttentionMatter["sources"][number];
  const both = {
    ...m,
    sources: [cited, { at: T2, sourceRef: cited.sourceRef }],
  };
  expect(sourcesCheckedOf(both, both.sources, new Map()).sources).toEqual(
    both.sources
  );
});

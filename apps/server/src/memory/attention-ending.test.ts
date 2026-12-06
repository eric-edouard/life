import { expect, test } from "bun:test";
import {
  AttentionControl,
  AttentionResolve,
  AttentionUpsert,
} from "../records/attention";
import { applyControl, applyResolve, applyUpsert } from "./attention-state";

// How Life ends a matter it watches: a close rests on something newer than what raised it; a matter it holds
// "probably done" is asked about only on a later look; his own word drops Life's marks.

const POLICY = "0123456789abcdef";
const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-01T12:00:00Z";

const baseUpsert = () =>
  AttentionUpsert.parse({
    delivery: "offer",
    evidence: "strong",
    goal: "Pay the electricity invoice before disconnect",
    impact: "high",
    matterKey: "pay-electricity-invoice-dec",
    sources: [
      {
        at: "2026-12-01T09:00:00Z",
        channel: "gmail",
        quote: "Your electricity bill is due by Dec 5",
        sourceRef: "msg:gmail|m1",
      },
    ],
    title: "Electricity invoice due Dec 5",
  });

// Regression case ending-asked-on-own-line: a matter closed "probably done" on the very line that raised it, and asked at once.
test("ending-asked-on-own-line: a close needs a newer line, a held matter is asked only on a later look, his word drops Life's marks", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const m = created.matter;
  const [raising] = m.sources;
  if (!raising) {
    throw new Error("expected a source");
  }
  const reread = new Map([
    ["msg:gmail|m1", { text: "Your electricity bill is due by Dec 5" }],
    ["pay_001", { record: "raw" as const }],
  ]);
  const opts = { at: T1, policyHash: POLICY, readInRun: reread };
  const onOwnLine = (ending: "dismissed" | "ending_unconfirmed") =>
    applyResolve(
      m,
      AttentionResolve.parse({ ending, id: m.id, sources: [raising] }),
      opts
    );
  expect(onOwnLine("ending_unconfirmed")).toEqual({
    ok: false,
    reason: "no_newer_evidence",
  });
  const lapsed = onOwnLine("dismissed");
  expect(lapsed.ok && lapsed.matter.state).toBe("dismissed");
  expect(lapsed.ok && lapsed.matter.closedBy).toBe("life");
  expect(lapsed.ok && lapsed.matter.nextCheck).toBeNull();

  // Held on a newer record, `ask` on that same look is ignored; the model's next look is kept.
  const nextLook = "2026-12-03T09:00:00.000Z";
  const held = applyResolve(
    m,
    AttentionResolve.parse({
      ask: true,
      ending: "ending_unconfirmed",
      id: m.id,
      nextCheck: nextLook,
      sources: [{ at: T1, sourceRef: "pay_001" }],
    }),
    opts
  );
  if (!held.ok) {
    throw new Error("expected ok");
  }
  expect(held.matter.state).toBe("ending_unconfirmed");
  expect(held.matter.closedBy).toBe("life");
  expect(held.matter.endingAskedAt).toBeUndefined();
  expect(held.matter.nextCheck).toBe(nextLook);

  // A later look that asks: his word is asked from then on; the close itself stays as it was.
  const asked = applyResolve(
    held.matter,
    AttentionResolve.parse({
      ask: true,
      ending: "ending_unconfirmed",
      id: m.id,
      sources: [{ at: T1, sourceRef: "pay_001" }],
    }),
    { ...opts, at: nextLook }
  );
  if (!asked.ok) {
    throw new Error("expected ok");
  }
  expect(asked.matter.endingAskedAt).toBe(nextLook);
  expect(asked.matter.closedAt).toBe(held.matter.closedAt);
  expect(asked.matter.closingRefs).toEqual(held.matter.closingRefs);
  expect(asked.matter.nextCheck).not.toBeNull();

  // His Done drops Life's marks.
  const his = applyControl(
    asked.matter,
    AttentionControl.parse({ kind: "handled" }),
    { at: "2026-12-04T09:00:00.000Z", policyHash: POLICY }
  );
  expect(his.state).toBe("done");
  expect(his.closedBy).toBeUndefined();
  expect(his.endingAskedAt).toBeUndefined();
  // His Reopen of a held matter drops Life's marks too.
  const reopened = applyControl(
    asked.matter,
    AttentionControl.parse({ kind: "reopen" }),
    { at: "2026-12-04T09:00:00.000Z", policyHash: POLICY }
  );
  expect(reopened.state).toBe("open");
  expect(reopened.closedBy).toBeUndefined();
  expect(reopened.endingAskedAt).toBeUndefined();
  // His word stays: the observer can no longer close or hold it.
  expect(
    applyResolve(
      his,
      AttentionResolve.parse({
        ending: "ending_unconfirmed",
        id: m.id,
        sources: [{ at: T1, sourceRef: "pay_001" }],
      }),
      opts
    )
  ).toEqual({ ok: false, reason: "already_closed" });
});

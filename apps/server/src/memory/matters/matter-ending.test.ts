import { expect, test } from "bun:test";
import { MatterControl } from "../../records/matter-event";
import { MatterResolve, MatterUpsert } from "../../records/matter-version";
import { afterHisControl } from "../../test-data/test-matters";
import { applyResolve, applyUpsert, recheckOf } from "./matter-state";

// How Life ends a matter it watches: a close rests on something newer than what raised it; a matter it holds
// "probably done" is asked about only on a later look; his own word drops Life's marks.

const POLICY = "0123456789abcdef";
const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-01T12:00:00Z";

const baseUpsert = () =>
  MatterUpsert.parse({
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
      MatterResolve.parse({ ending, id: m.id, sources: [raising] }),
      opts
    );
  expect(onOwnLine("ending_unconfirmed")).toEqual({
    ok: false,
    reason: "only_raising_line",
  });
  const lapsed = onOwnLine("dismissed");
  expect(lapsed.ok && lapsed.matter.state).toBe("dismissed");
  expect(lapsed.ok && lapsed.matter.closedBy).toBe("life");
  expect(lapsed.ok && lapsed.matter.nextLook).toBeNull();

  // Held on a newer record, `ask` on that same look is ignored; the model's next look is kept.
  const nextLook = "2026-12-03T09:00:00.000Z";
  const held = applyResolve(
    m,
    MatterResolve.parse({
      ask: true,
      ending: "ending_unconfirmed",
      id: m.id,
      nextLook,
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
  expect(held.matter.nextLook).toBe(nextLook);

  // A later look that asks: his word is asked from then on; the close itself stays as it was.
  const asked = applyResolve(
    held.matter,
    MatterResolve.parse({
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
  expect(asked.matter.nextLook).not.toBeNull();

  // His Done drops Life's marks.
  const his = afterHisControl(
    asked.matter,
    MatterControl.parse({ kind: "handled" }),
    "2026-12-04T09:00:00.000Z"
  );
  expect(his.state).toBe("done");
  expect(his.closedBy).toBeUndefined();
  expect(his.endingAskedAt).toBeUndefined();
  // His Reopen of a held matter drops Life's marks too.
  const reopened = afterHisControl(
    asked.matter,
    MatterControl.parse({ kind: "reopen" }),
    "2026-12-04T09:00:00.000Z"
  );
  expect(reopened.state).toBe("open");
  expect(reopened.closedBy).toBeUndefined();
  expect(reopened.endingAskedAt).toBeUndefined();
  // His word stays: the observer can no longer close or hold it.
  expect(
    applyResolve(
      his,
      MatterResolve.parse({
        ending: "ending_unconfirmed",
        id: m.id,
        sources: [{ at: T1, sourceRef: "pay_001" }],
      }),
      opts
    )
  ).toEqual({ ok: false, reason: "already_closed" });
});

// Regression case done-on-a-line-of-its-day: "gave him the €20" was stamped the instant of the line that raised the
// matter (a day's voice turns share their day), so the old "newer than what raised it" guard refused the close.
test("done-on-a-line-of-its-day: another line of the same instant closes it; the raising line alone never does", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const m = created.matter;
  const raisedAt = m.sources[0]?.at ?? T0;
  const paid = {
    at: raisedAt,
    quote: "I paid the bill.",
    sourceRef: "job_1:7@2026-12-01T09:00:00Z",
  };
  const opts = {
    at: T1,
    policyHash: POLICY,
    readInRun: new Map([
      [paid.sourceRef, { text: "I paid the bill." }],
      ["msg:gmail|m1", { text: "Your electricity bill is due by Dec 5" }],
    ]),
  };
  const done = applyResolve(
    m,
    MatterResolve.parse({ ending: "done", id: m.id, sources: [paid] }),
    opts
  );
  if (!done.ok) {
    throw new Error(JSON.stringify(done));
  }
  expect(done.matter.state).toBe("done");
  expect(done.matter.closingRefs).toEqual([paid.sourceRef]);
  expect(
    applyResolve(
      m,
      MatterResolve.parse({
        ending: "done",
        id: m.id,
        sources: [m.sources[0] ?? paid],
      }),
      opts
    )
  ).toEqual({ ok: false, reason: "only_raising_line" });
});

// Regression case quiet-step-never-looked-at: a matter quiet for months was rechecked only every 90 days, though its
// open step sat on his home asking him.
test("quiet-step-never-looked-at: an open step he owes keeps the recheck within 14 days, however quiet", () => {
  const quiet = {
    at: "2026-12-01T00:00:00Z",
    id: "matter_00000000beef",
    sources: [{ at: "2026-06-01T00:00:00Z", sourceRef: "msg:gmail|old" }],
  };
  const daysOut = (steps: Parameters<typeof recheckOf>[0]["steps"]) =>
    (Date.parse(recheckOf({ ...quiet, steps })) - Date.parse(quiet.at)) /
    86_400_000;
  expect(daysOut([{ kind: "to_do", ref: "obs_1" }])).toBeLessThanOrEqual(14);
  expect(
    daysOut([{ ending: "done", kind: "to_do", ref: "obs_1" }])
  ).toBeLessThanOrEqual(90);
});

import { expect, test } from "bun:test";
import {
  AttentionControl,
  type AttentionMatter,
  AttentionResolve,
  AttentionUpsert,
} from "../records/attention";
import { attentionBookOf } from "./attention-book";
import { markOffered, shouldInterrupt } from "./attention-delivery";
import {
  applyControl,
  applyResolve,
  applyUpsert,
  recheckOf,
  resolveAttentionPeople,
  sourceVersionsOf,
  upsertKeepingOf,
  verifySources,
} from "./attention-state";
import { attentionConfirmedUnitIds, toExtract } from "./extract";
import { ledger, unit, verdict } from "./record-fixtures";
import type { Built } from "./units";

const POLICY = "0123456789abcdef";
const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-01T12:00:00Z";
const T2 = "2026-12-01T14:00:00Z";

const baseUpsert = (
  overrides: Partial<Parameters<typeof AttentionUpsert.parse>[0]> = {}
) =>
  AttentionUpsert.parse({
    areas: ["admin"],
    deadline: "2026-12-05T17:00:00Z",
    delivery: "offer",
    evidence: "strong",
    goal: "Pay the electricity invoice before disconnect",
    impact: "high",
    matterKey: "pay-electricity-invoice-dec",
    people: ["person:p-one"],
    projects: [],
    sources: [
      {
        at: "2026-12-01T09:00:00Z",
        channel: "gmail",
        quote: "Your electricity bill is due by Dec 5",
        sourceRef: "msg:gmail|m1",
      },
    ],
    steps: [{ kind: "to_do", ref: "obs_000000000001" }],
    title: "Electricity invoice due Dec 5",
    ...overrides,
  });

test("delivery gate interrupts only on offer + strong + medium/high, respects snooze, versions, and strictly earlier deadline_advanced", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const m = created.matter;
  // Auto-scheduled nextCheck = deadline - 24h since unnotified and > 15m away.
  expect(m.nextCheck).toBe("2026-12-04T17:00:00.000Z");
  expect(shouldInterrupt(m, new Date(T0))).toBe(true);

  // Private, uncertain, or low impact never interrupt.
  expect(shouldInterrupt({ ...m, delivery: "private" }, new Date(T0))).toBe(
    false
  );
  expect(shouldInterrupt({ ...m, evidence: "uncertain" }, new Date(T0))).toBe(
    false
  );
  expect(shouldInterrupt({ ...m, impact: "low" }, new Date(T0))).toBe(false);

  // After offering, same source versions do not re-interrupt.
  const offered = markOffered(m, T0);
  expect(offered.state).toBe("offered");
  expect(offered.notifiedVersions).toBe(sourceVersionsOf(m.sources));
  expect(shouldInterrupt(offered, new Date(T1))).toBe(false);

  // New source version with materialChange = "none" still does not re-interrupt.
  const sameChange = applyUpsert(
    offered,
    baseUpsert({
      materialChange: "none",
      sources: [
        ...m.sources,
        {
          at: "2026-12-01T11:00:00Z",
          channel: "gmail",
          quote: "Reminder about your electricity bill",
          sourceRef: "msg:gmail|m2",
        },
      ],
    }),
    { at: T1, policyHash: POLICY }
  );
  expect(sameChange.ok).toBe(true);
  if (!sameChange.ok) {
    throw new Error("expected ok");
  }
  expect(shouldInterrupt(sameChange.matter, new Date(T1))).toBe(false);

  // deadline_advanced re-interrupts ONLY when new deadline is strictly earlier than notifiedDeadline.
  const laterDeadline = applyUpsert(
    offered,
    baseUpsert({
      deadline: "2026-12-06T17:00:00Z",
      materialChange: "deadline_advanced",
      sources: [
        {
          at: "2026-12-01T11:00:00Z",
          channel: "gmail",
          quote: "Bill moved to Dec 6",
          sourceRef: "msg:gmail|m3",
        },
      ],
    }),
    { at: T1, policyHash: POLICY }
  );
  expect(
    laterDeadline.ok && shouldInterrupt(laterDeadline.matter, new Date(T1))
  ).toBe(false);

  const earlierDeadline = applyUpsert(
    offered,
    baseUpsert({
      deadline: "2026-12-03T17:00:00Z",
      materialChange: "deadline_advanced",
      sources: [
        {
          at: "2026-12-01T11:00:00Z",
          channel: "gmail",
          quote: "Bill moved earlier to Dec 3",
          sourceRef: "msg:gmail|m4",
        },
      ],
    }),
    { at: T1, policyHash: POLICY }
  );
  expect(
    earlierDeadline.ok && shouldInterrupt(earlierDeadline.matter, new Date(T1))
  ).toBe(true);

  // Snooze blocks until snoozedUntil, then re-interrupts once snooze ends.
  const snoozed = applyControl(
    offered,
    AttentionControl.parse({ kind: "snooze", until: T2 }),
    { at: T1, policyHash: POLICY }
  );
  expect(shouldInterrupt(snoozed, new Date(T1))).toBe(false);
  expect(shouldInterrupt(snoozed, new Date(T2))).toBe(true);
});

test("upsert rejects past deadlines and out-of-horizon nextCheck, and clamps nextCheck", () => {
  const past = applyUpsert(
    undefined,
    baseUpsert({ deadline: "2026-11-30T10:00:00Z" }),
    { at: T0, policyHash: POLICY }
  );
  expect(past).toEqual({ ok: false, reason: "deadline_passed" });

  const tooFar = applyUpsert(
    undefined,
    baseUpsert({ nextCheck: "2027-03-01T10:00:00Z" }),
    { at: T0, policyHash: POLICY }
  );
  expect(tooFar).toEqual({ ok: false, reason: "next_check_out_of_range" });

  // Requested 2m from now gets clamped to minimum 15m.
  const soon = applyUpsert(
    undefined,
    baseUpsert({ nextCheck: "2026-12-01T10:02:00Z" }),
    { at: T0, policyHash: POLICY }
  );
  expect(soon.ok).toBe(true);
  if (soon.ok) {
    expect(soon.matter.nextCheck).toBe("2026-12-01T10:15:00.000Z");
  }
});

test("resolve requires fresh-read verification, enforces two-tier closure, and supports pair-scoped rejection", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const m = created.matter;

  // Missing from readInRun -> rejected.
  const resolvePay = AttentionResolve.parse({
    ending: "done",
    id: m.id,
    sources: [
      {
        at: T1,
        channel: "gmail",
        quote: "Payment of 1200 received thank you",
        sourceRef: "msg:gmail|m_paid",
      },
    ],
  });
  const unverified = applyResolve(m, resolvePay, {
    at: T1,
    policyHash: POLICY,
    readInRun: new Map(),
  });
  expect(unverified).toEqual({
    missing: ["msg:gmail|m_paid"],
    ok: false,
    reason: "unverified_sources",
  });

  // Wrong quote -> rejected by locate().
  const badQuote = applyResolve(m, resolvePay, {
    at: T1,
    policyHash: POLICY,
    readInRun: new Map([
      ["msg:gmail|m_paid", { text: "Unrelated newsletter text here" }],
    ]),
  });
  expect(badQuote.ok).toBe(false);

  // Uncertain evidence with verified structured record -> ending_unconfirmed.
  const uncertain = applyResolve(
    m,
    AttentionResolve.parse({
      ending: "ending_unconfirmed",
      id: m.id,
      sources: [{ at: T1, sourceRef: "pay_001" }],
    }),
    {
      at: T1,
      policyHash: POLICY,
      readInRun: new Map([["pay_001", { verifiedRecord: true }]]),
    }
  );
  expect(uncertain.ok).toBe(true);
  if (!uncertain.ok) {
    throw new Error("expected ok");
  }
  expect(uncertain.matter.state).toBe("ending_unconfirmed");

  // Strong verified quote -> done (no confirmation card needed).
  const closed = applyResolve(m, resolvePay, {
    at: T1,
    policyHash: POLICY,
    readInRun: new Map([
      [
        "msg:gmail|m_paid",
        { text: "Receipt: Payment of 1200 received thank you." },
      ],
    ]),
  });
  expect(closed.ok).toBe(true);
  if (!closed.ok) {
    throw new Error("expected ok");
  }
  expect(closed.matter.state).toBe("done");
  expect(closed.matter.closingRefs).toEqual(["msg:gmail|m_paid"]);

  // Owner rejects that specific closure -> reopens and blocks ONLY (matterId, msg:gmail|m_paid).
  const reopened = applyControl(
    closed.matter,
    AttentionControl.parse({ kind: "reopen" }),
    { at: T2, policyHash: POLICY }
  );
  expect(reopened.state).toBe("open");
  expect(reopened.rejectedClosures).toEqual(["msg:gmail|m_paid"]);

  // Same closing ref is now blocked.
  const retrySame = applyResolve(reopened, resolvePay, {
    at: T2,
    policyHash: POLICY,
    readInRun: new Map([
      [
        "msg:gmail|m_paid",
        { text: "Receipt: Payment of 1200 received thank you." },
      ],
    ]),
  });
  expect(retrySame).toEqual({ ok: false, reason: "closure_rejected" });

  // A genuinely new closing ref still succeeds.
  const newClose = applyResolve(
    reopened,
    AttentionResolve.parse({
      ending: "done",
      id: m.id,
      sources: [{ at: T2, sourceRef: "pay_confirmed_2" }],
    }),
    {
      at: T2,
      policyHash: POLICY,
      readInRun: new Map([["pay_confirmed_2", { verifiedRecord: true }]]),
    }
  );
  expect(newClose.ok && newClose.matter.state).toBe("done");
});

test("safe reopen blocks done/dismissed without strictly newer source and allowed materialChange", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const done = applyControl(
    created.matter,
    AttentionControl.parse({ kind: "handled" }),
    { at: T1, policyHash: POLICY }
  );
  const dismissed = applyControl(
    created.matter,
    AttentionControl.parse({ kind: "dismiss" }),
    { at: T1, policyHash: POLICY }
  );

  // Old source or wrong materialChange -> blocked on done.
  expect(
    applyUpsert(done, baseUpsert({ materialChange: "new_option" }), {
      at: T2,
      policyHash: POLICY,
    })
  ).toEqual({ ok: false, reason: "reopen_blocked" });

  expect(
    applyUpsert(done, baseUpsert({ materialChange: "condition_changed" }), {
      at: T2,
      policyHash: POLICY,
    })
  ).toEqual({ ok: false, reason: "reopen_blocked" });

  // Offset-bearing timestamp earlier in UTC (15:00+07:00 == 08:00Z < 12:00Z) must NOT reopen.
  expect(
    applyUpsert(
      done,
      baseUpsert({
        materialChange: "condition_changed",
        sources: [
          {
            at: "2026-12-01T15:00:00+07:00",
            channel: "gmail",
            quote: "Earlier message in local offset",
            sourceRef: "msg:gmail|m_offset_old",
          },
        ],
      }),
      { at: T2, policyHash: POLICY }
    )
  ).toEqual({ ok: false, reason: "reopen_blocked" });

  // condition_changed + strictly newer source -> reopens done and strips stale step endings.
  const reopenedDone = applyUpsert(
    done,
    baseUpsert({
      materialChange: "condition_changed",
      sources: [
        {
          at: T2,
          channel: "gmail",
          quote: "Payment bounced please retry",
          sourceRef: "msg:gmail|m_bounced",
        },
      ],
      steps: [],
    }),
    { at: T2, policyHash: POLICY }
  );
  expect(reopenedDone.ok && reopenedDone.matter.state).toBe("open");
  expect(
    reopenedDone.ok && reopenedDone.matter.steps[0]?.ending
  ).toBeUndefined();

  // dismissed allows new_option + strictly newer source.
  const reopenedDismissed = applyUpsert(
    dismissed,
    baseUpsert({
      materialChange: "new_option",
      sources: [
        {
          at: T2,
          channel: "gmail",
          quote: "New autopay discount available",
          sourceRef: "msg:gmail|m_opt",
        },
      ],
    }),
    { at: T2, policyHash: POLICY }
  );
  expect(reopenedDismissed.ok && reopenedDismissed.matter.state).toBe("open");
});

test("resolveAttentionPeople folds people dynamically via refOf and verifySources checks structured records", () => {
  const created = applyUpsert(
    undefined,
    baseUpsert({ people: ["person:inf_aaa", "person:p-one"] }),
    { at: T0, policyHash: POLICY }
  );
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const folded = resolveAttentionPeople(created.matter, (ref) =>
    ref === "person:inf_aaa" ? "person:p-one" : ref
  );
  expect(folded.people).toEqual(["person:p-one"]);
  expect(
    verifySources(
      [{ at: T0, sourceRef: "pay_1" }],
      new Map([["pay_1", { verifiedRecord: false }]])
    ).ok
  ).toBe(false);
});

test("links-2-late-answer: an open wait answered months later still resolves cleanly with no day cap", () => {
  const opened = applyUpsert(
    undefined,
    baseUpsert({
      goal: "Receive repayment from Person One",
      matterKey: "late-answer-wait",
      sources: [
        {
          at: "2026-09-08T10:00:00Z",
          channel: "whatsapp",
          quote: "Will send the transfer once it clears",
          sourceRef: "msg:whatsapp|sep8",
        },
      ],
      steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|sep8" }],
    }),
    { at: "2026-09-08T10:00:00Z", policyHash: POLICY }
  );
  if (!opened.ok) {
    throw new Error("expected ok");
  }
  const resolved = applyResolve(
    opened.matter,
    AttentionResolve.parse({
      ending: "done",
      id: opened.matter.id,
      sources: [
        {
          at: "2026-11-13T14:00:00Z",
          channel: "whatsapp",
          quote: "Transfer sent today",
          sourceRef: "msg:whatsapp|nov13",
        },
      ],
    }),
    {
      at: "2026-11-13T14:05:00Z",
      policyHash: POLICY,
      readInRun: new Map([
        ["msg:whatsapp|nov13", { text: "Transfer sent today" }],
      ]),
    }
  );
  expect(resolved.ok).toBe(true);
  if (resolved.ok) {
    expect(resolved.matter.state).toBe("done");
  }
});

test("links-1-made-unneeded: a step made pointless by a later outcome resolves cleanly and stays closed", () => {
  const opened = applyUpsert(
    undefined,
    baseUpsert({
      goal: "Send proof of address for the bank card replacement",
      matterKey: "bank-card-proof",
      sources: [
        {
          at: "2026-11-10T09:00:00Z",
          channel: "whatsapp",
          quote: "Bank needs proof of address for the card",
          sourceRef: "msg:whatsapp|nov10",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|nov10" }],
    }),
    { at: "2026-11-10T09:00:00Z", policyHash: "policy-v1" }
  );
  if (!opened.ok) {
    throw new Error("expected ok");
  }
  expect(opened.matter.policyHash).toBe("policy-v1");
  const resolved = applyResolve(
    opened.matter,
    AttentionResolve.parse({
      ending: "ending_unconfirmed",
      id: opened.matter.id,
      sources: [
        {
          at: "2026-11-16T10:00:00Z",
          channel: "whatsapp",
          quote: "The replacement card arrived today",
          sourceRef: "msg:whatsapp|nov16",
        },
      ],
    }),
    {
      at: "2026-11-16T10:05:00Z",
      policyHash: "policy-v2",
      readInRun: new Map([
        ["msg:whatsapp|nov16", { text: "The replacement card arrived today" }],
      ]),
    }
  );
  expect(resolved.ok).toBe(true);
  if (resolved.ok) {
    expect(resolved.matter.state).toBe("ending_unconfirmed");
    expect(resolved.matter.closingRefs).toEqual(["msg:whatsapp|nov16"]);
  }
});

test("stale-next-step-old-prompt-dormant: a life nextStep updates on refresh, while an owner direction correction wins", () => {
  const opened = applyUpsert(
    undefined,
    baseUpsert({
      nextStep: { kind: "do", text: "Ask for the invoice" },
      sources: [
        {
          at: "2026-10-20T09:00:00Z",
          channel: "whatsapp",
          quote: "Invoice needed",
          sourceRef: "msg:whatsapp|oct20",
        },
      ],
      steps: [{ kind: "to_do", ref: "msg:whatsapp|oct20" }],
    }),
    { at: "2026-10-20T09:00:00Z", policyHash: "policy-v1" }
  );
  if (!opened.ok) {
    throw new Error("expected ok");
  }
  const refreshed = applyUpsert(
    opened.matter,
    baseUpsert({
      id: opened.matter.id,
      nextStep: { kind: "do", text: "Pay the received invoice" },
      sources: [
        {
          at: "2026-10-20T09:00:00Z",
          channel: "whatsapp",
          quote: "Invoice needed",
          sourceRef: "msg:whatsapp|oct20",
        },
      ],
    }),
    { at: "2026-11-12T09:00:00Z", policyHash: "policy-v2" }
  );
  if (!refreshed.ok) {
    throw new Error("expected ok");
  }
  expect(refreshed.matter.nextStep?.text).toBe("Pay the received invoice");
  // An owner-authored direction pin wins over any refreshed life nextStep.
  const book = attentionBookOf(
    [refreshed.matter],
    {
      directions: [
        {
          at: "2026-11-12T10:00:00Z",
          by: "owner",
          matter: refreshed.matter.id,
          nextStep: { kind: "do", text: "Hold until Friday" },
          steps: ["msg:whatsapp|oct20"],
        },
      ],
      episodeOf: new Map(),
      icons: [],
      important: [],
      isMailer: () => false,
      ledger: [],
      observations: [],
      projects: [],
      refOf: (r) => r,
      retired: new Map(),
      todoItems: [],
    },
    "2026-11-13"
  );
  const view = book.find((v) => v.id === refreshed.matter.id);
  expect(view?.nextStep?.by).toBe("owner");
  expect(view?.nextStep?.text).toBe("Hold until Friday");
});

test("attentionConfirmedUnitIds lets low-importance real-time attention arrivals bypass KEEP_AT", () => {
  const U1 = "unit_000000000001";
  const U2 = "unit_000000000002";
  const U3 = "unit_000000000003";
  const chat: Built = {
    messages: [
      {
        at: "2026-10-15T10:00:00Z",
        fromMe: false,
        id: "m-prom-1",
        sender: "person:sam",
        text: "Can you send the invoice?",
      },
    ],
    text: "",
    unit: unit({ date: "2026-10-15", id: U1, source: "whatsapp" }),
  };
  const dismissedChat: Built = {
    messages: [
      {
        at: "2026-10-15T11:00:00Z",
        fromMe: false,
        id: "m-dismissed",
        sender: "person:sam",
        text: "Promo blast",
      },
    ],
    text: "",
    unit: unit({ date: "2026-10-15", id: U2, source: "whatsapp" }),
  };
  const voice: Built = {
    messages: [],
    text: "",
    unit: unit({
      date: "2026-10-15",
      end: "2026-10-15T12:30:00Z",
      id: U3,
      source: "voice",
      start: "2026-10-15T12:00:00Z",
    }),
  };
  const makeMatter = (
    over: Partial<AttentionMatter>,
    upsertOver: Parameters<typeof baseUpsert>[0]
  ): AttentionMatter => {
    const r = applyUpsert(undefined, baseUpsert(upsertOver), {
      at: "2026-10-15T10:00:00Z",
      policyHash: POLICY,
    });
    if (!r.ok) {
      throw new Error("expected ok");
    }
    return { ...r.matter, ...over };
  };
  const matters: AttentionMatter[] = [
    makeMatter(
      { id: "matter_0000000000a1", state: "open" },
      {
        sources: [
          {
            at: "2026-10-15T10:00:00Z",
            channel: "whatsapp",
            quote: "Can you send the invoice?",
            sourceRef: "msg:whatsapp|m-prom-1",
          },
        ],
        steps: [{ kind: "to_do", ref: "msg:whatsapp|m-prom-1" }],
      }
    ),
    makeMatter(
      { id: "matter_0000000000a2", state: "dismissed" },
      {
        sources: [
          {
            at: "2026-10-15T11:00:00Z",
            channel: "whatsapp",
            sourceRef: "msg:whatsapp|m-dismissed",
          },
        ],
        steps: [],
      }
    ),
    makeMatter(
      { id: "matter_0000000000a3", state: "open" },
      {
        sources: [
          {
            at: "2026-10-15T12:15:00Z",
            channel: "voice",
            sourceRef: "job1:3@2026-10-15T12:15:00Z",
          },
        ],
        steps: [],
      }
    ),
  ];
  const confirmed = attentionConfirmedUnitIds(
    [chat, dismissedChat, voice],
    matters
  );
  expect([...confirmed].sort()).toEqual([U1, U3]);
  const verdicts = ledger([
    verdict(chat.unit, { importance: 1 }),
    verdict(dismissedChat.unit, { importance: 1 }),
    verdict(voice.unit, { importance: 1 }),
  ]);
  const plan = toExtract(
    [chat, dismissedChat, voice],
    verdicts,
    new Map(),
    "memory-extract.v1",
    new Map(),
    confirmed
  );
  expect(plan.kept.map((k) => k.b.unit.id).sort()).toEqual([U1, U3]);
});

test("an update keeps every source, person and area the matter holds and adds the new ones (#2052: an arrival joining a folded matter)", () => {
  const cited = Array.from({ length: 8 }, (_, i) => ({
    at: `2026-11-2${i}T09:00:00Z`,
    channel: "whatsapp",
    quote: `Works item ${i}`,
    sourceRef: `msg:whatsapp|works-${i}`,
  }));
  const folded = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!folded.ok) {
    throw new Error("expected ok");
  }
  const arrival = {
    at: "2026-12-01T11:00:00Z",
    channel: "whatsapp",
    quote: "The decking boards arrive Monday",
    sourceRef: "msg:whatsapp|decking",
  };
  const current = { ...folded.matter, sources: cited };
  const joined = applyUpsert(
    current,
    upsertKeepingOf(
      current,
      baseUpsert({
        areas: [],
        people: ["person:decking-supplier"],
        sources: [cited[0], arrival],
      })
    ),
    { at: T1, policyHash: POLICY }
  );
  if (!joined.ok) {
    throw new Error("expected ok");
  }
  expect(joined.matter.sources.map((s) => s.sourceRef)).toEqual([
    ...cited.map((s) => s.sourceRef),
    "msg:whatsapp|decking",
  ]);
  expect(joined.matter.people).toEqual([
    "person:p-one",
    "person:decking-supplier",
  ]);
  expect(joined.matter.areas).toEqual(["admin"]);
});

test("a quiet matter's private recheck backs off: within 14 days, 30 once quiet a month, 90 once quiet three", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const daysAgo = (n: number) =>
    new Date(Date.parse(at) - n * 86_400_000).toISOString();
  const latestOffset = (quietDays: number) =>
    Math.max(
      ...Array.from({ length: 60 }, (_, i) => {
        const next = recheckOf({
          at,
          id: `matter_${String(i).padStart(12, "0")}`,
          sources: [
            { at: daysAgo(quietDays), quote: "q", sourceRef: "msg:x|1" },
          ],
        });
        return (Date.parse(next) - Date.parse(at)) / 86_400_000;
      })
    );
  expect(latestOffset(2)).toBeLessThanOrEqual(14);
  expect(latestOffset(40)).toBeGreaterThan(14);
  expect(latestOffset(40)).toBeLessThanOrEqual(30);
  expect(latestOffset(100)).toBeGreaterThan(30);
  expect(latestOffset(100)).toBeLessThanOrEqual(90);
});

test("a held matter's next look counts from the source that held it, never only the ones before (case held-check-from-new-source)", () => {
  const created = applyUpsert(undefined, baseUpsert(), {
    at: T0,
    policyHash: POLICY,
  });
  if (!created.ok) {
    throw new Error("expected ok");
  }
  const old = "2026-08-01T10:00:00.000Z";
  const offsets = Array.from({ length: 20 }, (_, i) => {
    const m = {
      ...created.matter,
      id: `matter_${String(i).padStart(12, "0")}`,
      sources: created.matter.sources.map((s) => ({ ...s, at: old })),
    };
    const held = applyResolve(
      m,
      AttentionResolve.parse({
        ending: "ending_unconfirmed",
        id: m.id,
        sources: [{ at: T1, sourceRef: "pay_001" }],
      }),
      {
        at: T1,
        policyHash: POLICY,
        readInRun: new Map([["pay_001", { verifiedRecord: true }]]),
      }
    );
    if (!held.ok) {
      throw new Error("expected ok");
    }
    return (
      (Date.parse(held.matter.nextCheck ?? "") - Date.parse(T1)) / 86_400_000
    );
  });
  expect(Math.max(...offsets)).toBeLessThanOrEqual(14);
});

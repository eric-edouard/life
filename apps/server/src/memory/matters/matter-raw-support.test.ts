import { expect, test } from "bun:test";
import { paymentLineOf } from "../../payments/contract";
import { MatterResolve, MatterUpsert } from "../../records/matter-version";
import { type ObserverReaders, observeMatter } from "./matter-observer";
import { withoutLifeQuotes } from "./matter-reread";
import { applyResolve, applyUpsert, upsertKeepingOf } from "./matter-state";
import {
  type FreshRead,
  hasRawSupportOf,
  unsupportedOf,
} from "./matter-support";

// Life's readings (an episode, an appointment, a fact's text) may add context, never be a write's only proof: every
// write rests on at least one raw source (owner's ruling, prompts audit R1).

const POLICY = "0123456789abcdef";
const AT = "2026-12-01T09:00:00Z";
const NOW = new Date("2026-12-02T10:00:00Z");
const EP = "ep_0000000000a1";
const APT = "apt_0000000000a2";
const OBS = "obs_0000000000a3";
const MSG = "msg:gmail|m-raw-1";
const ENTRY = "entry_0000000000a4";

const upsertOf = (
  sources: { at: string; quote?: string; sourceRef: string }[]
) =>
  MatterUpsert.parse({
    delivery: "offer",
    evidence: "strong",
    goal: "Book the boiler service",
    impact: "high",
    matterKey: "boiler-service",
    people: ["person:p-one"],
    sources,
    title: "Book the boiler service",
  });

const readers = (source: ObserverReaders["source"]): ObserverReaders => ({
  appointments: async () => ({
    fresh: {},
    payload: [],
    request: { kind: "appointments" },
    status: "ok",
  }),
  openSteps: async () => new Map(),
  payments: async (req) => ({
    fresh: {},
    payload: [],
    request: req,
    status: "ok",
  }),
  projectSituations: async (ids) => ids.map(() => ""),
  search: async (req) => ({
    fresh: {},
    payload: "",
    request: req,
    status: "ok",
  }),
  source,
  unit: async (req) => ({ fresh: {}, payload: "", request: req, status: "ok" }),
});

test("case derived-sole-proof: a new matter resting only on an episode and an appointment is refused", async () => {
  const derived: Record<string, FreshRead> = {
    [APT]: { record: "derived" },
    [EP]: { record: "derived", summary: "Boiler man came. Agreed a service." },
  };
  const res = await observeMatter(
    { items: [], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          resolves: [],
          upserts: [
            upsertOf([
              { at: AT, sourceRef: EP },
              { at: AT, sourceRef: APT },
            ]),
          ],
        }),
      now: NOW,
      readers: readers(async ({ sourceRef }) => derived[sourceRef]),
    }
  );
  expect(res.applied).toEqual([]);
  expect(res.rejected.map((r) => r.reason)).toEqual(["derived_only"]);
});

test("case summary-quote-not-raw: a quote found only in Life's summary proves the read, never raw support", () => {
  const readInRun = new Map<string, FreshRead>([
    [OBS, { summary: "Promised to book the boiler", text: "I'll sort it." }],
  ]);
  const sources = [
    { at: AT, quote: "Promised to book the boiler", sourceRef: OBS },
  ];
  expect(hasRawSupportOf(sources, readInRun)).toBe(false);
  const kept = withoutLifeQuotes(
    { resolves: [], upserts: [upsertOf(sources)] },
    readInRun
  );
  expect(hasRawSupportOf(kept.upserts[0]?.sources ?? [], readInRun)).toBe(
    false
  );
  // The person's own line, quoted, is raw.
  expect(
    hasRawSupportOf(
      [{ at: AT, quote: "I'll sort it.", sourceRef: OBS }],
      readInRun
    )
  ).toBe(true);
});

test("case payment-sole-support-kept: a payment read by its id alone closes a matter, its line its words", () => {
  const made = applyUpsert(undefined, upsertOf([{ at: AT, sourceRef: MSG }]), {
    at: AT,
    policyHash: POLICY,
  });
  if (!made.ok) {
    throw new Error("expected a matter");
  }
  const closed = applyResolve(
    made.matter,
    MatterResolve.parse({
      ending: "done",
      id: made.matter.id,
      sources: [{ at: "2026-12-01T12:00:00Z", sourceRef: "pay_b1" }],
    }),
    {
      at: "2026-12-01T12:00:00Z",
      policyHash: POLICY,
      readInRun: new Map([["pay_b1", { record: "raw" as const }]]),
    }
  );
  expect(closed.ok).toBe(true);
  expect(
    paymentLineOf({
      amount: -120,
      category: null,
      currency: "EUR",
      date: "2026-12-01",
      eur: -120,
      id: "pay_b1",
      merchant: "Boiler Co",
      note: null,
      paidAt: null,
      spending: true,
    })
  ).toBe("2026-12-01 Boiler Co -120 EUR");
});

test("case todo-key-raw: a to-do item's key, kept as stored, is his own record; a matter id is not", () => {
  const none = new Map<string, FreshRead>();
  expect(hasRawSupportOf([{ at: AT, sourceRef: ENTRY }], none)).toBe(true);
  expect(
    hasRawSupportOf([{ at: AT, sourceRef: "matter_0000000000a5" }], none)
  ).toBe(false);
  expect(
    hasRawSupportOf([{ at: AT, sourceRef: `${ENTRY}/thread` }], none)
  ).toBe(false);
});

test("case sweep-update-on-stored-raw: an update citing an episode keeps its matter's stored raw source", () => {
  const made = applyUpsert(
    undefined,
    upsertOf([{ at: AT, quote: "Can you come Friday?", sourceRef: MSG }]),
    {
      at: AT,
      policyHash: POLICY,
    }
  );
  if (!made.ok) {
    throw new Error("expected a matter");
  }
  const readInRun = new Map<string, FreshRead>([
    [EP, { record: "derived", summary: "Boiler visit set." }],
  ]);
  const update = upsertKeepingOf(
    made.matter,
    upsertOf([{ at: AT, sourceRef: EP }])
  );
  expect(hasRawSupportOf(update.sources, readInRun)).toBe(true);
  // A matter only ever told by Life's own readings has none.
  expect(
    hasRawSupportOf(
      [
        { at: AT, sourceRef: OBS },
        { at: AT, sourceRef: EP },
      ],
      readInRun
    )
  ).toBe(false);
});

test("case number-not-in-source: a long number its sources don't hold is refused; a stated one, a short count or a separated one passes", () => {
  const readInRun = new Map<string, FreshRead>([
    [MSG, { text: "The boiler service is 1 250 EUR, can you come in 3 days?" }],
  ]);
  const sources = [
    { at: AT, quote: "can you come in 3 days?", sourceRef: MSG },
  ];
  const write = (title: string, existing?: { title: string }) => ({
    at: AT,
    ...(existing && {
      existing: { ...upsertOf(sources), ...existing },
    }),
    upsert: { ...upsertOf(sources), title },
  });
  expect(
    unsupportedOf(
      sources,
      readInRun,
      write("Pay the boiler service, ref 48213")
    )
  ).toEqual({ numbers: ["48213"], reason: "number_not_in_source" });
  expect(
    unsupportedOf(sources, readInRun, write("Pay 1250 EUR within 3 days"))
  ).toBeUndefined();
  expect(
    unsupportedOf(
      sources,
      readInRun,
      write("Pay ref 48213", { title: "Boiler ref 48213" })
    )
  ).toBeUndefined();
  // The write's own year is no claim.
  expect(
    unsupportedOf(sources, readInRun, write("Boiler service 2026"))
  ).toBeUndefined();
});

test("case reply-owed-1-question-unanswered: a reply owed names only a chat one of its sources came from, never a model's guess", () => {
  const readInRun = new Map<string, FreshRead>([
    [
      MSG,
      { chat: "!room-a:beeper.local", text: "What do you think of my idea?" },
    ],
  ]);
  const sources = [
    { at: AT, quote: "What do you think of my idea?", sourceRef: MSG },
  ];
  const owed = (chat: string) => ({
    at: AT,
    upsert: {
      ...upsertOf(sources),
      wait: {
        ends: true,
        events: [{ chat, from_me: true }],
        expects: "Ozren answers",
      },
    },
  });
  expect(
    unsupportedOf(sources, readInRun, owed("!room-a:beeper.local"))
  ).toBeUndefined();
  expect(
    unsupportedOf(sources, readInRun, owed("!room-b:beeper.local"))
  ).toEqual({ reason: "reply_chat_not_in_source" });
});

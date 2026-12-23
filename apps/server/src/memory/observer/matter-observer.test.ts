import { expect, test } from "bun:test";

import { isObject } from "../../core/settings";
import { matterNowFixture } from "../../test-data/test-matters";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { MATTER_OBSERVER_PROMPT, observeMatter } from "./matter-observer";
import { ObserverAction } from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";

const HEX16 = /^[0-9a-f]{16}$/;

const NOW = new Date("2026-12-02T10:00:00Z");
const AT = NOW.toISOString();

const stubReaders = (over: Partial<ObserverReaders> = {}): ObserverReaders => ({
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: (req) => Promise.resolve(unavailable(req)),
  ...over,
});

const item = (over: Partial<MatterBatchItem> = {}): MatterBatchItem => ({
  at: "2026-12-02T09:00:00Z",
  channel: "whatsapp",
  chat: "33600000001@s.whatsapp.net",
  people: ["person:p-one"],
  ref: "msg:whatsapp|m1",
  text: "09:00 P One: Can you pay invoice 42819 (250 EUR) by Friday?",
  ...over,
});

test("observer-pays: the observer's `pays: true` on a next step is kept; anything else is dropped, never a failed parse", () => {
  const open = (pays: unknown) =>
    ObserverAction.parse({
      action: "open",
      evidence: "strong",
      goal: "Facture 42819 réglée",
      impact: "medium",
      matterKey: "invoice-42819",
      nextStep: { kind: "do", pays, text: "Payer la facture 42819" },
      sources: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "whatsapp",
          quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
          ref: "msg:whatsapp|m1",
        },
      ],
      title: "Payer la facture 42819",
    }) as { nextStep?: { pays?: true } };
  expect(open(true).nextStep?.pays).toBe(true);
  expect(open(false).nextStep?.pays).toBeUndefined();
});

test("observer-wait-by-step-word: a wait named by a step's word is read as one, never a refused answer", () => {
  expect(
    ObserverAction.parse({
      action: "revise",
      id: "matter_0123456789ab",
      nextStep: {
        kind: "waiting_on_someone",
        text: "Wait for P One's answer",
        waitsOn: "person:p-one",
      },
      sources: [{ at: "2026-12-02T09:00:00Z", ref: "msg:whatsapp|m1" }],
    })
  ).toMatchObject({ nextStep: { kind: "wait_event" } });
});

test("observer-writes-events, observer-null-waits-on, observer-steps-owed-only, reply-owed-admission & benefit/delayCost round-trip", async () => {
  // observer-null-waits-on: `waitsOn: null` on a `do` nextStep parses cleanly.
  expect(
    ObserverAction.safeParse({
      action: "open",
      evidence: "strong",
      goal: "Pay invoice 42819",
      impact: "medium",
      matterKey: "invoice-42819",
      nextStep: { kind: "do", text: "Pay invoice 42819", waitsOn: null },
      sources: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "whatsapp",
          quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
          ref: "msg:whatsapp|m1",
        },
      ],
      title: "Pay invoice 42819",
    }).success
  ).toBe(true);

  const res = await observeMatter(
    { items: [item()], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              benefit: "Avoid late fee",
              delayCost: "50 EUR penalty",
              delivery: "offer",
              evidence: "strong",
              goal: "Pay invoice 42819",
              impact: "high",
              matterKey: "invoice-42819",
              nextStep: {
                kind: "do",
                text: "Pay invoice 42819",
                waitsOn: null,
              },
              people: ["person:p-one"],
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  channel: "whatsapp",
                  quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
                  ref: "msg:whatsapp|m1",
                },
              ],
              steps: [
                {
                  kind: "to_do",
                  ref: "msg:whatsapp|m1",
                  text: "Pay invoice 42819",
                },
                {
                  kind: "waiting_on_someone",
                  ref: "msg:whatsapp|m1",
                  text: "P One confirms receipt",
                },
              ],
              title: "Pay invoice 42819",
              watch: {
                ends: false,
                expects: "P One confirms invoice 42819 is paid",
                triggers: [
                  {
                    chat: "33600000001@s.whatsapp.net",
                    from_me: true,
                  },
                ],
              },
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(res.rejected).toStrictEqual([]);
  expect(res.applied).toHaveLength(1);
  expect(res.events.map((e) => e.kind)).toContain("opened");
  expect(res.events.map((e) => e.kind)).toContain("watch");
  // observer-steps-owed-only: `to_do` owes owner, `waiting_on_someone` owes life.
  const stepEvents = res.events.filter((e) => e.kind === "step");
  expect(stepEvents.map((e) => e.owes)).toStrictEqual(["owner", "life"]);
  // benefit & delayCost live in roundNotes only, never stored on MatterEvent.
  const [opened] = res.applied;
  expect(res.roundNotes.get(opened?.id ?? "")).toStrictEqual({
    benefit: "Avoid late fee",
    delayCost: "50 EUR penalty",
  });
  expect(JSON.stringify(res.events)).not.toContain("Avoid late fee");
  // reply-owed-admission: invented chat in from_me watch is rejected.
  const badChat = await observeMatter(
    { items: [item()], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              evidence: "strong",
              goal: "Reply to P One",
              impact: "medium",
              matterKey: "reply-p-one",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "Can you pay invoice 42819",
                  ref: "msg:whatsapp|m1",
                },
              ],
              title: "Reply to P One",
              watch: {
                ends: false,
                expects: "Reply sent",
                triggers: [{ chat: "invented@chat", from_me: true }],
              },
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(badChat.rejected[0]?.reason).toBe("reply_chat_not_in_source");
});

test("observer-cites-a-unit, observer-cites-what-it-searched, attention-closure-on-stored-text, closing Look 1 vs Look 2", async () => {
  const existing = matterNowFixture({
    at: "2026-12-01T10:00:00Z",
    goal: "Pay invoice 42819",
    id: "matter_0000000000a1",
    matterKey: "invoice-42819",
    primary: {
      at: "2026-12-01T09:00:00Z",
      quote: "Please pay invoice 42819",
      ref: "msg:whatsapp|m1",
    },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
    title: "Invoice 42819",
  });

  // attention-closure-on-stored-text: unread closure ref is rejected; closing on raising line alone is rejected.
  const unverified = await observeMatter(
    { items: [], matters: [existing] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "close",
              ending: "done",
              id: existing.id,
              refs: [
                {
                  at: AT,
                  quote: "Paid invoice 42819",
                  ref: "msg:gmail|never-read",
                },
              ],
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(unverified.rejected[0]?.reason).toBe("unverified_sources");

  // observer-cites-what-it-searched: citing a ref found via search triggers `readers.source` reread and closes cleanly.
  let rereadCalled = 0;
  const closed = await observeMatter(
    { items: [], matters: [existing] },
    {
      ask: (_payload, round) =>
        Promise.resolve(
          round === 1
            ? { need: [{ kind: "search", query: "invoice 42819" }] }
            : {
                actions: [
                  {
                    action: "close",
                    ending: "done",
                    id: existing.id,
                    refs: [
                      {
                        at: "2026-12-02T09:30:00Z",
                        quote: "Payment received for invoice 42819",
                        ref: "msg:gmail|receipt-42819",
                      },
                    ],
                  },
                ],
              }
        ),
      now: NOW,
      readers: stubReaders({
        search: (req) =>
          Promise.resolve({
            fresh: {},
            payload:
              "msg:gmail|receipt-42819: Payment received for invoice 42819",
            request: req,
            status: "ok",
          }),
        source: ({ ref }) => {
          rereadCalled += 1;
          return Promise.resolve(
            ref === "msg:gmail|receipt-42819"
              ? { text: "Payment received for invoice 42819." }
              : undefined
          );
        },
      }),
    }
  );
  expect(rereadCalled).toBe(1);
  expect(closed.rejected).toStrictEqual([]);
  expect(closed.applied[0]?.lifecycle).toBe("closed");

  // observer-cites-a-unit: citing a unit rewrites to its matching line ref.
  const fromUnit = await observeMatter(
    { items: [], matters: [existing] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "closing",
              ask: true,
              id: existing.id,
              refs: [
                {
                  at: "2026-12-02T09:40:00Z",
                  quote: "I sent the transfer",
                  ref: "unit_0000000000ab",
                },
              ],
            },
          ],
        }),
      now: NOW,
      readers: stubReaders({
        unit: (req) =>
          Promise.resolve({
            fresh: {
              "msg:whatsapp|m9": { text: "I sent the transfer today." },
            },
            payload: {
              refs: ["msg:whatsapp|m9"],
              text: "I sent the transfer today.",
            },
            request: req,
            status: "ok",
          }),
      }),
    }
  );
  expect(fromUnit.rejected).toStrictEqual([]);
  expect(fromUnit.applied[0]?.lifecycle).toBe("closing");
  expect(fromUnit.applied[0]?.closingAskedAt).toBe(AT);
  expect(fromUnit.applied[0]?.closingRefs?.[0]?.ref).toBe("msg:whatsapp|m9");
});

test("observer-quote-across-turns: a quote copied from joined turns is kept under each turn that holds it, a short answer with its long question; words never said near it are refused", async () => {
  const existing = matterNowFixture({
    at: "2026-12-01T10:00:00Z",
    goal: "The oven repair is paid and its receipt has come",
    id: "matter_0000000000a1",
    matterKey: "oven",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|m1" },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
    title: "Oven repair",
  });
  const turn = (n: number) =>
    `00000000-0000-4000-8000-000000000001:${n}@2026-12-02T09:00:0${n}.000Z`;
  const said = [
    "Is the oven repair paid yet, or are they still waiting for the transfer?",
    "Yes, I",
    "gave him the money already.",
    "And the receipt?",
  ];
  const turns = said.map((text, n) => ({
    at: `2026-12-02T09:00:0${n}.000Z`,
    ref: turn(n),
    text,
  }));
  const look = (...cited: [n: number, quote: string][]) =>
    observeMatter(
      { items: [], matters: [existing] },
      {
        ask: () =>
          Promise.resolve({
            actions: [
              {
                action: "close",
                ending: "done",
                id: existing.id,
                refs: cited.map(([n, quote]) => ({
                  at: AT,
                  channel: "voice",
                  quote,
                  ref: turn(n),
                })),
              },
            ],
          }),
        now: NOW,
        readers: stubReaders({
          source: ({ ref }) =>
            Promise.resolve(turns.find((l) => l.ref === ref)),
          turnsNear: () => Promise.resolve(turns),
        }),
      }
    );
  const cases: [
    cited: [n: number, quote: string][],
    kept: [n: number, words: string][],
  ][] = [
    [
      [[0, "gave him the money already."]],
      [[2, "gave him the money already."]],
    ],
    [
      [[0, "Yes, I gave him the money already."]],
      [
        [1, "Yes, I"],
        [2, "gave him the money already."],
      ],
    ],
    [
      [
        [
          0,
          "still waiting for the transfer? / Sam (Me): Yes, I / gave him the money",
        ],
      ],
      [
        [0, "still waiting for the transfer?"],
        [1, "Yes, I"],
        [2, "gave him the money"],
      ],
    ],
    // Each cited one turn too early: neither turn is lost to the other's ref.
    [
      [
        [1, "gave him the money already."],
        [2, "And the receipt?"],
      ],
      [
        [2, "gave him the money already."],
        [3, "And the receipt?"],
      ],
    ],
  ];
  for (const [cited, kept] of cases) {
    const res = await look(...cited);
    expect(res.rejected).toStrictEqual([]);
    const [event] = res.events;
    expect(event?.kind === "closed" ? event.refs : []).toMatchObject(
      kept.map(([n, words]) => ({
        at: turns[n]?.at,
        quote: words,
        ref: turn(n),
      }))
    );
  }
  // Invented words are refused, alone and beside a true quote.
  for (const beside of [[], [[2, "gave him the money"]]] as [
    n: number,
    quote: string,
  ][][]) {
    const res = await look([0, "I paid him by card"], ...beside);
    expect(res.events).toStrictEqual([]);
    expect(res.rejected[0]?.reason).toBe("unverified_sources");
  }
});

test("observer-namesake-relative: the observer's prompt keeps the namesake-relative rule", async () => {
  const prompt = await Bun.file(
    `${import.meta.dir}/../../../../../prompts/${MATTER_OBSERVER_PROMPT}.md`
  ).text();
  expect(prompt).toContain("Others may share {{owner}}'s first name");
  expect(prompt).toContain(
    "give them a family tie to {{owner}} only when a source states it"
  );
});

test("derived-sole-proof, number-not-in-source, payment-sole-support-kept, summary-quote-not-raw, todo-key-raw & upsert-policy-hash-unchanged", async () => {
  // number-not-in-source: inventing a long number not in sources is rejected.
  const badNum = await observeMatter(
    { items: [item({ text: "Pay the electricity bill soon." })], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              evidence: "strong",
              goal: "Pay invoice 99887766",
              impact: "medium",
              matterKey: "electric-bill",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "Pay the electricity bill soon.",
                  ref: "msg:whatsapp|m1",
                },
              ],
              title: "Pay invoice 99887766",
              watch: {
                ends: false,
                expects: "Receipt",
                triggers: [{ person: "person:p-one" }],
              },
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(badNum.rejected[0]?.reason).toBe("number_not_in_source");

  // derived-sole-proof & summary-quote-not-raw: an episode summary alone is rejected as derived_only.
  const derivedOnly = await observeMatter(
    { items: [], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              evidence: "strong",
              goal: "Follow up on boiler",
              impact: "medium",
              matterKey: "boiler",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "Boiler episode summary",
                  ref: "ep_000000000001",
                },
              ],
              title: "Boiler",
              watch: {
                ends: false,
                expects: "Plumber reply",
                triggers: [{ person: "person:p-one" }],
              },
            },
          ],
        }),
      now: NOW,
      readers: stubReaders({
        source: () =>
          Promise.resolve({
            record: "derived",
            summary: "Boiler episode summary",
          }),
      }),
    }
  );
  expect(derivedOnly.rejected[0]?.reason).toBe("derived_only");

  // payment-sole-support-kept & todo-key-raw: payment record and todo key are valid raw support without quotes.
  const payOpen = await observeMatter(
    { items: [], matters: [] },
    {
      ask: (_p, round) =>
        Promise.resolve(
          round === 1
            ? { need: [{ kind: "payments", query: "Power Co" }] }
            : {
                actions: [
                  {
                    action: "open",
                    evidence: "strong",
                    goal: "Check Power Co double charge",
                    impact: "medium",
                    matterKey: "power-co-double",
                    sources: [{ at: "2026-12-02T08:00:00Z", ref: "pay_001" }],
                    title: "Power Co double charge",
                    watch: {
                      ends: false,
                      expects: "Refund",
                      triggers: [{ person: "person:p-one" }],
                    },
                  },
                ],
              }
        ),
      now: NOW,
      readers: stubReaders({
        payments: (req) =>
          Promise.resolve({
            fresh: { pay_001: { record: "raw", text: "Power Co 84 EUR" } },
            payload: [{ id: "pay_001", merchant: "Power Co" }],
            request: req,
            status: "ok",
          }),
      }),
    }
  );
  expect(payOpen.rejected).toStrictEqual([]);
  expect(payOpen.applied[0]?.policyHash).toMatch(HEX16);
  // upsert-policy-hash-unchanged & todo-key-raw: revising with a todo key keeps policyHash stable.
  const revised = await observeMatter(
    {
      items: [
        item({
          channel: "todo",
          ref: "entry_000000000001",
          text: "Call Power Co",
        }),
      ],
      matters: payOpen.applied,
    },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "revise",
              id: payOpen.applied[0]?.id,
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "Call Power Co",
                  ref: "entry_000000000001",
                },
              ],
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(revised.rejected).toStrictEqual([]);
  expect(revised.applied[0]?.policyHash).toBe(payOpen.applied[0]?.policyHash);
});

// Regression case: links-1-made-unneeded
test("links-1-made-unneeded: a step made pointless by a later outcome resolves cleanly and stays closed", async () => {
  const opened = await observeMatter(
    {
      items: [
        item({
          at: "2026-11-10T09:00:00Z",
          ref: "msg:whatsapp|nov10",
          text: "Bank needs proof of address for the card",
        }),
      ],
      matters: [],
    },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              evidence: "strong",
              goal: "Send proof of address for the bank card replacement",
              impact: "medium",
              matterKey: "bank-card-proof",
              sources: [
                {
                  at: "2026-11-10T09:00:00Z",
                  channel: "whatsapp",
                  quote: "Bank needs proof of address for the card",
                  ref: "msg:whatsapp|nov10",
                },
              ],
              steps: [{ kind: "to_do", ref: "msg:whatsapp|nov10" }],
              title: "Send proof of address",
            },
          ],
        }),
      now: new Date("2026-11-10T09:05:00Z"),
      readers: stubReaders(),
    }
  );
  const [m] = opened.applied;
  expect(m?.lifecycle).toBe("open");
  const closed = await observeMatter(
    {
      items: [
        item({
          at: "2026-11-16T10:00:00Z",
          ref: "msg:whatsapp|nov16",
          text: "The replacement card arrived today",
        }),
      ],
      matters: m ? [m] : [],
    },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "close",
              ending: "dropped",
              id: m?.id,
              refs: [
                {
                  at: "2026-11-16T10:00:00Z",
                  channel: "whatsapp",
                  quote: "The replacement card arrived today",
                  ref: "msg:whatsapp|nov16",
                },
              ],
            },
          ],
        }),
      now: new Date("2026-11-16T10:05:00Z"),
      readers: stubReaders(),
    }
  );
  expect(closed.rejected).toStrictEqual([]);
  expect(closed.applied[0]?.lifecycle).toBe("closed");
  expect(closed.applied[0]?.closed?.ending).toBe("dropped");
});

test("matter-title-no-answer-word: observer open action with an answer word as title or goal is rejected", async () => {
  const res = await observeMatter(
    {
      items: [
        item({
          at: "2026-12-02T09:00:00Z",
          ref: "msg:whatsapp|yes1",
          text: "09:00 P One: Yes, please track the delivery",
        }),
      ],
      matters: [],
    },
    {
      ask: () =>
        Promise.resolve({
          actions: [
            {
              action: "open",
              evidence: "strong",
              goal: "Track the delivery",
              impact: "medium",
              matterKey: "yes-confirm",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  channel: "whatsapp",
                  quote: "Yes, please track the delivery",
                  ref: "msg:whatsapp|yes1",
                },
              ],
              steps: [{ kind: "to_do", ref: "msg:whatsapp|yes1" }],
              title: "Yes",
            },
          ],
        }),
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(res.applied).toStrictEqual([]);
  expect(res.rejected[0]?.reason).toBe("answer_word_title");
});

test("voice arrivals keep commitments and can recover every older source by Matter id", async () => {
  const matters = Array.from({ length: 20 }, (_, i) => {
    const sources = Array.from({ length: 1 + ((i + 4) % 6) }, (_, j) => ({
      at: `2026-12-01T0${j}:00:00Z`,
      channel: "whatsapp",
      quote: `Invoice ${i}, update ${j}. Please check the delivery address and confirm the revised amount before sending the signed order to the warehouse.`,
      ref: `msg:whatsapp|invoice-${i}-${j}`,
    }));
    const primary = sources[0];
    if (primary === undefined) {
      throw new Error("fixture source missing");
    }
    return {
      ...matterNowFixture({
        at: AT,
        feedback: i === 6 ? "not_useful" : undefined,
        goal: `Pay invoice ${i}`,
        id: `matter_${String(i).padStart(12, "0")}`,
        matterKey: `account-${i}`,
        people: ["person:p-one"],
        primary,
        steps: [
          { kind: "promise", ref: primary.ref, text: "Confirm delivery" },
        ],
        title: `Invoice ${i}`,
      }),
      deadline: "2026-12-05T12:00:00Z",
      sources,
    };
  });
  const first = matters[0];
  const target = matters[1];
  if (first === undefined || target === undefined) {
    throw new Error("fixture matters missing");
  }
  const voice = Array.from({ length: 12 }, (_, i) => ({
    at: "2026-12-02T09:00:00Z",
    channel: "voice",
    people: ["person:p-one"],
    ref: `job:${i}@2026-12-02T09:00:00Z`,
    text: `Check the invoice and confirm delivery for order ${i}.`,
    unitId: first.primary.ref,
  }));
  const rounds: unknown[] = [];
  const result = await observeMatter(
    { items: voice, matters },
    {
      ask: (payload, round) => {
        rounds.push(payload);
        return Promise.resolve(
          round === 1
            ? { need: [{ kind: "matter", query: target.id }] }
            : { actions: [] }
        );
      },
      instructions: "Check delivery dates.",
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(result.rounds).toBe(2);
  const matterSix = matters[6];
  if (matterSix === undefined) {
    throw new Error("fixture matter 6 missing");
  }
  const firstRound = rounds[0];
  expect(firstRound).toBeDefined();
  const matterInRound = (id: string): Record<string, unknown> => {
    if (!isObject(firstRound) || !Array.isArray(firstRound.matters)) {
      throw new Error("round payload missing matters");
    }
    let hit: Record<string, unknown> | undefined;
    for (const entry of firstRound.matters) {
      if (isObject(entry) && entry.id === id) {
        hit = entry;
        break;
      }
    }
    expect(hit).toBeDefined();
    if (hit === undefined) {
      throw new Error("matter not found");
    }
    return hit;
  };
  expect(firstRound).toMatchObject({
    instructions: "Check delivery dates.",
    items: voice,
  });
  expect(matterInRound(first.id)).toMatchObject({
    id: first.id,
    sources: first.sources,
  });
  expect(matterInRound(matterSix.id)).toMatchObject({
    feedback: "not_useful",
    sources: matterSix.sources,
  });
  expect(matterInRound(target.id)).toMatchObject({
    deadline: target.deadline,
    id: target.id,
    olderSourceRefs: target.sources.slice(1, -1).map((s) => s.ref),
    sources: [target.primary, target.sources.at(-1)],
    steps: [{ kind: "promise", text: "Confirm delivery" }],
  });
  expect(rounds[1]).toMatchObject({
    reads: [{ payload: [{ id: target.id, sources: target.sources }] }],
    readsRemaining: 11,
  });
  expect(result.readInRun.has(target.primary.ref)).toBe(false);
});

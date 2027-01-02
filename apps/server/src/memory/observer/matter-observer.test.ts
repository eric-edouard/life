import { expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";

import { isObject } from "../../core/json";
import { appendJsonl } from "../../core/jsonl";
import { LearnedSkillEvent } from "../../records/learned-skill";
import { madeBy } from "../../test-data/record-fixtures";
import { matterNowFixture } from "../../test-data/test-matters";
import type { MatterBatchItem } from "../matters/matter-candidates";
import {
  readSkillSelections,
  skillContextOf,
  workerSkillLines,
} from "../reads/skill-guidance";
import { LEARNED_SKILLS, SKILL_SELECTIONS } from "../store/memory-paths";
import { MATTER_OBSERVER_PROMPT, observeMatter } from "./matter-observer";
import { ObserverAction } from "./matter-observer-action-parts";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";

const HEX16 = /^[0-9a-f]{16}$/;

const NOW = new Date("2026-12-02T10:00:00Z");
const AT = NOW.toISOString();
const RULE = "ins_0123456789ab";
const UNSHOWN = "ins_ba9876543210";
/** His standing instructions as a run shows them; the words of one mention an id that is no line of its own. */
const SHOWN_RULE = `P Owner's standing instructions, newest first.\n- [${RULE}, 2026-12-01] Scope: P One. Start on what P One asks (was ${UNSHOWN}).`;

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
  const open = (pays: unknown) => {
    const parsed = ObserverAction.parse({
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
    });
    if (parsed.action !== "open") {
      throw new Error(`expected open action, got ${parsed.action}`);
    }
    return parsed;
  };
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
    followedFor: "money",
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

test("followed-for-stored: an open keeps its reason, opens unjudged without one, and opens nothing for `none` or `asked`", async () => {
  const open = (over: object) => ({
    action: "open",
    evidence: "strong",
    goal: "Pay invoice 42819",
    impact: "medium",
    matterKey: "invoice-42819",
    sources: [
      {
        at: "2026-12-02T09:00:00Z",
        channel: "whatsapp",
        quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
        ref: "msg:whatsapp|m1",
      },
    ],
    steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
    title: "Pay invoice 42819",
    ...over,
  });
  const opened = async (over: object) =>
    (
      await observeMatter(
        { items: [item()], matters: [] },
        {
          ask: () => Promise.resolve({ actions: [open(over)] }),
          now: NOW,
          readers: stubReaders(),
        }
      )
    ).applied;
  expect((await opened({ followedFor: "money" }))[0]?.followedFor).toBe(
    "money"
  );
  const unjudged = await opened({});
  expect(unjudged).toHaveLength(1);
  expect(unjudged[0]?.followedFor).toBeUndefined();
  expect(await opened({ followedFor: "none" })).toEqual([]);
  expect(await opened({ followedFor: "asked" })).toEqual([]);
});

test("followed-for-never-lowered & todo-note-read-before-close: a revise keeps one of the four with the rest of its reading, and a to-do step shows its own note", async () => {
  const ITEM = "entry_000000000b01";
  const matter = matterNowFixture({
    at: "2026-12-01T09:00:00Z",
    followedFor: "promise",
    goal: "The shelf is fixed",
    id: "matter_000000000b01",
    origin: "inferred",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|b1" },
    steps: [{ kind: "todo_item", ref: ITEM }],
  });
  const shown: unknown[] = [];
  const res = await observeMatter(
    {
      items: [item({ ref: "msg:whatsapp|b2", text: "The brackets came" })],
      matters: [matter],
    },
    {
      ask: (payload) => {
        shown.push(payload);
        return Promise.resolve({
          actions: [
            {
              action: "revise",
              followedFor: "none",
              id: matter.id,
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  channel: "whatsapp",
                  quote: "The brackets came",
                  ref: "msg:whatsapp|b2",
                },
              ],
              title: "Fix the shelf with the new brackets",
            },
          ],
        });
      },
      now: NOW,
      readers: stubReaders({
        todoNotes: () =>
          Promise.resolve(new Map([[ITEM, "Hang it on the kitchen wall"]])),
      }),
    }
  );
  expect(res.rejected).toStrictEqual([]);
  expect(res.applied[0]).toMatchObject({
    followedFor: "promise",
    title: "Fix the shelf with the new brackets",
  });
  expect(JSON.stringify(shown)).toContain("Hang it on the kitchen wall");
});

test("arrivals-never-judge-optional: `none` on a matter not judged is ignored with an arrival, kept from a look at the matter itself", async () => {
  const matter = matterNowFixture({
    at: "2026-12-01T09:00:00Z",
    goal: "The shelf is fixed",
    id: "matter_000000000b02",
    origin: "inferred",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|b3" },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|b3" }],
  });
  const judgedWith = async (
    items: MatterBatchItem[],
    followedFor = "none",
    cited = { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|b3" }
  ) => {
    const instruction = followedFor === "instruction" ? RULE : undefined;
    const res = await observeMatter(
      { items, matters: [matter] },
      {
        ask: () =>
          Promise.resolve({
            actions: [
              {
                action: "revise",
                followedFor,
                id: matter.id,
                instruction,
                sources: [cited],
                title: "Fix the shelf",
              },
            ],
          }),
        instructions: SHOWN_RULE,
        now: NOW,
        readers: stubReaders({
          source: () => Promise.resolve({ text: "The shelf is loose" }),
        }),
      }
    );
    expect(res.applied[0]?.title).toBe("Fix the shelf");
    return res.applied[0]?.followedFor;
  };
  expect(await judgedWith([item()])).toBeUndefined();
  expect(await judgedWith([])).toBe("none");

  // `instruction` lifts it too: only on his own line, and only when that line is cited.
  const line = item({ text: "Sam asked for the shelf again" });
  const cited = {
    at: line.at,
    channel: line.channel,
    quote: line.text,
    ref: line.ref,
  };
  const theirs = { ...line, sender: "person:p-one" };
  expect(await judgedWith([theirs], "instruction", cited)).toBeUndefined();
  expect(await judgedWith([line], "instruction")).toBeUndefined();
  expect(await judgedWith([line], "instruction", cited)).toBe("instruction");
  expect(await judgedWith([theirs], "money", cited)).toBe("money");
});

const QUOTE = "Can you pay invoice 42819 (250 EUR) by Friday?";
const openOf = (key: string, over: object = {}) => ({
  action: "open",
  evidence: "strong",
  followedFor: "money",
  goal: "Invoice 42819 is paid",
  impact: "medium",
  matterKey: key,
  sources: [
    {
      at: "2026-12-02T09:00:00Z",
      channel: "whatsapp",
      quote: QUOTE,
      ref: "msg:whatsapp|m1",
    },
  ],
  steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
  title: "Pay invoice 42819",
  ...over,
});
/** Never read in the run, so refused. */
const unread = (key: string) =>
  openOf(key, {
    sources: [
      { at: "2026-12-02T09:00:00Z", quote: QUOTE, ref: "msg:whatsapp|zz" },
    ],
  });
const answering = async (...answers: unknown[]) => {
  const asked: unknown[] = [];
  const res = await observeMatter(
    { items: [item()], matters: [] },
    {
      ask: (payload) => {
        asked.push(payload);
        const answer = answers[asked.length - 1];
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve({ actions: answer });
      },
      instructions: SHOWN_RULE,
      now: NOW,
      readers: stubReaders(),
    }
  );
  return { asked, keys: res.applied.map((m) => m.matterKey), res };
};
const OTHER = { goal: "The parcel is sent", title: "Send the parcel" };

test("refused-then-repaired: a refused part is shown once more with why, and only it is taken from the second answer", async () => {
  const { asked, keys, res } = await answering(
    [openOf("parcel", OTHER), unread("invoice")],
    [
      // The accepted part again, unnamed then under the refused part's name, and a part nobody refused.
      openOf("parcel", OTHER),
      { ...openOf("parcel", OTHER), part: "p1" },
      { ...openOf("new"), part: "p2" },
      { ...openOf("invoice"), part: "p1" },
      { ...openOf("invoice-again"), part: "p1" },
    ]
  );
  expect(asked).toHaveLength(2);
  expect(asked[1]).toMatchObject({
    readsRemaining: 12,
    refused: [
      {
        action: { matterKey: "invoice" },
        missing: ["msg:whatsapp|zz"],
        part: "p1",
        reason: "unverified_sources",
      },
    ],
    roundsRemaining: 1,
  });
  expect(keys).toEqual(["parcel", "invoice"]);
  expect(res.events.filter((e) => e.kind === "opened")).toHaveLength(2);
  expect(res).toMatchObject({ rejected: [], rounds: 2 });
});

test("refused-twice: asked again once, never more, and the rest of the answer stands, even when that call fails", async () => {
  const first = [openOf("parcel", OTHER), unread("invoice")];
  const twice = await answering(first, [{ ...unread("invoice"), part: "p1" }]);
  expect(twice.asked).toHaveLength(2);
  expect(twice.keys).toEqual(["parcel"]);
  expect(twice.res.rejected.map((r) => r.reason)).toEqual([
    "unverified_sources",
  ]);
  const reasonsAfter = async (second: unknown) => {
    const { keys, res } = await answering(first, second);
    expect(keys).toEqual(["parcel"]);
    return res.rejected.map((r) => `${r.kind}:${r.reason}`);
  };
  // Left out, it is only refused; a second answer that failed or can't be read says so, and is worth asking again.
  const refused = "action:unverified_sources";
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  await expect(reasonsAfter(paused)).rejects.toBe(paused);
  expect(await reasonsAfter([])).toEqual([refused]);
  expect(await reasonsAfter(new Error("no answer"))).toEqual([
    refused,
    "parse:second_ask_failed",
  ]);
  expect(await reasonsAfter("not a list")).toEqual([
    refused,
    "parse:invalid_turn_json",
  ]);
});

test("refused-form-says-which-field: a part in the wrong form is told the field, and one accepted whole is never asked again", async () => {
  const { asked, keys } = await answering(
    [openOf("invoice", { impact: "huge" })],
    [{ ...openOf("invoice"), part: "p1" }]
  );
  expect(JSON.stringify(asked[1])).toContain("impact");
  expect(keys).toEqual(["invoice"]);
  expect((await answering([openOf("invoice")])).asked).toHaveLength(1);
});

const byRule = (over: object = {}) =>
  openOf("poster", { followedFor: "instruction", ...over });

test("instruction-names-its-line: a reason of `instruction` stands on a line shown in the run, or on a reply owed", async () => {
  const { asked, res } = await answering([byRule({ instruction: RULE })]);
  expect(asked).toHaveLength(1);
  expect(res.applied[0]?.followedFor).toBe("instruction");
  expect(JSON.stringify(res.events)).not.toContain(RULE);
  const reply = await answering([
    byRule({
      matterKey: "reply:33600000001@s.whatsapp.net",
      watch: {
        expects: "The answer in that chat",
        triggers: [{ chat: "33600000001@s.whatsapp.net", from_me: true }],
      },
    }),
  ]);
  expect(reply.res.rejected).toEqual([]);
  expect(reply.res.applied[0]?.followedFor).toBe("instruction");
  for (const instruction of [undefined, UNSHOWN, "ins_"]) {
    const no = await answering([byRule({ instruction })], new Error("down"));
    expect(no.asked[1]).toMatchObject({
      refused: [{ part: "p1", reason: "no_such_instruction" }],
    });
    expect(no.keys).toEqual([]);
    expect(no.res.rejected[0]?.reason).toBe("no_such_instruction");
  }
});

test("no-instruction-then-dropped: left out, or sent again with no reason or the same one, it opens nothing; a true reason still opens", async () => {
  for (const second of [
    [],
    [{ ...byRule({ followedFor: undefined }), part: "p1" }],
    [{ ...byRule(), part: "p1" }],
  ]) {
    const { keys, res } = await answering([byRule()], second);
    expect(keys).toEqual([]);
    expect(res.rejected).toEqual([
      { kind: "action", reason: "no_such_instruction" },
    ]);
  }
  const { res } = await answering(
    [byRule()],
    [{ ...byRule({ followedFor: "money" }), part: "p1" }]
  );
  expect(res.applied[0]?.followedFor).toBe("money");
});

test("everything-is-no-topic: an instruction about everything never opens a matter", async () => {
  const openedUnder = async (scope: string) => {
    const res = await observeMatter(
      { items: [item()], matters: [] },
      {
        ask: () =>
          Promise.resolve({ actions: [byRule({ instruction: RULE })] }),
        instructions: SHOWN_RULE.replace("Scope: P One.", `Scope: ${scope}.`),
        now: NOW,
        readers: stubReaders(),
      }
    );
    return res.applied.length;
  };
  for (const scope of ["everything", "Everything", "all", "All"]) {
    expect(await openedUnder(scope)).toBe(0);
  }
  expect(await openedUnder("everything about P One")).toBe(1);
  expect(await openedUnder("all parcels")).toBe(1);
});

test("reason-never-shed: an open refused with an optional reason is not taken again with none, whatever refused it; one of the four, or one that gave none, still has its quote repaired", async () => {
  for (const followedFor of ["asked", "none"]) {
    const { keys } = await answering(
      [openOf("invoice", { followedFor })],
      [{ ...openOf("invoice", { followedFor: undefined }), part: "p1" }]
    );
    expect(keys).toEqual([]);
  }
  for (const followedFor of ["money", null, undefined]) {
    const { keys } = await answering(
      [{ ...unread("invoice"), followedFor }],
      [{ ...openOf("invoice", { followedFor: undefined }), part: "p1" }]
    );
    expect(keys).toEqual(["invoice"]);
  }
});

test("asked-for-stays-protected: no look, with or without items, judges what he asked for optional; one of the four it may", async () => {
  const judged = async (
    origin: "agent" | "ask" | "inferred",
    followedFor: string,
    items: MatterBatchItem[] = []
  ) => {
    const matter = matterNowFixture({
      at: "2026-12-01T09:00:00Z",
      goal: "The visa appeal is filed",
      id: "matter_000000000b04",
      origin,
      primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|b5" },
      steps: [{ kind: "to_do", ref: "msg:whatsapp|b5" }],
    });
    const res = await observeMatter(
      { items, matters: [matter] },
      {
        ask: () =>
          Promise.resolve({
            actions: [
              {
                action: "revise",
                followedFor,
                id: matter.id,
                instruction: RULE,
                sources: [items[0] ? openOf("x").sources[0] : matter.primary],
                title: "File the appeal",
              },
            ],
          }),
        instructions: SHOWN_RULE,
        now: NOW,
        readers: stubReaders(),
      }
    );
    expect(res.applied[0]?.title).toBe("File the appeal");
    return res.applied[0]?.followedFor;
  };
  for (const origin of ["ask", "agent"] as const) {
    expect(await judged(origin, "none")).toBeUndefined();
    expect(await judged(origin, "instruction")).toBeUndefined();
    expect(await judged(origin, "instruction", [item()])).toBeUndefined();
    expect(await judged(origin, "legal")).toBe("legal");
  }
  expect(await judged("inferred", "none")).toBe("none");
  expect(await judged("inferred", "instruction")).toBe("instruction");
});

test("no-instruction-on-a-revise: its facts are kept once it comes back without the reason, never dropped with it", async () => {
  const matter = matterNowFixture({
    at: "2026-12-01T09:00:00Z",
    followedFor: "none",
    goal: "The poster is printed",
    id: "matter_000000000b03",
    origin: "inferred",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|b4" },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|b4" }],
  });
  const revise = {
    action: "revise",
    id: matter.id,
    sources: openOf("x").sources,
    title: "Print the poster",
  };
  const run = (second: unknown[]) =>
    observeMatter(
      { items: [item()], matters: [matter] },
      {
        ask: (_payload, round) =>
          Promise.resolve({
            actions:
              round === 1
                ? [{ ...revise, followedFor: "instruction" }]
                : second,
          }),
        instructions: SHOWN_RULE,
        now: NOW,
        readers: stubReaders(),
      }
    );
  const kept = await run([{ ...revise, part: "p1" }]);
  expect(kept.applied[0]).toMatchObject({
    followedFor: "none",
    title: "Print the poster",
  });
  expect((await run([])).rejected).toHaveLength(1);
});

test("refused-quote-read-then-repaired: the second ask may use the reads left, once, then must answer", async () => {
  const asked: unknown[] = [];
  const far = {
    at: "2026-12-02T09:00:00Z",
    channel: "whatsapp",
    quote: "Invoice 42819 is due on Friday",
    ref: "msg:whatsapp|zz",
  };
  const need = { need: [{ kind: "search", query: "invoice" }] };
  const answers = [
    { actions: [unread("invoice")] },
    need,
    {
      actions: [{ ...openOf("invoice", { sources: [far] }), part: "p1" }],
      ...need,
    },
  ];
  const res = await observeMatter(
    { items: [item()], matters: [] },
    {
      ask: (payload) => {
        asked.push(payload);
        return Promise.resolve(answers[asked.length - 1]);
      },
      now: NOW,
      readers: stubReaders({
        search: (request) =>
          Promise.resolve({
            fresh: { [far.ref]: { text: far.quote } },
            payload: far.quote,
            request,
            status: "ok",
          }),
      }),
    }
  );
  expect(asked).toHaveLength(3);
  expect(asked[2]).toMatchObject({
    readsRemaining: 11,
    refused: [{ part: "p1" }],
    roundsRemaining: 0,
  });
  expect(res.applied.map((m) => m.matterKey)).toEqual(["invoice"]);
  expect(res).toMatchObject({ rejected: [], rounds: 3 });
});

test("Attention selects a suggestion by ID, then a worker resolves only current in-scope guidance", async () => {
  const id = "lsk_abcdabcdabcd";
  const text = "Include a short breakdown in the reply.";
  try {
    appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [
      {
        id,
        at: AT,
        kind: "learned",
        schemaVersion: 1,
        description: "When discussing invoices",
        madeBy,
        refs: ["dec_111111111111"],
        reason: "Repeated edits",
        text,
        scope: { person: "person:p-one", channel: "whatsapp" },
      },
    ]);
    const seenPayloads: string[] = [];
    const result = await observeMatter(
      { items: [item()], matters: [] },
      {
        now: NOW,
        readers: stubReaders(),
        ask: (payload, round) => {
          seenPayloads.push(JSON.stringify(payload));
          if (round === 1) {
            return Promise.resolve({
              need: [
                { kind: "skill", id },
                { kind: "skill", id: "lsk_222222222222" },
              ],
            });
          }
          return Promise.resolve({
            actions: [
              {
                action: "open",
                benefit: "Avoid fees",
                delayCost: "Late fee",
                delivery: "offer",
                evidence: "strong",
                goal: "Resolve invoice 42819",
                impact: "high",
                matterKey: "invoice-42819",
                nextStep: { kind: "do", text: "Check invoice 42819" },
                people: ["person:p-one"],
                sources: [
                  {
                    at: item().at,
                    channel: "whatsapp",
                    quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
                    ref: item().ref,
                  },
                ],
                title: "Check invoice 42819",
                steps: [
                  {
                    kind: "to_do",
                    ref: item().ref,
                    text: "Check invoice 42819",
                  },
                ],
              },
            ],
          });
        },
      }
    );
    expect(seenPayloads[0]).toContain(id);
    expect(seenPayloads[0]).not.toContain(text);
    expect(seenPayloads[1]).toContain(text);
    const [matter] = result.applied;
    expect(matter).toBeDefined();
    if (!matter) {
      throw new Error("Expected observed matter");
    }
    expect(result.rejected).toEqual([]);
    const ids = readSkillSelections()[matter.id] ?? [];
    expect(ids).toEqual([id]);
    const context = skillContextOf(matter);
    expect(workerSkillLines([context], ids).join("")).toContain(text);
    expect(workerSkillLines([{ ...context, people: [] }], ids)).toEqual([]);
    appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [
      { at: AT, id, kind: "disabled", schemaVersion: 1 },
    ]);
    expect(workerSkillLines([context], ids)).toEqual([]);
  } finally {
    rmSync(LEARNED_SKILLS, { force: true });
    rmSync(SKILL_SELECTIONS, { force: true });
  }
});

test("observer skill index uses actual input matters, never leaking lookup-only byId matters, and survives unwritable cache", async () => {
  const inScopeId = "lsk_101010101010";
  const leakedId = "lsk_202020202020";
  const unrelated = matterNowFixture({
    id: "matter_999999999999",
    matterKey: "other-person-matter",
    people: ["person:p-other"],
    primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|other-1" },
    title: "Other person invoice",
  });
  try {
    appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [
      {
        at: AT,
        description: "In-scope invoice guidance",
        id: inScopeId,
        kind: "learned",
        madeBy,
        reason: "Repeated edits",
        refs: ["dec_111111111111"],
        schemaVersion: 1,
        scope: { channel: "whatsapp", person: "person:p-one" },
        text: "Keep P One invoice notes concise.",
      },
      {
        at: AT,
        description: "Unrelated person guidance",
        id: leakedId,
        kind: "learned",
        madeBy,
        reason: "Repeated edits",
        refs: ["dec_222222222222"],
        schemaVersion: 1,
        scope: { channel: "whatsapp", person: "person:p-other" },
        text: "Secret P Other guidance.",
      },
    ]);
    // Make SKILL_SELECTIONS unwritable (directory at file path) to prove observation fails safely.
    rmSync(SKILL_SELECTIONS, { force: true, recursive: true });
    mkdirSync(SKILL_SELECTIONS, { recursive: true });

    const payloads: string[] = [];
    const result = await observeMatter(
      { items: [item()], lookup: [unrelated], matters: [] },
      {
        ask: (payload, round) => {
          payloads.push(JSON.stringify(payload));
          if (round === 1) {
            return Promise.resolve({
              need: [
                { id: inScopeId, kind: "skill" },
                { id: leakedId, kind: "skill" },
              ],
            });
          }
          return Promise.resolve({
            actions: [
              {
                action: "open",
                benefit: "Avoid fees",
                delayCost: "Late fee",
                delivery: "offer",
                evidence: "strong",
                goal: "Resolve invoice 42819",
                impact: "high",
                matterKey: "invoice-42819",
                nextStep: { kind: "do", text: "Check invoice 42819" },
                people: ["person:p-one"],
                sources: [
                  {
                    at: item().at,
                    channel: "whatsapp",
                    quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
                    ref: item().ref,
                  },
                ],
                steps: [
                  {
                    kind: "to_do",
                    ref: item().ref,
                    text: "Check invoice 42819",
                  },
                ],
                title: "Check invoice 42819",
              },
            ],
          });
        },
        now: NOW,
        readers: stubReaders(),
      }
    );
    expect(payloads[0]).toContain(inScopeId);
    expect(payloads[0]).not.toContain(leakedId);
    expect(payloads[1]).toContain("Keep P One invoice notes concise.");
    expect(payloads[1]).not.toContain("Secret P Other guidance.");
    expect(result.applied).toHaveLength(1);
    expect(result.rejected).toEqual([]);
  } finally {
    rmSync(LEARNED_SKILLS, { force: true });
    rmSync(SKILL_SELECTIONS, { force: true, recursive: true });
  }
});

test("skillContextOf resolves chat on non-reply matters from refs, matching sources, or unambiguous from_me watches", () => {
  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000001",
        matterKey: "invoice-42819",
        people: ["person:p-one"],
        primary: {
          at: AT,
          ref: "msg:whatsapp|whatsapp:sam@s.whatsapp.net/42",
        },
        projects: ["billing"],
      })
    )
  ).toEqual({
    channel: "whatsapp",
    chat: "sam@s.whatsapp.net",
    people: ["person:p-one"],
    projects: ["billing"],
  });

  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000002",
        matterKey: "group-plan",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "chat:whatsapp|120@g.us" },
      })
    )
  ).toMatchObject({ channel: "whatsapp", chat: "120@g.us" });

  // Falls back to sources on the same channel, never mixing another channel's chat or guessing across two chats.
  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000003",
        matterKey: "invoice-source-fallback",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
        sources: [
          { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
          {
            at: AT,
            channel: "whatsapp",
            ref: "msg:whatsapp|whatsapp:chat-a@s.whatsapp.net/7",
          },
        ],
      })
    ).chat
  ).toBe("chat-a@s.whatsapp.net");

  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000004",
        matterKey: "cross-channel-source",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
        sources: [
          { at: AT, channel: "gmail", ref: "msg:gmail|gmail:thread-1/m-1" },
        ],
      })
    ).chat
  ).toBeUndefined();

  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000005",
        matterKey: "two-source-chats",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
        sources: [
          {
            at: AT,
            channel: "whatsapp",
            ref: "msg:whatsapp|whatsapp:chat-a@s.whatsapp.net/1",
          },
          {
            at: AT,
            channel: "whatsapp",
            ref: "msg:whatsapp|whatsapp:chat-b@s.whatsapp.net/2",
          },
        ],
      })
    ).chat
  ).toBeUndefined();

  // Falls back to an unambiguous from_me watch chat, never a from_me: false watch.
  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000006",
        matterKey: "from-me-watch",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
        watch: {
          ends: false,
          expects: "owner reply",
          since: AT,
          triggers: [{ chat: "chat-watch@s.whatsapp.net", from_me: true }],
        },
      })
    ).chat
  ).toBe("chat-watch@s.whatsapp.net");

  expect(
    skillContextOf(
      matterNowFixture({
        id: "matter_100000000007",
        matterKey: "other-watch",
        people: ["person:p-one"],
        primary: { at: AT, channel: "whatsapp", ref: "msg:whatsapp|m-opaque" },
        watch: {
          ends: false,
          expects: "other reply",
          since: AT,
          triggers: [{ chat: "other-chat@s.whatsapp.net", from_me: false }],
        },
      })
    ).chat
  ).toBeUndefined();
});

test("multi-chat observer batches isolate per-matter skills by cited evidence without cross-matter bleeding", async () => {
  const chatASkill = "lsk_111111111111";
  const chatBSkill = "lsk_222222222222";
  const samSkill = "lsk_333333333333";
  const waSkill = "lsk_444444444444";
  const globalSkill = "lsk_555555555555";
  const chatA = "sam-direct@s.whatsapp.net";
  const chatB = "sam-group@g.us";
  const itemA = item({
    chat: chatA,
    people: ["person:sam"],
    ref: `msg:whatsapp|whatsapp:${chatA}/1`,
    text: "09:00 Sam: Can you pay invoice 100 by Friday?",
  });
  const itemB = item({
    chat: chatB,
    people: ["person:sam"],
    ref: `msg:whatsapp|whatsapp:${chatB}/2`,
    text: "09:05 Sam: Please confirm the venue booking.",
  });
  try {
    appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [
      {
        at: AT,
        description: "Direct chat A style",
        id: chatASkill,
        kind: "learned",
        madeBy,
        reason: "Direct chat preference",
        refs: ["dec_111111111111"],
        schemaVersion: 1,
        scope: { channel: "whatsapp", chat: chatA, person: "person:sam" },
        text: "Include invoice reference in direct chat A.",
      },
      {
        at: AT,
        description: "Group chat B style",
        id: chatBSkill,
        kind: "learned",
        madeBy,
        reason: "Group chat preference",
        refs: ["dec_222222222222"],
        schemaVersion: 1,
        scope: { channel: "whatsapp", chat: chatB },
        text: "Keep group chat B updates to one bullet.",
      },
      {
        at: AT,
        description: "Sam WhatsApp tone",
        id: samSkill,
        kind: "learned",
        madeBy,
        reason: "Sam preference",
        refs: ["dec_333333333333"],
        schemaVersion: 1,
        scope: { channel: "whatsapp", person: "person:sam" },
        text: "Be concise with Sam.",
      },
      {
        at: AT,
        description: "WhatsApp brevity",
        id: waSkill,
        kind: "learned",
        madeBy,
        reason: "WhatsApp edits",
        refs: ["dec_444444444444"],
        schemaVersion: 1,
        scope: { channel: "whatsapp" },
        text: "Keep WhatsApp drafts short.",
      },
      {
        at: AT,
        description: "General reminder",
        id: globalSkill,
        kind: "learned",
        madeBy,
        reason: "General edits",
        refs: ["dec_555555555555"],
        schemaVersion: 1,
        text: "State concrete dates.",
      },
    ]);

    // 1. Two non-reply matters written in one batch for distinct chats (same person):
    // each gets only its uniquely matching chat skill; shared person/channel/global skills do not bleed.
    const both = await observeMatter(
      { items: [itemA, itemB], matters: [] },
      {
        ask: (_payload, round) =>
          round === 1
            ? Promise.resolve({
                need: [
                  { id: chatASkill, kind: "skill" },
                  { id: chatBSkill, kind: "skill" },
                  { id: samSkill, kind: "skill" },
                  { id: waSkill, kind: "skill" },
                  { id: globalSkill, kind: "skill" },
                ],
              })
            : Promise.resolve({
                actions: [
                  {
                    action: "open",
                    benefit: "Avoid fee",
                    delayCost: "Late fee",
                    delivery: "offer",
                    evidence: "strong",
                    goal: "Pay invoice 100",
                    impact: "high",
                    matterKey: "invoice-100",
                    nextStep: { kind: "do", text: "Pay invoice 100" },
                    people: ["person:sam"],
                    sources: [
                      {
                        at: itemA.at,
                        channel: "whatsapp",
                        quote: "Can you pay invoice 100 by Friday?",
                        ref: itemA.ref,
                      },
                    ],
                    steps: [
                      {
                        kind: "to_do",
                        ref: itemA.ref,
                        text: "Pay invoice 100",
                      },
                    ],
                    title: "Pay invoice 100",
                  },
                  {
                    action: "open",
                    benefit: "Hold venue",
                    delayCost: "Lose venue",
                    delivery: "offer",
                    evidence: "strong",
                    goal: "Confirm venue booking",
                    impact: "medium",
                    matterKey: "venue-booking",
                    nextStep: { kind: "do", text: "Confirm venue booking" },
                    people: ["person:sam"],
                    sources: [
                      {
                        at: itemB.at,
                        channel: "whatsapp",
                        quote: "Please confirm the venue booking.",
                        ref: itemB.ref,
                      },
                    ],
                    steps: [
                      {
                        kind: "to_do",
                        ref: itemB.ref,
                        text: "Confirm venue booking",
                      },
                    ],
                    title: "Confirm venue booking",
                  },
                ],
              }),
        now: NOW,
        readers: stubReaders(),
      }
    );
    expect(both.rejected).toEqual([]);
    const matterA = both.applied.find((m) => m.matterKey === "invoice-100");
    const matterB = both.applied.find((m) => m.matterKey === "venue-booking");
    expect(matterA).toBeDefined();
    expect(matterB).toBeDefined();
    if (!(matterA && matterB)) {
      throw new Error("Expected both matters");
    }
    const savedBoth = readSkillSelections();
    expect(savedBoth[matterA.id]).toEqual([chatASkill]);
    expect(savedBoth[matterB.id]).toEqual([chatBSkill]);
    expect(
      workerSkillLines(
        [skillContextOf(matterA)],
        savedBoth[matterA.id] ?? []
      ).join("")
    ).toContain("Include invoice reference in direct chat A.");
    expect(
      workerSkillLines(
        [skillContextOf(matterB)],
        savedBoth[matterB.id] ?? []
      ).join("")
    ).toContain("Keep group chat B updates to one bullet.");

    // 2. Multi-chat batch where only matterA is written while itemC (different chat & person) is uncited:
    // chatA and sam skills persist (unique to matterA), while chatB/channel/global skills do not bleed.
    const itemAlex = item({
      chat: "alex@s.whatsapp.net",
      people: ["person:alex"],
      ref: "msg:whatsapp|whatsapp:alex@s.whatsapp.net/3",
      text: "09:10 Ari: Sounds good, thanks!",
    });
    const oneWritten = await observeMatter(
      { items: [itemA, itemAlex], matters: [] },
      {
        ask: (_payload, round) =>
          round === 1
            ? Promise.resolve({
                need: [
                  { id: chatASkill, kind: "skill" },
                  { id: samSkill, kind: "skill" },
                  { id: waSkill, kind: "skill" },
                  { id: globalSkill, kind: "skill" },
                ],
              })
            : Promise.resolve({
                actions: [
                  {
                    action: "open",
                    benefit: "Avoid fee",
                    delayCost: "Late fee",
                    delivery: "offer",
                    evidence: "strong",
                    goal: "Pay invoice 100",
                    impact: "high",
                    matterKey: "invoice-100-only",
                    nextStep: { kind: "do", text: "Pay invoice 100" },
                    people: ["person:sam"],
                    sources: [
                      {
                        at: itemA.at,
                        channel: "whatsapp",
                        quote: "Can you pay invoice 100 by Friday?",
                        ref: itemA.ref,
                      },
                    ],
                    steps: [
                      {
                        kind: "to_do",
                        ref: itemA.ref,
                        text: "Pay invoice 100",
                      },
                    ],
                    title: "Pay invoice 100",
                  },
                ],
              }),
        now: NOW,
        readers: stubReaders(),
      }
    );
    const [onlyMatter] = oneWritten.applied;
    expect(onlyMatter).toBeDefined();
    if (!onlyMatter) {
      throw new Error("Expected single written matter");
    }
    expect(readSkillSelections()[onlyMatter.id]).toEqual([
      chatASkill,
      samSkill,
    ]);

    // 3. Same-chat multi-message burst keeps channel/global skills on the single written matter.
    const itemAEarlier = item({
      chat: chatA,
      people: ["person:sam"],
      ref: `msg:whatsapp|whatsapp:${chatA}/0`,
      text: "08:59 Sam: Hey",
    });
    const sameChat = await observeMatter(
      { items: [itemAEarlier, itemA], matters: [] },
      {
        ask: (_payload, round) =>
          round === 1
            ? Promise.resolve({
                need: [
                  { id: chatASkill, kind: "skill" },
                  { id: waSkill, kind: "skill" },
                ],
              })
            : Promise.resolve({
                actions: [
                  {
                    action: "open",
                    benefit: "Avoid fee",
                    delayCost: "Late fee",
                    delivery: "offer",
                    evidence: "strong",
                    goal: "Pay invoice 100",
                    impact: "high",
                    matterKey: "invoice-100-same-chat",
                    nextStep: { kind: "do", text: "Pay invoice 100" },
                    people: ["person:sam"],
                    sources: [
                      {
                        at: itemA.at,
                        channel: "whatsapp",
                        quote: "Can you pay invoice 100 by Friday?",
                        ref: itemA.ref,
                      },
                    ],
                    steps: [
                      {
                        kind: "to_do",
                        ref: itemA.ref,
                        text: "Pay invoice 100",
                      },
                    ],
                    title: "Pay invoice 100",
                  },
                ],
              }),
        now: NOW,
        readers: stubReaders(),
      }
    );
    const [sameChatMatter] = sameChat.applied;
    expect(sameChatMatter).toBeDefined();
    if (!sameChatMatter) {
      throw new Error("Expected same-chat matter");
    }
    expect(readSkillSelections()[sameChatMatter.id]).toEqual([
      chatASkill,
      waSkill,
    ]);

    // 4. Closing one matter in the same batch clears its prior cache without blocking the other open matter.
    const closingItem = item({
      chat: chatB,
      people: ["person:sam"],
      ref: `msg:whatsapp|whatsapp:${chatB}/9`,
      text: "09:20 Sam: Venue is confirmed, all set!",
    });
    const closedAndOpened = await observeMatter(
      { items: [closingItem, itemA], matters: [matterB] },
      {
        ask: (_payload, round) =>
          round === 1
            ? Promise.resolve({
                need: [
                  { id: chatASkill, kind: "skill" },
                  { id: chatBSkill, kind: "skill" },
                ],
              })
            : Promise.resolve({
                actions: [
                  {
                    action: "close",
                    ending: "done",
                    id: matterB.id,
                    refs: [
                      {
                        at: closingItem.at,
                        channel: "whatsapp",
                        quote: "Venue is confirmed, all set!",
                        ref: closingItem.ref,
                      },
                    ],
                  },
                  {
                    action: "open",
                    benefit: "Avoid fee",
                    delayCost: "Late fee",
                    delivery: "offer",
                    evidence: "strong",
                    goal: "Pay invoice 100",
                    impact: "high",
                    matterKey: "invoice-100-after-close",
                    nextStep: { kind: "do", text: "Pay invoice 100" },
                    people: ["person:sam"],
                    sources: [
                      {
                        at: itemA.at,
                        channel: "whatsapp",
                        quote: "Can you pay invoice 100 by Friday?",
                        ref: itemA.ref,
                      },
                    ],
                    steps: [
                      {
                        kind: "to_do",
                        ref: itemA.ref,
                        text: "Pay invoice 100",
                      },
                    ],
                    title: "Pay invoice 100",
                  },
                ],
              }),
        now: NOW,
        readers: stubReaders(),
      }
    );
    expect(closedAndOpened.rejected).toEqual([]);
    const reopenedA = closedAndOpened.applied.find(
      (m) => m.matterKey === "invoice-100-after-close"
    );
    expect(reopenedA).toBeDefined();
    if (!reopenedA) {
      throw new Error("Expected opened matter");
    }
    const savedAfterClose = readSkillSelections();
    expect(savedAfterClose[matterB.id]).toBeUndefined();
    expect(savedAfterClose[reopenedA.id]).toEqual([chatASkill]);
  } finally {
    rmSync(LEARNED_SKILLS, { force: true });
    rmSync(SKILL_SELECTIONS, { force: true });
  }
});

test("a revision without a quote keeps the original request and independent waits visible to the observer", async () => {
  const bagPrimary = {
    at: "2026-12-01T09:00:00Z",
    quote: "Get my bag back",
    ref: "ask-life:turn-bag",
  };
  const bagMatter = {
    ...matterNowFixture({
      goal: "Know where the bag is and how to get it back",
      id: "matter_000000000b01",
      matterKey: "bag-return",
      origin: "ask",
      people: ["person:p-one"],
      primary: bagPrimary,
      // Simulate a later revision that cited primary.ref without repeating its quote.
      sources: [
        { at: bagPrimary.at, ref: bagPrimary.ref },
        {
          at: "2026-12-01T12:00:00Z",
          channel: "gmail",
          quote: "Checking lost and found now.",
          ref: "msg:gmail|bag-ack",
        },
      ],
      title: "Get my bag back",
    }),
    waits: {
      default: {
        ends: false,
        expects: "Lost-and-found reply with return instructions",
        since: "2026-12-01T12:00:00Z",
        triggers: [{ person: "person:p-one" }],
      },
      reminder: {
        ends: false,
        expects: "Follow-up reminder if no reply by Friday",
        since: "2026-12-01T12:00:00Z",
        triggers: [],
        until: "2026-12-04T09:00:00Z",
      },
    },
    watch: {
      ends: false,
      expects: "Lost-and-found reply with return instructions",
      since: "2026-12-01T12:00:00Z",
      triggers: [{ person: "person:p-one" }],
    },
  };
  const parcelReply = item({
    at: "2026-12-02T09:30:00Z",
    channel: "gmail",
    ref: "msg:gmail|bag-parcel",
    text: "09:30 P One: We found your bag. Send a prepaid return parcel label and we will ship it back.",
  });
  let bagPayload: unknown;
  const bagResult = await observeMatter(
    { items: [parcelReply], matters: [bagMatter] },
    {
      ask: (payload) => {
        bagPayload = payload;
        return Promise.resolve({
          actions: [
            {
              action: "revise",
              id: bagMatter.id,
              nextStep: {
                kind: "wait_owner",
                text: "Decide whether to buy and send a prepaid return parcel label",
                waitsOn: "owner",
              },
              sources: [
                {
                  at: parcelReply.at,
                  channel: "gmail",
                  quote:
                    "Send a prepaid return parcel label and we will ship it back.",
                  ref: parcelReply.ref,
                },
              ],
              watch: {
                ends: false,
                expects: "Prepaid return parcel label sent or bag shipped",
                triggers: [{ person: "person:p-one" }],
              },
            },
          ],
        });
      },
      now: NOW,
      readers: stubReaders(),
    }
  );
  expect(bagResult.rejected).toEqual([]);
  expect(bagResult.applied[0]?.lifecycle).toBe("open");
  expect(bagResult.applied[0]?.nextStep).toEqual({
    kind: "wait_owner",
    text: "Decide whether to buy and send a prepaid return parcel label",
    waitsOn: "owner",
  });
  expect(bagPayload).toMatchObject({
    matters: [
      {
        goal: "Know where the bag is and how to get it back",
        id: bagMatter.id,
        ownerRequest: bagPrimary.quote,
        sources: [bagPrimary, { ref: "msg:gmail|bag-ack" }],
        title: "Get my bag back",
        waits: {
          default: bagMatter.waits.default,
          reminder: bagMatter.waits.reminder,
        },
      },
    ],
  });
});

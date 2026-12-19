import { describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";

import { clock, daysBefore } from "../../core/clock";
import { writeWhole } from "../../core/files";
import {
  holdOn,
  inputs,
  line,
} from "../../test-data/owner-requests-test-inputs";
import { OWNER } from "../identity/read-truth";
import type { RequestInputs } from "../owner-requests/owner-request-context";
import {
  requestsForOwnerOf,
  requestsOnMatterOf,
} from "../owner-requests/owner-request-model";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import { ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { wall, zoneNow } from "../time/zone-store";
import {
  HOW_ASKED,
  inboxOf,
  inboxOrderOf,
  isInboxRequestForOwner,
  nowCountOf,
  openingPartOf,
} from "./opening-part";
import {
  isMoveHiddenOf,
  observationPlacesOf,
  withPayeeAccountsOf,
} from "./your-move";

// An owner step stays in the inbox until completed, reassigned or deferred.

const OWN = {
  at: "2026-10-20T09:00:00.000Z",
  day: "2026-10-20",
  kind: "to_do" as const,
  quote: "I need to buy paint for the fence",
  ref: "obs_000000000081",
  text: "Buy paint for the garden fence",
};
const WAIT = {
  at: "2026-10-21T09:00:00.000Z",
  day: "2026-10-21",
  kind: "waiting_on_someone" as const,
  quote: "waiting for the neighbour to pick a colour",
  ref: "obs_000000000082",
  text: "The neighbour picks a colour",
};
const MATTER = {
  goal: {
    at: "2026-10-21T02:00:00Z",
    by: "life" as const,
    text: "The garden fence is painted",
  },
  id: "matter_000000000081",
  lifecycle: "open" as const,
  name: "Garden fence",
  newestOpenStep: WAIT,
  nextStep: {
    at: "2026-10-21T02:00:00Z",
    by: "life" as const,
    kind: "do" as const,
    text: "Buy the paint.",
  },
  openSteps: [OWN, WAIT],
  owedTo: [],
  projects: [] as string[],
  status: "dormant" as const,
  steps: [OWN, WAIT],
  waitingOn: [],
  with: [],
};
const base = inputs([], { matters: [MATTER] });
const moves = (over: Partial<RequestInputs> = {}) =>
  requestsForOwnerOf({ ...base, ...over }).filter(
    (c) => c.group === "your move"
  );
const idsOf = (c?: RequestForOwner) => c?.options.map((o) => o.id);

test("a dormant matter whose open step is his shows one your move card: his step, Done, Hand over, Not yet, Drop", () => {
  const [card, ...more] = moves();
  expect(more).toEqual([]);
  expect(card).toMatchObject({
    asker: "life",
    deadline: null,
    goal: "The garden fence is painted",
    kind: "your move",
    matter: { id: MATTER.id, name: "Garden fence" },
    needs: [],
    onSilence: null,
    question: "Buy paint for the garden fence",
    ref: `move:${MATTER.id}/${OWN.ref}`,
    subject: OWN.ref,
    title: "Buy paint for the garden fence",
  });
  // Regression case your-move-pastes-third-person-step (4 Dec 2026): memory's next step, which names him in the third person, was pasted under his step.
  expect(card?.context).not.toContain("Next step");
  const expectedClosure = {
    matter: { id: MATTER.id, name: MATTER.name },
    matterOutcome: "keeps_matter_open" as const,
    remainingSteps: 1,
    steps: [{ kind: OWN.kind, ref: OWN.ref, text: OWN.text }],
    todoItems: [],
  };
  expect(card?.options.map(({ role, ...o }) => o)).toEqual([
    {
      closes: { action: "done", ...expectedClosure },
      ends: "step",
      icon: "done",
      id: "done",
      label: "Mark step done",
      takes: null,
    },
    { icon: "agent", id: "start", label: "Hand over", takes: null },
    { id: "not-yet", label: "Not yet", takes: null },
    {
      closes: { action: "drop", ...expectedClosure },
      ends: "step",
      icon: "drop",
      id: "drop",
      label: "Drop",
      takes: null,
    },
  ]);
  const roles = card?.options.map((o) => o.role ?? "none");
  expect(roles).toEqual(["none", "start", "not-yet", "none"]);
  // One card per matter: while it is offered as a new matter, that card asks first; once the offer ends, his move.
  const running = { matters: [{ ...MATTER, status: "moving" as const }] };
  expect(
    requestsForOwnerOf({ ...base, ...running, today: "2026-10-22" }).map(
      (c) => c.group
    )
  ).toEqual(["new matter"]);
  expect(
    requestsForOwnerOf({ ...base, ...running, today: "2026-10-30" }).map(
      (c) => c.group
    )
  ).toEqual(["your move"]);
});

test("a pure wait on someone, a closed matter, a parked project or an open request show no your move card", () => {
  for (const list of [
    moves({ matters: [{ ...MATTER, openSteps: [WAIT] }] }),
    moves({
      matters: [
        { ...MATTER, lifecycle: "closed" as const, status: "done" as const },
      ],
    }),
    moves({ isParked: () => true }),
    moves({
      requestsForOwner: [
        {
          at: "2026-10-22T09:00:00.000Z",
          id: "dec_000000000081",
          links: [],
          options: [],
          subject: OWN.ref,
        } as unknown as RequestInputs["requestsForOwner"][number],
      ],
    }),
  ]) {
    expect(list).toEqual([]);
  }
});

// wait-shown-as-his-move: waiting on others hides the inbox request. Waiting on the owner keeps it visible.
test("wait-shown-as-his-move: a matter waiting on an event never asks him; its card stays on its page", () => {
  const today = "2026-10-20";
  // Due tomorrow: without the wait it would block, in his now part.
  const due = { ...OWN, when: "2026-10-21" };
  const waiting = moves({
    matters: [
      {
        ...MATTER,
        nextStep: {
          ...MATTER.nextStep,
          kind: "wait_event",
          waitsOn: "The neighbour's colour pick",
        },
        openSteps: [due, WAIT],
      },
    ],
    today,
  });
  expect(waiting).toHaveLength(1);
  expect(waiting[0]?.[HOW_ASKED]).toEqual({
    isBlocking: false,
    isMoveHidden: true,
  });
  expect(waiting.filter(isInboxRequestForOwner)).toEqual([]);
  expect(waiting.map(openingPartOf)).toEqual([null]);
  // Automatic assignment reads the same rule: no Start offered on a card that is not asked.
  expect(
    isMoveHiddenOf({ today })({
      ...MATTER,
      nextStep: { ...MATTER.nextStep, kind: "wait_event" },
      openSteps: [due, WAIT],
    })
  ).toBe(true);
  for (const kind of ["do", "wait_owner"] as const) {
    const [card] = moves({
      matters: [
        {
          ...MATTER,
          nextStep: { ...MATTER.nextStep, kind },
          openSteps: [due, WAIT],
        },
      ],
      today,
    });
    expect(card?.[HOW_ASKED]?.isBlocking).toBe(true);
  }
});

test("an active agent working on it holds it; an agent waiting on him shows his move; a stopped agent, a closed try or the agent service off still shows it; Start only where an agent could take it", () => {
  const held = { heldByAgents: [holdOn(MATTER.id)] };
  expect(moves(held)).toEqual([]);
  const waits = moves({
    ...held,
    matters: [
      { ...MATTER, nextStep: { ...MATTER.nextStep, kind: "wait_owner" } },
    ],
  });
  expect(waits.map(idsOf)).toEqual([["done", "not-yet", "drop"]]);
  // A stopped agent's open assignment can't work on it: his move shows, with no Start (it is still held).
  expect(
    moves({ heldByAgents: [holdOn(MATTER.id, { status: "stopped" })] }).map(
      idsOf
    )
  ).toEqual([["done", "not-yet", "drop"]]);
  const closed = [holdOn(MATTER.id, { closedAt: "2026-10-22T00:00:00Z" })];
  expect(moves({ heldByAgents: closed }).map(idsOf)).toEqual([
    ["done", "start", "not-yet", "drop"],
  ]);
  const automaticAssignment = {
    isForAutomaticAssignment: (id: string) => id === MATTER.id,
  };
  for (const over of [
    { heldByAgents: null },
    // He dismissed its offer, or automatic assignment takes it (a running matter of his): Done and Not now stay.
    { dismissed: new Set([MATTER.id]) },
    {
      ...automaticAssignment,
      matters: [{ ...MATTER, status: "moving" as const }],
    },
  ]) {
    expect(moves(over).map(idsOf)).toEqual([["done", "not-yet", "drop"]]);
  }
  // Automatic assignment never takes a dormant matter: it keeps its Start.
  expect(moves(automaticAssignment).map(idsOf)).toEqual([
    ["done", "start", "not-yet", "drop"],
  ]);
});

test("its step due first is shown, due to the last instant of its own day, a missed day first; an appointment's place is a place need with its map links", () => {
  const due = {
    ...OWN,
    ref: "obs_000000000084",
    text: "Pay the paint shop",
    when: "2026-11-18",
  };
  const old = { ...OWN, ref: "obs_000000000085", when: "2026-09-01" };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [OWN, due, WAIT] }],
    places: observationPlacesOf([
      { observations: [due.ref], place: "Paint shop" },
    ]),
  });
  expect(card?.question).toBe("Pay the paint shop");
  expect(wall(card?.deadline ?? "", zoneNow()).day).toBe("2026-11-18");
  expect(card?.needs).toEqual([
    {
      appleMapsUrl: "https://maps.apple.com/?q=Paint%20shop",
      googleMapsUrl:
        "https://www.google.com/maps/search/?api=1&query=Paint%20shop",
      kind: "place",
      line: "Paint shop",
      name: "Paint shop",
    },
  ]);
  // A day long missed still asks, first, with its day as the deadline.
  const [late] = moves({ matters: [{ ...MATTER, openSteps: [OWN, old] }] });
  expect(late).toMatchObject({ subject: old.ref });
  expect(wall(late?.deadline ?? "", zoneNow()).day).toBe("2026-09-01");
  // An observation at two places has none; a place `redact` would hide part of is not shown at all.
  expect(
    observationPlacesOf([
      { observations: [OWN.ref], place: "Print shop" },
      { observations: [OWN.ref], place: "Copy corner" },
    ]).size
  ).toBe(0);
  const [hidden] = moves({
    places: new Map([[OWN.ref, "Gate code 4111 1111 1111 1111"]]),
  });
  expect(hidden?.needs).toEqual([]);
});

// A step of his stays asked until it ended or his word (his rules of 27 and 28 Nov 2026): its age, a missed day or its
// sender never hides it, only his words or its being his work elsewhere or someone else's (`askOfStep`); the walk over every path is
// `open-steps-asked.test.ts`. Made-up matters.
test("a to-do item open in his list is his move, like his own task", () => {
  const item = {
    ...OWN,
    kind: "todo_item" as const,
    ref: "entry_000000000001",
    text: "Renew the bike papers",
  };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [item], steps: [item] }],
  });
  expect(card).toMatchObject({ question: item.text, subject: item.ref });
  // Its quote links the item's key, which opens its matter (life#2087).
  expect(card?.context).toEndWith(`*[20 Oct](life:${item.ref})*`);
  expect(card?.lifeLinks).toEqual([{ kind: "matter", ref: item.ref }]);
});

test("quote-todo-unlinked: a to-do item no matter holds (an owner step) quotes its day unlinked: its key opens nothing", () => {
  const item = {
    ...OWN,
    kind: "todo_item" as const,
    ref: "entry_000000000002",
    text: "Return the library books",
  };
  const [card] = moves({
    matters: [],
    ownerSteps: [
      {
        ...MATTER,
        id: item.ref,
        name: item.text,
        openSteps: [item],
        steps: [item],
      },
    ],
  });
  expect(card).toMatchObject({ question: item.text, subject: item.ref });
  expect(card?.context).toEndWith("\n\n*20 Oct*");
  expect(card?.lifeLinks).toEqual([]);
});

test("quote-owner-step-entry-unlinked: an owner step's newer to-do item is mentioned unlinked: no matter holds its key", () => {
  const item = {
    ...OWN,
    at: "2026-10-25T09:00:00.000Z",
    day: "2026-10-25",
    kind: "todo_item" as const,
    ref: "entry_000000000003",
    text: "Buy paint",
  };
  const owner = {
    ...MATTER,
    id: OWN.ref,
    openSteps: [OWN],
    steps: [OWN, item],
  };
  const [card] = moves({ matters: [], ownerSteps: [owner] });
  expect(card?.context).toContain("Last mentioned 25 Oct.");
  expect(card?.context).not.toContain(`life:${item.ref}`);
  // Held by a matter, the same key opens it.
  const [held] = moves({ matters: [{ ...owner, id: MATTER.id }] });
  expect(held?.context).toContain(`[25 Oct](life:${item.ref})`);
});

test("quote-channel-fallback: a step on no message quotes the source it was stored with", () => {
  const spoken = { ...OWN, channel: "voice" };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [spoken], steps: [spoken] }],
  });
  expect(card?.context).toEndWith(
    `> I need to buy paint for the fence\n\n*[Pendant, 20 Oct](life:${OWN.ref})*`
  );
});

test("your-move-message-quote-unlinked: a step standing on a message, with no kept line, quotes its source and day, linked to the message", () => {
  const mail = {
    ...OWN,
    at: "2026-12-07T09:00:00.000Z",
    channel: "mail",
    day: "2026-12-07",
    quote: "Your parcel is waiting at the post office",
    ref: "msg:mail|mail:parcel-1@example.com",
    text: "Pick up the parcel",
  };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [mail], steps: [mail] }],
    today: "2026-12-08",
  });
  expect(card?.context).toEndWith(
    `> Your parcel is waiting at the post office\n\n*[Mail, 7 Dec](life:${mail.ref})*`
  );
  expect(card?.lifeLinks).toEqual([{ kind: "message", ref: mail.ref }]);
  // A ref that opens nothing (a payment's id parses only as a bare conversation) quotes its day unlinked.
  const paid = { ...mail, channel: undefined, ref: "pay_tr_0001" };
  const [unlinked] = moves({
    matters: [{ ...MATTER, openSteps: [paid], steps: [paid] }],
    today: "2026-12-08",
  });
  expect(unlinked?.context).toEndWith("\n\n*7 Dec*");
  expect(unlinked?.lifeLinks).toEqual([]);
});

// Card sort (his words of 28 Nov 2026), regression cases with made-up matters: his own code work is on its matter's
// page only, with no Start; a promise beside it is what the card asks; with no reading a due day alone blocks.
const REFACTOR = {
  ...OWN,
  at: "2026-10-22T09:00:00.000Z",
  ref: "obs_000000000086",
  text: "Refactor the invoice exporter",
};
const hiddenByMatter = {
  matterGateOf: (id: string) => (id === MATTER.id ? "hidden" : undefined),
} as const;

test("card sort: a matter-hidden matter is on its matter's page only, with no Start", () => {
  const solo = { matters: [{ ...MATTER, openSteps: [REFACTOR, WAIT] }] };
  const [card] = moves({ ...solo, ...hiddenByMatter });
  expect(card).toMatchObject({ subject: REFACTOR.ref });
  expect(card?.[HOW_ASKED]?.isMoveHidden).toBe(true);
  // Never on the wire: `openingPart` says where it stands.
  expect(JSON.stringify(card)).not.toContain("isMoveHidden");
  const request = card as RequestForOwner;
  expect(isInboxRequestForOwner(request)).toBe(false);
  expect(requestsOnMatterOf([request], MATTER.id)).toHaveLength(1);
  expect(idsOf(card)).toEqual(["done", "not-yet", "drop"]);
  // Not hidden: asked as before.
  expect(moves(solo)[0]?.[HOW_ASKED]?.isMoveHidden).toBe(false);
});

// Regression case preferences-ask-within-days: his step asked him 3 days ahead whatever he said; his `askWithinDays`
// moves when it blocks his inbox, 0 only on its day.
test("preferences-ask-within-days: his step blocks from his `askWithinDays` before its due day", () => {
  const dueIn = (days: number) => ({
    matters: [
      {
        ...MATTER,
        openSteps: [{ ...OWN, when: daysBefore("2026-11-28", -days) }],
      },
    ],
    today: "2026-11-28",
  });
  const blocks = (over: Partial<RequestInputs>) =>
    moves(over)[0]?.[HOW_ASKED]?.isBlocking;
  expect(blocks(dueIn(5))).toBe(false);
  expect(blocks({ ...dueIn(5), askWithinDays: 5 })).toBe(true);
  expect(blocks({ ...dueIn(6), askWithinDays: 5 })).toBe(false);
  expect(blocks({ ...dueIn(1), askWithinDays: 0 })).toBe(false);
  expect(blocks({ ...dueIn(0), askWithinDays: 0 })).toBe(true);
});

// Regression case private-matter-never-in-inbox: a private matter's move was on its page only, so he could never clean it up.
test("private-matter-never-in-inbox: a quiet matter's card is in his inbox, after the rest, never blocking, with no Start", () => {
  const solo = {
    matters: [{ ...MATTER, openSteps: [{ ...OWN, when: "2026-11-29" }] }],
    today: "2026-11-28",
  };
  const [quiet] = moves({ ...solo, matterGateOf: () => "quiet" });
  const [loud] = moves(solo);
  expect(isInboxRequestForOwner(quiet as RequestForOwner)).toBe(true);
  // Due tomorrow, yet never in his `now` part nor the badge: done or still on.
  expect(openingPartOf(quiet as RequestForOwner)).toBe("done");
  expect(openingPartOf(loud as RequestForOwner)).toBe("now");
  expect(idsOf(quiet)).toEqual(["done", "not-yet", "drop"]);
  // After every other card, however long it waited.
  const order = inboxOrderOf(
    [
      { ...(quiet as RequestForOwner), day: "2026-01-01", ref: "quiet" },
      { ...(loud as RequestForOwner), day: "2026-11-01", ref: "loud" },
    ],
    new Date("2026-11-01")
  );
  expect(order.map((c) => c.ref)).toEqual(["loud", "quiet"]);
  // Under "Still yours to do?", the matter's latest evidence, linked: newer than the step it asks.
  const [told] = moves({
    ...solo,
    lines: [line({ id: WAIT.ref, unit: "unit_000000000009" })],
    matterGateOf: () => "quiet",
    titles: new Map([["unit_000000000009", "Noor"]]),
  });
  expect(told?.context).toContain(
    `Last mentioned [21 Oct, in your chat with Noor](life:${WAIT.ref}).`
  );
  // A step that stands on its message (no observation) is linked too, without a chat name.
  const msg = "msg:whatsapp|m1";
  const [bare] = moves({
    ...solo,
    matterGateOf: () => "quiet",
    matters: [{ ...solo.matters[0], steps: [OWN, { ...WAIT, ref: msg }] }],
  } as never);
  expect(bare?.context).toContain(`Last mentioned [21 Oct](life:${msg}).`);
  // Never assigned automatically, even with no step of his.
  const hidden = isMoveHiddenOf({
    matterGateOf: () => "quiet",
    today: "2026-11-28",
  });
  expect(hidden(solo.matters[0] as never)).toBe(true);
  expect(hidden({ ...MATTER, openSteps: [WAIT] } as never)).toBe(true);
});

test("card sort: with no reading, a step due within 3 days blocks; one due later does not", () => {
  const due = (when: string) =>
    moves({
      matters: [{ ...MATTER, openSteps: [{ ...OWN, when }] }],
      today: "2026-11-28",
    }).map((c) => openingPartOf(c));
  expect(due("2026-12-01")).toEqual(["now"]);
  expect(due("2026-12-02")).toEqual(["done"]);
});

test("a card due today counts in deadlinesToday on its day", () => {
  setSystemTime(new Date("2026-11-18T05:00:00.000Z"));
  try {
    const [card] = moves({
      matters: [{ ...MATTER, openSteps: [{ ...OWN, when: "2026-11-18" }] }],
    });
    const counts = inboxOf([card as RequestForOwner], clock(), zoneNow());
    expect(counts.deadlinesToday).toBe(1);
  } finally {
    setSystemTime();
  }
});

test("a card's due day and the inbox count use the new zone before the historical day cut", () => {
  const saved = readFileSync(ZONES, "utf8");
  const now = new Date("2026-11-30T20:00:00.000Z");
  try {
    noteZones([
      { from: "2026-11-29T00:00:00.000Z", tz: "Asia/Bangkok" },
      { from: "2026-12-01T17:00:00.000Z", tz: "America/Los_Angeles" },
    ]);
    const [card] = moves({
      matters: [{ ...MATTER, openSteps: [{ ...OWN, when: "2026-11-30" }] }],
      today: "2026-11-30",
    });
    expect(card?.deadline).toBe("2026-12-01T07:59:59.999Z");
    const counts = inboxOf([card as RequestForOwner], now, zoneNow());
    expect(counts.deadlinesToday).toBe(1);
  } finally {
    writeWhole(ZONES, saved);
  }
});

test("your move takes its place among every ask by deadline, then importance, then the longest waiting, after every agent's ask; the badge counts it when it blocks", () => {
  setSystemTime(new Date("2026-11-28T05:00:00.000Z"));
  const card = (
    ref: string,
    group: RequestForOwner["group"],
    over: {
      day?: string;
      deadline?: string | null;
      important?: true;
      matter?: string;
    } = {}
  ) => ({
    day: over.day ?? "2026-11-01",
    deadline: over.deadline ?? null,
    group,
    matter: { id: over.matter ?? `matter_${ref}`, important: over.important },
    ref,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    subject: null,
  });
  const list = [
    card("move-old", "your move", { day: "2026-10-01" }),
    card("move-new", "your move", { day: "2026-11-10", important: true }),
    card("move-due-later", "your move", {
      deadline: "2026-12-30T16:59:59.999Z",
      important: true,
    }),
    {
      ...card("move-due", "your move", {
        deadline: "2026-11-30T16:59:59.999Z",
        matter: "matter_shared",
      }),
      [HOW_ASKED]: { isBlocking: true, isMoveHidden: false },
    },
    card("guess", "guessed person"),
    card("request", "agent question"),
    // A name on the same important matter as a dated move: the move never rides ahead of the request with it.
    card("name", "name", { important: true, matter: "matter_shared" }),
  ];
  // His agent's ask first, even undated (his pick of 4 Dec 2026: 62 missed days of his own buried his agents' fresh
  // asks); then the dated move (its matter's name with it), the next deadline, the important one, the longest waiting.
  expect(inboxOrderOf(list, clock()).map((c) => c.ref)).toEqual([
    "request",
    "move-due",
    "name",
    "move-due-later",
    "move-new",
    "move-old",
    "guess",
  ]);
  expect(list.map((c) => openingPartOf(c))).toEqual([
    "done",
    "done",
    "done",
    "now",
    "questions",
    "now",
    "now",
  ]);
  expect(nowCountOf(list)).toBe(3);
  setSystemTime();
});

// Regression cases stack-2-admin-cover-ranked and stack-3-low-paperwork-ranked (his data, docs/evals/cases): his moves
// in his ranking's order, never by age alone. Made-up matters.
test("your move cards follow his ranking (`matterRank`), not the oldest step: a high-ranked admin step above an older low one", () => {
  const step = (n: number, day: string, text: string) => ({
    ...OWN,
    at: `${day}T09:00:00.000Z`,
    day,
    ref: `obs_00000000009${n}`,
    text,
  });
  const matter = (n: number, s: ReturnType<typeof step>) => ({
    ...MATTER,
    id: `matter_00000000009${n}`,
    newestOpenStep: s,
    openSteps: [s],
    steps: [s],
  });
  // Older, but low in his ranking: the scooter's papers; newer, high: the health cover he marked high.
  const papers = matter(1, step(1, "2026-10-25", "Register the scooter"));
  const cover = matter(2, step(2, "2026-11-01", "Find health insurance"));
  const order = (matterRank?: Map<string, number>) =>
    moves({ matterRank, matters: [papers, cover] }).map((c) => c.matter?.id);
  expect(order()).toEqual([papers.id, cover.id]);
  expect(
    order(
      new Map([
        [cover.id, 0],
        [papers.id, 40],
      ])
    )
  ).toEqual([cover.id, papers.id]);
});

test("among your move cards, his ranking beats a deadline: a low-ranked dated step goes below a high-ranked undated one", () => {
  const move = (ref: string, matterRank: number, deadline: string | null) => ({
    day: "2026-11-01",
    deadline,
    group: "your move" as const,
    matter: { id: `matter_${ref}` },
    matterRank,
    ref,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    subject: null,
  });
  const cards = [
    move("dated-low", 9, "2026-11-02T16:59:59.999Z"),
    move("undated-high", 1, null),
  ];
  const order = inboxOrderOf(cards, clock()).map((c) => c.ref);
  expect(order).toEqual(["undated-high", "dated-low"]);
});

// The owner's complaint of 28 Nov 2026: his card to pay a glazier's invoice showed no amount, no account and no bank app.
const PAY = {
  ...OWN,
  quote: "invoice 12 attached, 88 EUR please",
  ref: "obs_000000000091",
  text: "Owes Acme Glass 88 EUR, invoice 12",
};
const INVOICE_LINE =
  "Invoice attached\n[pdf invoice-12.pdf, described by Life: an invoice from Acme Glass | text: Total 88,00 EUR. Pay to IBAN FR76 3000 6000 0112 3456 7890 189 by 1 Dec]";
const payMoves = (over: Partial<RequestInputs> = {}) =>
  moves({
    matters: [{ ...MATTER, openSteps: [PAY], steps: [PAY] }],
    payWith: [
      {
        app: { name: "Test Bank", url: "https://bank.example.com/open" },
        currency: "EUR",
      },
    ],
    ...over,
  });

describe("direct payments", () => {
  test.each(["650 baht", "650-baht"])("paying %s stays his", (price) => {
    const bill = { ...OWN, text: `The ${price} bill is settled` };
    const matter = {
      ...MATTER,
      newestOpenStep: bill,
      openSteps: [bill],
      steps: [bill],
      status: "moving" as const,
    };
    // The observer marks his payment (`pays`), in whatever language it writes the step: never a word list.
    const cards = (
      text: string,
      pays: boolean,
      isHeld = false
    ): RequestForOwner[] =>
      requestsForOwnerOf({
        ...base,
        ...(isHeld && { heldByAgents: [holdOn(MATTER.id)] }),
        matters: [
          {
            ...matter,
            nextStep: { ...MATTER.nextStep, text, ...(pays && { pays }) },
          },
        ],
        today: "2026-10-22",
      });
    const [card] = cards("Payer la boutique, 650 baht.", true);
    expect(card?.group).toBe("your move");
    expect(card?.needs?.[0]?.line).toBe("650 THB");
    expect(idsOf(card)).toStrictEqual(["done", "not-yet", "drop"]);
    expect(cards("Payer la boutique.", true, true)[0]?.group).toBe("your move");
    // Regression (reads audit #3): English words alone no longer decide it.
    expect(cards("Pay the shop 650 baht.", false)[0]?.group).toBe("new matter");
    expect(cards("Check the bill.", false)[0]?.group).toBe("new matter");
  });
});

test("a your move card to pay shows the amount, his bank app and, on his app's read, the payee's IBAN as written", () => {
  const cards = payMoves();
  const [card] = withPayeeAccountsOf(cards, (step) =>
    step === PAY.ref ? INVOICE_LINE : undefined
  );
  expect(card?.needs).toEqual([
    {
      kind: "account",
      line: "FR76 3000 6000 0112 3456 7890 189",
      number: "FR76 3000 6000 0112 3456 7890 189",
      scheme: "iban",
    },
    { currency: "EUR", kind: "amount", line: "88 EUR", value: 88 },
    {
      kind: "app",
      line: "In Test Bank",
      name: "Test Bank",
      url: "https://bank.example.com/open",
    },
  ]);
  // Every other read shares the checks without it.
  expect(cards[0]?.needs?.some((n) => n.kind === "account")).toBe(false);
  // Mark step done stays its first answer: Life does not see this bank's payments.
  expect(card?.options[0]?.id).toBe("done");
});

test("a project's payment gets the project's pay-with app; a step with two amounts or none is no payment", () => {
  const lynx = {
    app: { name: "Company Bank", url: "https://company.example.com/open" },
    currency: "EUR",
    payer: "project:shop",
  };
  const [card] = payMoves({
    payerOf: () => "project:shop",
    payWith: [
      {
        app: { name: "Test Bank", url: "https://bank.example.com/open" },
        currency: "EUR",
      },
      lynx,
    ],
  });
  expect(card?.needs?.map((n) => n.line)).toEqual([
    "88 EUR",
    "In Company Bank",
  ]);
  const ambiguous = ["Pay 40 EUR or 50 EUR", "650-baht fee or 700 THB"];
  for (const text of [...ambiguous, "650 bahtsized", "Call the glazier"]) {
    const step = { ...PAY, quote: text, text };
    const matters = [{ ...MATTER, openSteps: [step], steps: [step] }];
    const [none] = payMoves({ matters });
    expect(none?.needs).toEqual([]);
  }
});

test("your-move-quote-names-its-message (#2532): a step made from a message quotes its sender, channel and day, opening that message; a read line names its speaker too", () => {
  const Msg = "msg:whatsapp|wamid-kit-1";
  const step = {
    ...OWN,
    by: "unknown:Kit",
    channel: "whatsapp",
    day: "2026-12-07",
    quote: "can you send the deposit today?",
    ref: Msg,
  };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [step], steps: [step] }],
  });
  expect(card?.context).toEndWith(
    "> can you send the deposit today?\n\n*[Kit, WhatsApp, 7 Dec](life:msg:whatsapp|wamid-kit-1)*"
  );
  expect(card?.lifeLinks).toEqual([{ kind: "message", ref: Msg }] as never);
  // His own message: "You"; no sender kept (a message that couldn't be opened): its channel and day alone.
  const [his] = moves({
    matters: [
      {
        ...MATTER,
        openSteps: [{ ...step, by: OWNER }],
        steps: [{ ...step, by: OWNER }],
      },
    ],
  });
  expect(his?.context).toContain("*[You, WhatsApp, 7 Dec](life:");
  const { by: _, ...unsent } = step;
  const [bare] = moves({
    matters: [{ ...MATTER, openSteps: [unsent], steps: [unsent] }],
  });
  expect(bare?.context).toContain("*[WhatsApp, 7 Dec](life:");
  // A step on a line Life read: who said it, where and when, opening its unit.
  const read = line({
    id: OWN.ref,
    quote: OWN.quote,
    speaker: "unknown:Kit",
    unit: "unit_000000000009",
  });
  const [onLine] = moves({
    lines: [read],
    where: new Map([
      [
        "unit_000000000009",
        { at: read.date, channel: "whatsapp", isHeard: false },
      ],
    ]),
  });
  expect(onLine?.context).toContain("*[Kit, WhatsApp, ");
  expect(onLine?.context).toContain("](life:unit_000000000009)*");
});

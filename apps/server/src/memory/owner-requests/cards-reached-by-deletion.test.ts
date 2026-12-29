import { expect, test } from "bun:test";

import type { DeletedSources } from "./cards-reached-by-deletion";
import { cardLinesOf, cardsReachedOf } from "./cards-reached-by-deletion";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

// Which cards a deletion reaches, on made-up cards: by what each recorded it was written from, never by its words.

const FACT = "obs_0000000000a1";
const MATTER = "matter_0000000000a1";
const ASK = "entry_0000000000a1";
const WRITTEN = "2026-12-20T10:00:00.000Z";

type Over = Partial<SubmittedRequestForOwner>;
const card = (id: string, over: Over = {}): SubmittedRequestForOwner => ({
  context: "",
  kind: "asked",
  links: [],
  schemaVersion: 3,
  agent: "planner",
  asker: "planner",
  at: WRITTEN,
  deadline: "2026-12-30T10:00:00.000Z",
  draft: {
    channel: "whatsapp",
    chat: "chat-1",
    text: "See you at the pier",
    to: "Kit",
  },
  id,
  onSilence: "wait",
  options: [{ id: "send", label: "Send", outgoing: true }],
  question: "Send this?",
  state: "open",
  title: "Tell Kit",
  ...over,
});
const draft = (over: Partial<NonNullable<Over["draft"]>>) => ({
  channel: "whatsapp",
  chat: "chat-1",
  text: "See you at the pier",
  to: "Kit",
  ...over,
});

const gone = (over: Partial<DeletedSources> = {}): DeletedSources => ({
  asks: new Set(),
  matters: new Map(),
  refs: new Set([FACT]),
  ...over,
});
const reachedIds = (cards: SubmittedRequestForOwner[], g = gone()) =>
  cardsReachedOf(cards, g).reached.map((d) => d.id);

test("each record of what a card was written from reaches it; the same words, unrecorded, never do", () => {
  const message = gone({ refs: new Set(["msg:whatsapp|m1"]) });
  expect(
    reachedIds([card("dec_a", { context: `[It](life:${FACT})` })])
  ).toEqual(["dec_a"]);
  expect(reachedIds([card("dec_a", { subject: FACT })])).toEqual(["dec_a"]);
  for (const over of [
    { onMessage: "m1" },
    { replacesMessage: "m1" },
    { forwards: { digest: "d1", message: "m1" } },
  ]) {
    expect(
      reachedIds([card("dec_a", { draft: draft(over) })], message)
    ).toEqual(["dec_a"]);
  }
  // The same id on another network is another message.
  expect(
    reachedIds(
      [
        card("dec_a", {
          draft: draft({ channel: "telegram", onMessage: "m1" }),
        }),
      ],
      message
    )
  ).toEqual([]);
  expect(
    reachedIds(
      [card("dec_a", { answersAsk: ASK })],
      gone({ asks: new Set([ASK]) })
    )
  ).toEqual(["dec_a"]);
  expect(reachedIds([card("dec_a")])).toEqual([]);
});

test("a card on the matter goes when the deleted source was said before it was asked, not when it was said after", () => {
  const on = [card("dec_a", { matter: MATTER })];
  const said = (at: string) =>
    gone({ matters: new Map([[MATTER, Date.parse(at)]]) });
  expect(reachedIds(on, said("2026-12-20T09:59:00.000Z"))).toEqual(["dec_a"]);
  expect(reachedIds(on, said("2026-12-20T10:01:00.000Z"))).toEqual([]);
  // The matter itself named: whenever.
  expect(
    reachedIds(on, gone({ matters: new Map([[MATTER, -Infinity]]) }))
  ).toEqual(["dec_a"]);
});

test("one draft through its whole chain: a revision, a merge and what a send left, both ways", () => {
  const cards = [
    card("dec_1", { context: `[It](life:${FACT})`, state: "withdrawn" }),
    card("dec_2", { revises: "dec_1", state: "withdrawn" }),
    card("dec_3", { merges: "dec_2", state: "answered" }),
    card("dec_4", { remainderOf: "dec_3" }),
    card("dec_5"),
  ];
  const { reached, withdrawn } = cardsReachedOf(cards, gone());
  expect(reached.map((d) => d.id)).toEqual([
    "dec_1",
    "dec_2",
    "dec_3",
    "dec_4",
  ]);
  expect(withdrawn.map((d) => d.id)).toEqual(["dec_4"]);
});

test("what he typed goes only when he names it", () => {
  const typed = card("dec_a", {
    asker: "owner",
    context: `[It](life:${FACT})`,
    origin: "typed",
  });
  expect(reachedIds([typed])).toEqual([]);
  expect(reachedIds([typed], gone({ refs: new Set(["dec_a"]) }))).toEqual([
    "dec_a",
  ]);
});

test("what is counted is what goes: every state still his to send, never one sent, sending or closed", () => {
  const on = (id: string, over: Over) =>
    card(id, { context: `[It](life:${FACT})`, ...over });
  const sent: SubmittedRequestForOwner["answer"] = {
    at: WRITTEN,
    id: "dec_sent",
    kind: "answered",
    options: ["send"],
    schemaVersion: 3,
    via: "connector",
  };
  const got = cardsReachedOf(
    [
      on("dec_open", {}),
      on("dec_waiting", { state: "waiting" }),
      on("dec_held", { state: "held" }),
      on("dec_back", { state: "sent_back" }),
      on("dec_sending", { answer: sent, state: "answered" }),
      on("dec_sent", {
        answer: sent,
        send: {
          at: WRITTEN,
          eventId: "m9",
          id: "dec_sent",
          kind: "sent",
          schemaVersion: 3,
        },
        state: "answered",
      }),
      on("dec_gone", { state: "withdrawn" }),
    ],
    gone()
  );
  expect(got.withdrawn.map((d) => d.id)).toEqual([
    "dec_open",
    "dec_waiting",
    "dec_held",
    "dec_back",
  ]);
  expect(got.sending.map((d) => d.id)).toEqual(["dec_sending"]);
  expect(got.reached).toHaveLength(7);
});

test("an open draft that recorded no source is named, never taken", () => {
  const { unlinked, withdrawn } = cardsReachedOf(
    [
      card("dec_unlinked"),
      card("dec_no_draft", { draft: undefined }),
      card("dec_matter", { matter: MATTER }),
      card("dec_linked", { context: "[It](life:obs_0000000000b1)" }),
      card("dec_sent", { state: "answered" }),
    ],
    gone()
  );
  expect(unlinked.map((d) => d.id)).toEqual(["dec_unlinked"]);
  expect(withdrawn).toEqual([]);
});

test("he is told in one plain sentence each", () => {
  const c = card("dec_a");
  const edited = card("dec_b", { handEditedAt: WRITTEN });
  const lines = (over: Partial<Parameters<typeof cardLinesOf>[0]>) =>
    cardLinesOf({ sending: [], unlinked: [], withdrawn: [], ...over });
  expect(lines({})).toEqual([]);
  expect(lines({ withdrawn: [c] })).toEqual(["This also withdraws 1 card."]);
  expect(lines({ withdrawn: [edited] })).toEqual([
    "This also withdraws 1 card. You edited it.",
  ]);
  expect(lines({ withdrawn: [c, edited] })).toEqual([
    "This also withdraws 2 cards. You edited 1 of them.",
  ]);
  expect(lines({ sending: [c] })).toEqual(["1 message is already being sent."]);
  expect(lines({ unlinked: [c] })).toEqual([
    "1 open draft stays. Life can’t tell if it uses this.",
  ]);
  expect(lines({ unlinked: [c, edited] })).toEqual([
    "2 open drafts stay. Life can’t tell if they use this.",
  ]);
});

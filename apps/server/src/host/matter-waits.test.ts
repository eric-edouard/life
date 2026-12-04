import { expect, test } from "bun:test";
import { onWaitMatched } from "../memory/attention-state";
import type { AttentionMatter } from "../records/attention";
import { matchesOf, sinceAfterOf, waitingOf } from "./matter-waits";

// The code that runs matters' waits (plan step 3): made-up chats and amounts.

const SINCE = "2026-11-28T10:00:00.000Z";

const matter = (
  id: string,
  events: NonNullable<AttentionMatter["wait"]>["events"],
  ends = false
) =>
  ({
    id,
    state: "open",
    wait: { ends, events, expects: "a fact", since: SINCE },
  }) as unknown as AttentionMatter;

const message = (chat: string, at: string, id = `${chat}-${at}`) => ({
  matchable: { channel: "whatsapp", chat, fromMe: false, text: "on my way" },
  source: { at, channel: "whatsapp", sourceRef: `msg:whatsapp|${id}` },
});

const payment = (eur: number, id: string) => ({
  matchable: {
    channel: "payments",
    isNamedOnly: true,
    quantities: { eur_out: eur },
  },
  source: { at: "2026-11-29T08:00:00.000Z", sourceRef: `payments:${id}` },
});

const DEPOSIT = [
  {
    above: 249.995,
    below: 250.005,
    channels: ["payments"],
    from_me: false,
    quantity: "eur_out",
  },
];

test("a matter's wait matches the first event from its chat at or after its since, never an earlier one or another chat", () => {
  const waiting = waitingOf([
    matter("matter_000000000001", [{ chat: "chat-locksmith", from_me: false }]),
  ]);
  const found = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T09:00:00.000Z"),
    message("chat-other", "2026-11-28T11:00:00.000Z"),
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
    message("chat-locksmith", "2026-11-28T13:00:00.000Z", "r2"),
  ]);
  expect(found.get("matter_000000000001")?.source.sourceRef).toBe(
    "msg:whatsapp|r1"
  );
});

test("silence matches nothing; a payment by its amount settles one matter only, and never one already claimed", () => {
  const waiting = waitingOf([
    matter("matter_000000000002", DEPOSIT, true),
    matter("matter_000000000003", DEPOSIT, true),
  ]);
  expect(matchesOf(waiting, []).size).toBe(0);
  const one = matchesOf(waiting, [payment(250, "p1"), payment(80, "p2")]);
  expect([...one.keys()]).toEqual(["matter_000000000002"]);
  const two = matchesOf(waiting, [payment(250, "p1"), payment(250, "p3")]);
  expect(two.get("matter_000000000003")?.source.sourceRef).toBe("payments:p3");
  const claimed = matchesOf(
    waiting,
    [payment(250, "p1")],
    new Set(["payments:p1"])
  );
  expect(claimed.size).toBe(0);
});

test("one message answers every matter waiting on its chat; a closed matter waits for nothing", () => {
  const waiting = waitingOf([
    matter("matter_000000000004", [{ chat: "chat-locksmith", from_me: false }]),
    matter("matter_000000000005", [{ chat: "chat-locksmith", from_me: false }]),
    {
      ...matter("matter_000000000006", [
        { chat: "chat-locksmith", from_me: false },
      ]),
      state: "done",
    },
  ]);
  const found = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
  ]);
  expect([...found.keys()]).toEqual([
    "matter_000000000004",
    "matter_000000000005",
  ]);
});

test("a payment booked without an instant matches a wait begun the same day, by day; never one begun after it", () => {
  const waiting = waitingOf([matter("matter_000000000007", DEPOSIT, true)]);
  const dateOnly = (day: string) => ({
    ...payment(250, `d-${day}`),
    source: { at: `${day}T00:00:00.000Z`, sourceRef: `payments:d-${day}` },
    when: { day },
  });
  expect(matchesOf(waiting, [dateOnly("2026-11-27")]).size).toBe(0);
  expect(
    matchesOf(waiting, [dateOnly("2026-11-28")]).get("matter_000000000007")
      ?.source.sourceRef
  ).toBe("payments:d-2026-11-28");
});

test("a wait that does not end its matter holds past the event it matched: a payment read again each beat matches once", () => {
  const AT = "2026-11-29T09:00:00.000Z";
  const opts = { at: AT, policyHash: "p" };
  const dateOnly = {
    ...payment(250, "d1"),
    source: { at: "2026-11-29T00:00:00.000Z", sourceRef: "payments:d1" },
    when: { day: "2026-11-29" },
  };
  for (const e of [payment(250, "p1"), dateOnly]) {
    const m = matter("matter_000000000008", DEPOSIT);
    const first = matchesOf(waitingOf([m]), [e]).get(m.id);
    expect(first?.source.sourceRef).toBe(e.source.sourceRef);
    const next =
      first &&
      onWaitMatched(m, first.source, { ...opts, after: sinceAfterOf(first) });
    expect(next?.nextCheck).toBe(AT);
    // The observer reread it (not due any more); the next read of payments still lists it.
    const reread = {
      ...next,
      nextCheck: "2026-11-30T09:00:00.000Z",
    } as AttentionMatter;
    expect(matchesOf(waitingOf([reread]), [e]).size).toBe(0);
  }
});

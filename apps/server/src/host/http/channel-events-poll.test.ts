import { afterEach, expect, setSystemTime, test } from "bun:test";

import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { pollChannelEvents } from "../../events/channel-events-poll";
import type { CallPayload } from "../../events/ended-calls";
import {
  paymentsChannelOf,
  placesChannelOf,
} from "../../events/event-channels";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import type { Payment } from "../../payments/contract";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import type { Stay } from "../../voice-server/voice-server-places";
import { listEvents } from "./event-poll";

// The connector's calls, payments and arrivals: each polls past its cursor, once per event, by the same filters as a
// agent service wait; facts only. Made-up payments and calls.

afterEach(() => setSystemTime());

const START = Date.parse("2026-11-20T10:00:00Z");

/** A payment of today, out unless `eur` is positive. */
const payment = (over: Partial<Payment>): Payment => ({
  amount: -620,
  category: "travel",
  currency: "EUR",
  date: clock().toISOString().slice(0, 10),
  eur: -620,
  id: "t1",
  merchant: "Test Airline",
  note: "flight to Testville",
  paidAt: clock().toISOString(),
  spending: true,
  ...over,
});

function money() {
  const list: Payment[] = [];
  const state: { why: string } = { why: "" };
  const channels = [
    paymentsChannelOf(() => ({
      ...PAYMENTS_FIXTURE,
      between: (from: string, to: string) =>
        state.why
          ? Promise.reject(new Error(state.why))
          : Promise.resolve(list.filter((p) => p.date >= from && p.date <= to)),
    })),
  ];
  const poll = async (args: Record<string, unknown>, cursor: string | null) =>
    await pollChannelEvents(
      { arguments: args, cursor, name: "payment.booked" },
      () => NO_DELETIONS,
      channels
    );
  return { list, poll, state };
}

test("payment.booked: a first poll marks what is there; a new payment comes once, an earlier day's never", async () => {
  setSystemTime(START);
  const { list, poll } = money();
  list.push(payment({ id: "before" }));
  const first = await poll({ above: 500, quantity: "eur_out" }, null);
  expect(first.events).toEqual([]);
  setSystemTime(START + HOUR);
  list.push(
    payment({ id: "big" }),
    payment({ amount: -40, eur: -40, id: "small" }),
    // A statement imported late: booked yesterday, before the wait began.
    payment({
      date: iso(START - DAY).slice(0, 10),
      id: "old",
      paidAt: undefined,
    })
  );
  const second = await poll({ above: 500, quantity: "eur_out" }, first.cursor);
  expect(second.events.map((e) => e.eventId)).toEqual(["payments:big"]);
  expect(second.events[0]?.data).not.toHaveProperty("merchant");
  expect(JSON.stringify(second.events)).not.toContain("Testville");
  const third = await poll({ above: 500, quantity: "eur_out" }, second.cursor);
  expect(third.events).toEqual([]);
});

test("payment.booked: one known only by its day, synced late on the wait's first day, still comes", async () => {
  setSystemTime(START);
  const { list, poll } = money();
  const first = await poll({ text_matches: "airline" }, null);
  setSystemTime(START + 2 * HOUR);
  list.push(payment({ id: "late", paidAt: undefined }));
  const next = await poll({ text_matches: "airline" }, first.cursor);
  expect(next.events.map((e) => e.eventId)).toEqual(["payments:late"]);
});

test("payment.booked: a read that fails hands nothing and keeps the cursor; a failed first poll keeps none", async () => {
  setSystemTime(START);
  const { list, poll, state } = money();
  state.why = "money tx: timed out";
  expect((await poll({}, null)).cursor).toBeNull();
  state.why = "";
  const first = await poll({}, null);
  state.why = "money tx: timed out";
  setSystemTime(START + MIN);
  list.push(payment({ id: "during" }));
  const failed = await poll({}, first.cursor);
  expect(failed).toMatchObject({ cursor: first.cursor, events: [] });
  state.why = "";
  const back = await poll({}, failed.cursor);
  expect(back.events.map((e) => e.eventId)).toEqual(["payments:during"]);
});

test("payment.booked: a seen id is kept while any read could return it, never by this read alone", async () => {
  setSystemTime(START);
  const { list, poll } = money();
  const first = await poll({}, null);
  setSystemTime(START + MIN);
  list.push(payment({ id: "once" }));
  const got = await poll({}, first.cursor);
  expect(got.events).toHaveLength(1);
  // The money app answers empty for a while, then with the payment again: it is not handed twice.
  const kept = list.splice(0);
  const empty = await poll({}, got.cursor);
  list.push(...kept);
  expect((await poll({}, empty.cursor)).events).toEqual([]);
  // Past every look-back, the id goes from the cursor.
  setSystemTime(START + 40 * DAY);
  const late = await poll({}, empty.cursor);
  expect(late.cursor).not.toBeNull();
  const decoded: unknown = JSON.parse(
    Buffer.from(late.cursor ?? "", "base64url").toString()
  );
  expect(decoded).toMatchObject({ seen: {} });
});

test("payment.booked: a message's keys or a place are refused, as an agent service wait's", async () => {
  setSystemTime(START);
  const { poll } = money();
  await expect(poll({ person: "Test Ana" }, null)).rejects.toThrow();
  await expect(poll({ latitude: 1, longitude: 1 }, null)).rejects.toThrow();
  await expect(poll({ above: 5 }, null)).rejects.toThrow(
    "`above` and `below` need a `quantity`"
  );
});

/** A WhatsApp call in chat `chat` that ended at `until`. */
const call = (
  id: string,
  until: number,
  chat = "1@s.whatsapp.net"
): CallPayload => ({
  at: iso(until - 5 * MIN),
  chat,
  id,
  people: [],
  person: null,
  source: "whatsapp",
  until: iso(until),
  video: false,
});

test("call.ended: a call in the chat named comes once its words are heard, with its turn refs", async () => {
  const { sources } = settings();
  setSettings({ sources: ["whatsapp"] });
  try {
    setSystemTime(START);
    const calls: CallPayload[] = [call("before", START - HOUR)];
    const heard = new Set<string>();
    const poll = async (
      cursor: string | null,
      args: Record<string, unknown> = { chat: "1@s.whatsapp.net" }
    ) =>
      await pollChannelEvents(
        { arguments: args, cursor, name: "call.ended" },
        () => NO_DELETIONS,
        [],
        () => calls,
        (events) =>
          Promise.resolve(
            events.flatMap((e) =>
              e.call && heard.has(e.call.id)
                ? [
                    {
                      ...e,
                      payload: {
                        ...e.call,
                        recordings: [
                          {
                            conversation: "c1",
                            lastAt: "2026-11-18T09:09:00.000Z",
                            turn: "turn:t1",
                            turns: 3,
                          },
                        ],
                      },
                    },
                  ]
                : []
            )
          )
      );
    const first = await poll(null);
    setSystemTime(START + HOUR);
    calls.push(
      call("new", START + 30 * MIN),
      call("other", START + 30 * MIN, "2@s.whatsapp.net")
    );
    const unheard = await poll(first.cursor);
    expect(unheard.events).toEqual([]);
    heard.add("new");
    const got = await poll(unheard.cursor);
    expect(got.events.map((e) => [e.eventId, e.data])).toEqual([
      [
        "new.ended",
        expect.objectContaining({
          recordings: [
            {
              conversation: "c1",
              lastAt: "2026-11-18T09:09:00.000Z",
              turn: "turn:t1",
              turns: 3,
            },
          ],
          until: iso(START + 30 * MIN),
        }),
      ],
    ]);
    expect((await poll(got.cursor)).events).toEqual([]);
    await expect(poll(null, { text_matches: "hi" })).rejects.toThrow();
    // A call's group or 1:1 is a key the poll takes, as an agent service wait does.
    await expect(
      poll(null, { chat: "1@s.whatsapp.net", is_group: false })
    ).resolves.toBeDefined();
  } finally {
    setSettings({ sources });
  }
});

test("events/list names calls, payments and arrivals", () => {
  const names = listEvents().events.map((e) => e.name);
  for (const name of ["call.ended", "payment.booked", "stay.arrived"]) {
    expect(names).toContain(name);
  }
});

test("stay.arrived: an arrival near the point named comes once, its coordinates and never the place's name", async () => {
  setSystemTime(START);
  const stays: Stay[] = [];
  const at = (latitude: number, place: string): Stay => ({
    arrivedAt: clock().toISOString(),
    latitude,
    leftAt: null,
    longitude: 2,
    place,
  });
  const channels = [placesChannelOf(() => Promise.resolve(stays))];
  const poll = async (cursor: string | null) =>
    await pollChannelEvents(
      {
        arguments: { latitude: 1, longitude: 2, radius_m: 200 },
        cursor,
        name: "stay.arrived",
      },
      () => NO_DELETIONS,
      channels
    );
  const first = await poll(null);
  setSystemTime(START + 10 * MIN);
  stays.push(at(1.0001, "Test Site"), at(1.1, "Test Elsewhere"));
  const got = await poll(first.cursor);
  expect(got.events).toHaveLength(1);
  expect(got.events[0]?.data).toMatchObject({ latitude: 1.0001, longitude: 2 });
  expect(JSON.stringify(got.events)).not.toContain("Test Site");
  expect((await poll(got.cursor)).events).toEqual([]);
});

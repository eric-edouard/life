import { expect, test } from "bun:test";

import { iso, MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { dayStart } from "../time/zone-store";
import { messageUnits } from "./build-units";
import { callLine, callSpanOf, callWindowsOf } from "./call-line";

test("conflicting call clocks keep both possible windows and the same stored unit hash", () => {
  const at = "2026-10-09T10:00:00.000Z";
  const phoneCall = { history: null, seconds: 60, video: false };
  const history = { at: "2026-10-09T11:00:00.000Z", seconds: 60 };
  const event: SourceEvent = {
    at,
    chat: "room",
    fromMe: true,
    id: "whatsapp:room/test-call",
    phoneCall,
    sender: "owner",
    source: "whatsapp",
    text: "",
  };
  const conflict = { ...event, phoneCall: { ...phoneCall, history } };
  expect(callWindowsOf(conflict).map((w) => w.at)).toEqual([at, history.at]);
  expect(callSpanOf(conflict)).toBeUndefined();
  expect(callLine(conflict)).toContain("differs");
  const [built] = messageUnits([conflict], () => null);
  expect(built?.text).toContain("differs");
  expect(built?.unit.end).toBe(at);
  expect(callSpanOf(event)).toBeUndefined();
  expect(callLine(event)).toContain("timing unverified");
  expect(
    callSpanOf({ ...event, phoneCall: { ...phoneCall, history: null } })
  ).toBeUndefined();
  expect(
    callSpanOf({
      ...event,
      fromMe: false,
      phoneCall: { ...phoneCall, history: { ...history, at } },
    })?.at
  ).toBe(at);
  expect(messageUnits([conflict], () => null)[0]?.unit.hash).toBe(
    messageUnits([event], () => null)[0]?.unit.hash
  );
});

test("a supported WhatsApp recording cut uses only the shared positive interval", () => {
  const call: SourceEvent = {
    at: "2026-10-09T10:00:00.000Z",
    chat: "room",
    fromMe: true,
    id: "whatsapp:room/intersection",
    phoneCall: {
      history: { at: "2026-10-09T10:00:00.900Z", seconds: 59 },
      seconds: 60,
      video: false,
    },
    sender: "owner",
    source: "whatsapp",
    text: "",
  };
  expect(callSpanOf(call)).toEqual({
    at: "2026-10-09T10:00:00.900Z",
    until: "2026-10-09T10:00:59.900Z",
  });
  for (const [seconds, nativeSeconds] of [
    [0, 60],
    [60, 0],
  ] as const) {
    const event = {
      ...call,
      phoneCall: {
        history: {
          at: "2026-10-09T10:00:00.900Z",
          seconds: nativeSeconds,
        },
        seconds,
        video: false,
      },
    };
    expect(callSpanOf(event)).toBeUndefined();
    expect(callWindowsOf(event)).toHaveLength(1);
    expect(callLine(event)).toContain("outcome differs");
    expect(callLine(event)).not.toContain("not picked up");
  }
});

test("a call ends after midnight without expanding its chat day's source bounds", () => {
  const midnight = dayStart("2026-10-10").getTime();
  const at = iso(midnight - 5 * MIN);
  const call: SourceEvent = {
    at,
    chat: "room",
    fromMe: true,
    id: "whatsapp:room/overnight",
    phoneCall: {
      history: { at, seconds: 20 * 60 },
      seconds: 20 * 60,
      video: false,
    },
    sender: "owner",
    source: "whatsapp",
    text: "",
  };
  const message = {
    ...call,
    at: iso(midnight + 5 * MIN),
    id: "whatsapp:room/next-day",
    phoneCall: undefined,
    text: "Still here",
  };
  expect(callSpanOf(call)?.until).toBe(iso(midnight + 15 * MIN));
  const built = messageUnits([call, message], () => null);
  expect(built.map((b) => [b.unit.end, b.unit.refs])).toEqual([
    [at, [call.id]],
    [message.at, [message.id]],
  ]);
});

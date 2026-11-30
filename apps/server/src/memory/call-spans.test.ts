import { expect, test } from "bun:test";
import type { SourceEvent } from "../records/source";
import { callLine, callSpanOf, callWindowsOf, messageUnits } from "./units";

test("conflicting call clocks keep both possible windows and the same stored unit hash", () => {
  const at = "2026-10-09T10:00:00.000Z";
  const phoneCall = { seconds: 60, video: false };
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
  expect(messageUnits([event], () => null)[0]?.unit.end).toBe(
    "2026-10-09T10:01:00.000Z"
  );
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

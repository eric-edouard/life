import { expect, test } from "bun:test";

import type { SourceEvent } from "../../records/source";
import { messageUnits } from "./build-units";
import { isAnsweredCall } from "./call-line";

// A phone call's line in its chat (`callLine`, `storedCallLine`) and whether it counts as answered (`isAnsweredCall`).

const call = (
  phoneCall: SourceEvent["phoneCall"],
  over: Partial<SourceEvent> = {}
): SourceEvent => ({
  at: "2026-10-09T10:00:00.000Z",
  chat: "!chat:matrix",
  fromMe: false,
  id: "line:!chat/1",
  phoneCall,
  sender: "+33600000002",
  source: "line",
  text: "",
  ...over,
});

const CALL_SPAN = /: \(audio call \d\d:\d\d–\d\d:\d\d, 2 h 38 min\)$/;
const CALL_MESSAGE = /^\(audio call .+, 2 h 38 min\)$/;
const CALL_MISSED = /\(video call at \d\d:\d\d, not picked up\)$/;
const CALL_ON = /, no end seen\)$/;
const CALL_SHORT = /, 45 s\)$/;

test("a phone call is a line of its chat: its kind and span, or that no one picked up; two calls' lines differ", () => {
  const unitOf = (at: string, phoneCall: SourceEvent["phoneCall"]) =>
    messageUnits([call(phoneCall, { at })], () => null)[0];
  const long = unitOf("2026-10-09T10:00:00.000Z", {
    seconds: 9480,
    video: false,
  });
  expect(long?.text).toMatch(CALL_SPAN);
  expect(long?.messages[0]?.text).toMatch(CALL_MESSAGE);
  const missed = unitOf("2026-10-09T10:00:00.000Z", {
    seconds: 0,
    video: true,
  });
  const later = unitOf("2026-10-09T11:00:00.000Z", { seconds: 0, video: true });
  expect(missed?.text).toMatch(CALL_MISSED);
  expect(missed?.unit.hash).toBeDefined();
  expect(missed?.unit.hash).not.toBe(later?.unit.hash);
  expect(unitOf("2026-10-09T10:00:00.000Z", { video: false })?.text).toMatch(
    CALL_ON
  );
  expect(
    unitOf("2026-10-09T10:00:00.000Z", { seconds: 45, video: false })?.text
  ).toMatch(CALL_SHORT);
});

// call-answered-elsewhere (#2252): a WhatsApp call he picked up on his phone has no length on the Mac (0 s, like a
// missed one), so memory read it "not picked up" and closeness counted it missed. Its line says it was picked up, it
// counts as answered, and its stored line (the hash's) stays as it was, so no day is read again.
test("call-answered-elsewhere: a WhatsApp call he picked up on another device reads picked up and counts as answered", () => {
  const at = "2026-10-09T10:00:00.000Z";
  const event = (answeredElsewhere?: true) =>
    call(
      {
        ...(answeredElsewhere && { answeredElsewhere }),
        history: { at, seconds: 0 },
        seconds: 0,
        video: true,
      },
      { source: "whatsapp" }
    );
  const [taken] = messageUnits([event(true)], () => null);
  const [missed] = messageUnits([event()], () => null);
  expect(taken?.text).toContain("picked up on another device");
  expect(taken?.text).not.toMatch(CALL_MISSED);
  expect(missed?.text).toMatch(CALL_MISSED);
  expect(taken?.unit.hash).toBeDefined();
  expect(taken?.unit.hash).toBe(missed?.unit.hash);
  expect(isAnsweredCall(event(true))).toBe(true);
  expect(isAnsweredCall(event())).toBe(false);
});

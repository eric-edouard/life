import { expect, test } from "bun:test";
import type { SourceEvent } from "../records/source";
import { messageUnits } from "./units";

const msg = (more: Partial<SourceEvent>): SourceEvent => ({
  at: "2026-12-09T12:00:00.000Z",
  chat: "+15550001111",
  fromMe: false,
  id: "imessage:reaction",
  sender: "+15550001111",
  source: "imessage",
  text: "",
  ...more,
});

test("imessage-tapbacks-as-reactions: tapbacks and removals stay out of memory units", () => {
  const reaction = msg({
    isReaction: true,
    source: "imessage",
    text: "Liked “Lunch”",
  });
  expect(
    messageUnits(
      [reaction, { ...reaction, text: "Removed a like from “Lunch”" }],
      () => null
    )
  ).toEqual([]);
  const message = { ...reaction, isReaction: undefined, text: "Lunch" };
  expect(messageUnits([message, reaction], () => null)).toEqual(
    messageUnits([message], () => null)
  );
});

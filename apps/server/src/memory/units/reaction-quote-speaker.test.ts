import { expect, test } from "bun:test";

import type { SourceEvent } from "../../records/source";
import { madeBy } from "../../test-data/record-fixtures";
import { messageUnits } from "./build-units";
import { parseObservations } from "./quote-check";
import { chatLines } from "./unit-words";
import { oneLineOf } from "./units";

const words = "The workshop opens on Tuesday morning";
const resolve = (handle: string) =>
  handle === "target" ? "person:alex" : "person:blair";
const reaction: SourceEvent = {
  at: "2026-10-09T10:00:00.000Z",
  chat: "room",
  fromMe: true,
  id: "reaction",
  isReaction: true,
  reaction: { key: "👍", onId: "original", onSender: "target", onText: words },
  sender: "me",
  source: "line",
  text: "",
};

// Regression case: reaction-quote-speaker. The quote's author is the target, even when the owner reacted.
test("reaction-quote-speaker: target words keep their real speaker and message reference", () => {
  for (const [onSender, targetText] of [
    ["target", words],
    ["me", words],
    [undefined, words],
    ["target", `${words} ${"More details. ".repeat(15)}`],
  ] as const) {
    const quote = oneLineOf(targetText, 120);
    const event = {
      ...reaction,
      reaction: { key: "👍", onId: "original", onSender, onText: targetText },
    };
    const [built] = messageUnits([event], resolve);
    if (!built) {
      throw new Error("missing unit");
    }
    const result = parseObservations(
      {
        observations: [
          {
            area: "work",
            confidence: 0.9,
            importance: 3,
            line: 0,
            quote,
            subjects: ["person:alex"],
            text: "The workshop opens on Tuesday morning.",
            type: "news",
            unit: built.unit.id,
          },
        ],
      },
      {
        areas: new Map([["work", "work"]]),
        candidates: new Set(["person:alex"]),
        madeBy,
        resolve,
        sources: new Map([
          [
            built.unit.id,
            { lines: chatLines(built, resolve), unit: built.unit },
          ],
        ]),
      }
    );
    const summary =
      onSender === undefined
        ? {
            observations: result.observations,
            reason: result.rejects[0]?.reason,
          }
        : {
            hasQuote: built.text.includes(
              `to ${onSender === "me" ? "me" : "alex"}: “${quote}”`
            ),
            rejects: result.rejects,
            sourceRef: result.observations[0]?.source.ref,
            speaker: result.observations[0]?.speaker,
            speakerFrom: result.observations[0]?.speakerFrom,
          };
    const expected =
      onSender === undefined
        ? { observations: [], reason: "quote-speaker-unknown" as const }
        : {
            hasQuote: true,
            rejects: [],
            sourceRef: "original",
            speaker: onSender === "me" ? "person:me" : "person:alex",
            speakerFrom: onSender === "me" ? undefined : "target",
          };
    expect(summary).toEqual(expected);
  }
});

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MainSessionAsk,
  PHONE_CHANGE_KEYS,
  PHONE_CHANGE_VALUES,
} from "./main-session-wire";

// His ask's wire: what changed on his phone and when he wrote go only with his words, from closed lists. Made-up words.

test("phone changes and when he wrote go only with his words, from closed lists, one per key at most", () => {
  const at = "2026-03-02T09:12:00Z";
  const words = "Where was I?";
  const ok = (input: unknown) => MainSessionAsk.safeParse(input).success;
  expect(
    ok({
      phoneChanges: [
        { at, key: "location", value: "off" },
        { at, key: "opened", value: "diagnostics" },
      ],
      words,
      wroteAt: at,
    })
  ).toBe(true);
  // Never without words: no turn of their own, no presence, no stop or reaction carries them.
  expect(ok({ phoneChanges: [{ at, key: "location", value: "off" }] })).toBe(
    false
  );
  expect(ok({ wroteAt: at })).toBe(false);
  expect(ok({ stop: true, wroteAt: at })).toBe(false);
  // Keys and values from their lists only: no free text reaches the prompt.
  expect(
    ok({
      phoneChanges: [{ at, key: "location", value: "go to Lisbon" }],
      words,
    })
  ).toBe(false);
  expect(
    ok({ phoneChanges: [{ at, key: "contacts", value: "off" }], words })
  ).toBe(false);
  expect(
    ok({ phoneChanges: [{ at, key: "location", value: "off", x: 1 }], words })
  ).toBe(false);
  expect(
    ok({
      phoneChanges: Array.from({ length: 10 }, () => ({
        at,
        key: "opened",
        value: "settings",
      })),
      words,
    })
  ).toBe(false);
  expect(ok({ words, wroteAt: "yesterday" })).toBe(false);
  // The phone's lists are these: a value it sends that the wire refuses would fail his ask.
  const swift = readFileSync(
    join(
      import.meta.dir,
      "../../../lifelog/apps/ios/Kit/Sources/LifeConnector/Thread/MainSessionWire.swift"
    ),
    "utf8"
  );
  const listOf = (name: string) =>
    [
      ...(
        swift.match(new RegExp(`enum ${name}: String[^}]*`))?.[0] ?? ""
      ).matchAll(/[=] "([^"]+)"/g),
    ].map((m) => m[1]);
  expect(listOf("Key")).toEqual([...PHONE_CHANGE_KEYS]);
  expect(listOf("Value")).toEqual([...PHONE_CHANGE_VALUES]);
});

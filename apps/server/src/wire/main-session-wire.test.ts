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
  // Keys and values from their lists only: no free text reaches the prompt. A change it doesn't name (an older
  // phone's setting, a newer phone's key) is dropped, never his ask.
  const kept = (phoneChanges: unknown[]) =>
    MainSessionAsk.parse({ phoneChanges, words }).phoneChanges;
  expect(kept([{ at, key: "location", value: "go to Lisbon" }])).toEqual([]);
  expect(
    kept([
      { at, key: "appearance", value: "dark" },
      { at, key: "location", value: "off" },
    ])
  ).toEqual([{ at, key: "location", value: "off" }]);
  expect(kept([{ at, key: "location", value: "off", x: 1 }])).toEqual([]);
  expect(
    ok({
      phoneChanges: Array.from({ length: 21 }, () => ({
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
      "../../../voice/apps/ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift"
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

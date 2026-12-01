import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MainSessionAsk,
  PHONE_CHANGE_KEYS,
  PHONE_CHANGE_VALUES,
  PHONE_SETTINGS,
  PhoneSetting,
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
        { at, key: "thread_layout", value: "pager" },
      ],
      words,
      wroteAt: at,
    })
  ).toBe(true);
  for (const value of ["threaded", "mix"]) {
    expect(
      ok({ phoneChanges: [{ at, key: "thread_layout", value }], words })
    ).toBe(true);
  }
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
      phoneChanges: Array.from(
        { length: PHONE_CHANGE_KEYS.length + 1 },
        () => ({
          at,
          key: "opened",
          value: "settings",
        })
      ),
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

test("a phone setting takes only its own values, from one closed list that `phoneChanges` shares", () => {
  const ok = (s: unknown) => PhoneSetting.safeParse(s).success;
  expect(ok({ key: "thread_layout", value: "pager" })).toBe(false);
  expect(ok({ key: "face_id_before_send", value: "off" })).toBe(true);
  expect(ok({ key: "open_app_reminder", value: "15 min" })).toBe(true);
  // A value of another setting, an unknown key or value, a field more: refused.
  expect(ok({ key: "thread_layout", value: "dark" })).toBe(false);
  expect(ok({ key: "open_app_reminder", value: "70%" })).toBe(false);
  expect(ok({ key: "location", value: "off" })).toBe(false);
  expect(ok({ key: "thread_layout", value: "sideways" })).toBe(false);
  expect(ok({ key: "halo", value: "on", x: 1 })).toBe(false);
  for (const [key, values] of Object.entries(PHONE_SETTINGS)) {
    expect(PHONE_CHANGE_KEYS).toContain(key as never);
    for (const value of values) {
      expect(PHONE_CHANGE_VALUES).toContain(value);
    }
  }
});

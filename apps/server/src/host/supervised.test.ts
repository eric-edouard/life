import { expect, test } from "bun:test";
import { supervisedOf } from "./supervised";

test("a host keeps the archive and the watcher always, and the desk only while it is on", () => {
  expect(
    supervisedOf({ desk: false, hasVoiceKey: false, windows: false })
  ).toEqual([["archive"], ["watch"]]);
  expect(
    supervisedOf({ desk: true, hasVoiceKey: false, windows: false })
  ).toEqual([["archive"], ["watch"], ["desk"]]);
});

test("voice's server runs as a supervised command only on Windows with its key", () => {
  expect(
    supervisedOf({ desk: false, hasVoiceKey: true, windows: false })
  ).toEqual([["archive"], ["watch"]]);
  expect(
    supervisedOf({ desk: false, hasVoiceKey: false, windows: true })
  ).toEqual([["archive"], ["watch"]]);
  expect(
    supervisedOf({ desk: true, hasVoiceKey: true, windows: true })
  ).toEqual([["archive"], ["watch"], ["desk"], ["voice", "run", "server"]]);
});

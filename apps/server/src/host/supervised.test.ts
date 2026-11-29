import { expect, test } from "bun:test";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "./supervised";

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

test("the nightly runs every 30 minutes and a stopped command starts again after 5 seconds", () => {
  expect(NIGHTLY_EVERY_MINUTES).toBe(30);
  expect(RESTART_AFTER_SECONDS).toBe(5);
});

import { expect, test } from "bun:test";
import { supervisedOf } from "./supervised";

test("a host keeps the archive, the gateway and the watcher always, and the desk only while it is on", () => {
  expect(
    supervisedOf({
      desk: false,
      hasVoiceKey: false,
      payments: false,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"]]);
  expect(
    supervisedOf({
      desk: true,
      hasVoiceKey: false,
      payments: false,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["desk"]]);
});

test("voice's server runs as a supervised command only on Windows with its key", () => {
  expect(
    supervisedOf({
      desk: false,
      hasVoiceKey: true,
      payments: false,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"]]);
  expect(
    supervisedOf({
      desk: false,
      hasVoiceKey: false,
      payments: false,
      windows: true,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"]]);
  expect(
    supervisedOf({
      desk: true,
      hasVoiceKey: true,
      payments: false,
      windows: true,
    })
  ).toEqual([
    ["archive"],
    ["gateway"],
    ["watch"],
    ["desk"],
    ["voice", "run", "server"],
  ]);
});

test("the payments watcher runs only while payments are on", () => {
  expect(
    supervisedOf({
      desk: false,
      hasVoiceKey: false,
      payments: true,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["payments", "watch"]]);
});

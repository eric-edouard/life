import { expect, test } from "bun:test";

import { supervisedOf } from "./supervised";

test("a host keeps the archive, the gateway and the watcher always, chat-sync on the Mac only, and the agent service only while it is on", () => {
  expect(
    supervisedOf({
      agentService: false,
      canRunVoiceServer: false,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["chat-sync"]]);
  expect(
    supervisedOf({
      agentService: true,
      canRunVoiceServer: false,
      windows: false,
    })
  ).toEqual([
    ["archive"],
    ["gateway"],
    ["watch"],
    ["chat-sync"],
    ["agent-service"],
  ]);
  expect(
    supervisedOf({
      agentService: true,
      canRunVoiceServer: false,
      windows: true,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["agent-service"]]);
});

test("both hosts listen to calls only while told to", () => {
  for (const windows of [false, true]) {
    for (const isListening of [false, true]) {
      const commands = supervisedOf({
        agentService: false,
        callSound: isListening,
        canRunVoiceServer: false,
        windows,
      });
      expect(commands.some(([name]) => name === "call-sound")).toBe(
        isListening
      );
    }
  }
});

test("only Windows supervises the voice server when it can run", () => {
  expect(
    supervisedOf({
      agentService: false,
      canRunVoiceServer: true,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["chat-sync"]]);
  expect(
    supervisedOf({
      agentService: false,
      canRunVoiceServer: false,
      windows: true,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"]]);
  expect(
    supervisedOf({
      agentService: true,
      canRunVoiceServer: true,
      windows: true,
    })
  ).toEqual([
    ["archive"],
    ["gateway"],
    ["watch"],
    ["agent-service"],
    ["voice", "run", "server"],
  ]);
});

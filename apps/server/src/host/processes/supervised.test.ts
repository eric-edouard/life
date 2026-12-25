import { expect, test } from "bun:test";

import { supervisedOf } from "./supervised";

test("a host keeps the archive, the gateway and the watcher always, the messaging server's runner and chat-sync on Windows once a server is there, and the agent service only while it is on", () => {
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
  expect(
    supervisedOf({
      agentService: true,
      canRunVoiceServer: false,
      hasHomeserver: true,
      windows: true,
    })
  ).toEqual([
    ["archive"],
    ["gateway"],
    ["watch"],
    ["bridge", "run"],
    ["chat-sync"],
    ["agent-service"],
  ]);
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

test("only Windows supervises the local embedder when ready", () => {
  expect(
    supervisedOf({
      agentService: false,
      canRunEmbedder: true,
      canRunVoiceServer: false,
      windows: false,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"], ["chat-sync"]]);
  expect(
    supervisedOf({
      agentService: false,
      canRunEmbedder: false,
      canRunVoiceServer: false,
      windows: true,
    })
  ).toEqual([["archive"], ["gateway"], ["watch"]]);
  expect(
    supervisedOf({
      agentService: false,
      canRunEmbedder: true,
      canRunVoiceServer: false,
      windows: true,
    })
  ).toEqual([
    ["archive"],
    ["gateway"],
    ["watch"],
    ["voice", "run", "embedder"],
  ]);
});

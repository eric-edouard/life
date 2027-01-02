import { expect, test } from "bun:test";

import { pluginCapabilitiesForCli } from "./cli";

test("cli plugin allowlist loads plugins only for commands that use them", () => {
  for (const cmd of ["ask", "gateway", "memory", "move", "status", "watch"]) {
    expect(pluginCapabilitiesForCli([cmd]), cmd).toBe(true);
  }
  expect(pluginCapabilitiesForCli(["chat-sync"])).toEqual(["events"]);
  expect(pluginCapabilitiesForCli(["--flag", "chat-sync", "run"])).toEqual([
    "events",
  ]);

  for (const args of [
    [],
    ["--help"],
    ["voice", "run", "server"],
    ["voice", "status"],
    ["archive", "run"],
    ["agent-service", "run"],
    ["events", "wait", "message"],
    ["backup", "status"],
    ["bridge", "status"],
    ["settings", "list"],
    ["plugin", "list"],
    ["supervise"],
  ]) {
    expect(pluginCapabilitiesForCli(args), args.join(" ")).toBeNull();
  }
});

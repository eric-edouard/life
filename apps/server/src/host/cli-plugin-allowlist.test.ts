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
  expect(pluginCapabilitiesForCli(["agent-service", "run"])).toEqual([
    "payments",
    "source",
  ]);
  expect(
    pluginCapabilitiesForCli(["events", "wait", "payment.booked"])
  ).toEqual(["payments", "source"]);
  expect(pluginCapabilitiesForCli(["settings", "list"])).toEqual(["source"]);
  expect(pluginCapabilitiesForCli(["change-directory-entry", "{}"])).toEqual([
    "source",
  ]);

  for (const args of [
    [],
    ["--help"],
    ["voice", "run", "server"],
    ["voice", "status"],
    ["archive", "run"],
    ["backup", "status"],
    ["bridge", "status"],
    ["plugin", "list"],
    ["supervise"],
  ]) {
    expect(pluginCapabilitiesForCli(args), args.join(" ")).toBeNull();
  }
});

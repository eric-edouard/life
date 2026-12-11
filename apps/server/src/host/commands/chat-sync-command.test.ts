import { describe, expect, test as it, spyOn } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: simulate another service owner without starting a daemon
import * as locks from "../../core/lock";
import { SERVICES } from "../../core/lock";
// biome-ignore lint/performance/noNamespaceImport: explicit proof commands must not restart real bridges
import * as bridges from "../messaging/bridges";
// biome-ignore lint/performance/noNamespaceImport: assert refused run starts no producer
import * as sync from "../messaging/chat-sync";
import { buildChatSyncCommand } from "./chat-sync-command";
import { runCommander } from "./cli-output";

describe("commands chat-sync-command", (): void => {
  it("host-chat-sync-service-lock: run waits for its service hold while explicit proof commands remain unheld", async (): Promise<void> => {
    expect(SERVICES).toContain("chat-sync");
    const hold = spyOn(locks, "hold").mockRejectedValue(
      new Error("held by another process")
    );
    const start = spyOn(sync, "startChatSync").mockImplementation(
      () => () => undefined
    );
    const heal = spyOn(bridges, "healBridges").mockResolvedValue(undefined);
    const output = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(runCommander(buildChatSyncCommand, ["run"])).rejects.toThrow(
        "held by another process"
      );
      expect(hold).toHaveBeenCalledWith("chat-sync");
      expect(start).not.toHaveBeenCalled();
      hold.mockClear();
      expect(
        await runCommander(buildChatSyncCommand, [
          "join-proof",
          "--fail",
          "test proof",
        ])
      ).toBe(0);
      expect(
        await runCommander(buildChatSyncCommand, [
          "double-puppet",
          "whatsapp",
          "--remove",
        ])
      ).toBe(0);
      expect(hold).not.toHaveBeenCalled();
    } finally {
      hold.mockRestore();
      start.mockRestore();
      heal.mockRestore();
      output.mockRestore();
    }
  });
});

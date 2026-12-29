import { describe, expect, test as it, spyOn } from "bun:test";

import * as locks from "../../core/lock";
import { SERVICES } from "../../core/lock";
import * as platform from "../../core/platform";
import * as bridges from "../bridges/bridges";
import * as joins from "../bridges/portal-joins";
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
    const live = spyOn(platform, "isAppState").mockReturnValue(true);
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
      live.mockRestore();
      output.mockRestore();
    }
  });

  it("fail-recorded-where-no-life-reads: on a Mac the gate is Life's to apply, and one it never reads is refused before anything", async () => {
    const heal = spyOn(bridges, "healBridges").mockResolvedValue(undefined);
    const record = spyOn(joins, "recordPortalJoinProof");
    const join = spyOn(sync, "chatSyncDepsNow");
    const live = spyOn(platform, "isAppState").mockReturnValue(false);
    const output = spyOn(console, "log").mockImplementation(() => undefined);
    const refusal = spyOn(process.stderr, "write").mockReturnValue(true);
    const said = spyOn(process.stdout, "write").mockReturnValue(true);
    const run = (...args: string[]) => runCommander(buildChatSyncCommand, args);
    try {
      expect(await run("join-proof", "--fail", "made up")).toBe(1);
      expect(await run("join-proof", "!made-up:life.local")).toBe(1);
      expect(await run("double-puppet", "whatsapp")).toBe(1);
      expect(record).not.toHaveBeenCalled();
      expect(join).not.toHaveBeenCalled();
      live.mockReturnValue(true);
      expect(await run("join-proof", "--fail", "made up")).toBe(0);
      expect(record).toHaveBeenCalledTimes(1);
      expect(heal).not.toHaveBeenCalled();
    } finally {
      for (const spy of [heal, record, join, live, output, refusal, said]) {
        spy.mockRestore();
      }
    }
  });
});

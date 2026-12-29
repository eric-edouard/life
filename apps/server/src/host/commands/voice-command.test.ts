import { describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { MACHINE_DIR } from "../../core/platform";
import { clearParkedState, writeParkedState } from "../backups/move-lease";
import * as bridges from "../bridges/bridges";
import * as voice from "../processes/voice";
import { jobArgsOf } from "../processes/voice";
import {
  satellitePaths,
  writeSatelliteConfig,
} from "../watcher/satellite-store";
import { applyExitOverride } from "./cli-output";
import { buildVoiceCommand, startCommand } from "./voice-command";

/** What a checkout answers once `voice run` reached its action: a child runs only in Life.app's helper. */
const NOT_THE_HELPER = 2;
// Demo, 11 Dec 2026: launchd runs `voice run <child> --build=… --launch=…`; the command refused both as unknown
// options, so no voice child started.
describe("voice run", (): void => {
  it("voice-run-takes-launchd-stamps: the arguments launchd's plist carries parse as `voice run <child>`", async (): Promise<void> => {
    const launch = { args: [], binary: "/app/Helpers/life", env: {} };
    const args = jobArgsOf("server", launch, "b1");
    const slot = { code: 0 };
    // A refused parse throws.
    await applyExitOverride(buildVoiceCommand(slot)).parseAsync(
      args.slice(args.indexOf("voice") + 1),
      { from: "user" }
    );
    expect(slot.code).toBe(NOT_THE_HELPER);
  });
});

describe("voice start while parked", (): void => {
  it("voice-start-skips-when-move-parked: a parked computer never restarts voice jobs on refresh or start", async (): Promise<void> => {
    const logged: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (chunk) => {
        logged.push(String(chunk));
        return true;
      }
    );
    const stopBridgesSpy = spyOn(bridges, "stopBridges").mockResolvedValue(
      undefined
    );
    const voiceStopSpy = spyOn(voice, "voiceStop").mockResolvedValue(undefined);
    writeParkedState({
      hostId: "host-parked-voice-test",
      parkedAt: "2026-12-25T10:00:00.000Z",
      repository: "/tmp/made-up-backup/restic",
      version: 1,
    });
    try {
      expect(await startCommand(true)).toBe(0);
      expect(await startCommand(false)).toBe(0);
      expect(logged).toEqual([
        "voice: parked for move\n",
        "voice: parked for move\n",
      ]);
      expect(stopBridgesSpy).toHaveBeenCalledTimes(2);
    } finally {
      clearParkedState();
      writeSpy.mockRestore();
      stopBridgesSpy.mockRestore();
      voiceStopSpy.mockRestore();
    }
  });

  it("voice-start-skips-when-helper: a helper Mac never restarts voice jobs on refresh or start", async (): Promise<void> => {
    const logged: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (chunk) => {
        logged.push(String(chunk));
        return true;
      }
    );
    const stopBridgesSpy = spyOn(bridges, "stopBridges").mockResolvedValue(
      undefined
    );
    const voiceStopSpy = spyOn(voice, "voiceStop").mockResolvedValue(undefined);
    const sat = satellitePaths(join(MACHINE_DIR, "satellite"));
    mkdirSync(sat.root, { recursive: true });
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: true },
        origin: "https://sample-host.example.test",
      },
      sat.root
    );
    try {
      expect(await startCommand(true)).toBe(0);
      expect(await startCommand(false)).toBe(0);
      expect(logged).toEqual([
        "voice: parked for move\n",
        "voice: parked for move\n",
      ]);
      expect(stopBridgesSpy).not.toHaveBeenCalled();
    } finally {
      rmSync(sat.config, { force: true });
      writeSpy.mockRestore();
      stopBridgesSpy.mockRestore();
      voiceStopSpy.mockRestore();
    }
  });
});

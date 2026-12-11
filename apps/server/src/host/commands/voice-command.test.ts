import { describe, expect, it } from "bun:test";
import { jobArgsOf } from "../processes/voice";
import { applyExitOverride } from "./cli-output";
import { buildVoiceCommand } from "./voice-command";

/** What a checkout answers once `voice run` reached its action: a child runs only in Life.app's helper. */
const NOT_THE_HELPER = 2;

// Demo, 11 Dec 2026: launchd runs `voice run <child> --build=… --launch=…`; the command refused both as unknown
// options, so no voice child started.
describe("voice run", (): void => {
  it("voice-run-takes-launchd-stamps: the arguments launchd's plist carries parse as `voice run <child>`", async (): Promise<void> => {
    const launch = { args: [], binary: "/app/Helpers/voice-quiet", env: {} };
    const args = jobArgsOf("quiet", launch, "b1");
    const slot = { code: 0 };
    // A refused parse throws.
    await applyExitOverride(buildVoiceCommand(slot)).parseAsync(
      args.slice(args.indexOf("voice") + 1),
      { from: "user" }
    );
    expect(slot.code).toBe(NOT_THE_HELPER);
  });
});

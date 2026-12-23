import { Command } from "commander";

import { notDone } from "../../core/refused";
import { hostPlatform } from "../platform/host-platform";
import type { ScreenCheck } from "../platform/host-platform-contract";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

/** What setup's "Let your computer reach you" page walks through, in its order: the access checks behind its three rows. */
const COMPUTER_SCREEN_CHECKS = [
  "screen_recording",
  "microphone",
  "accessibility",
] as const satisfies readonly ScreenCheck[];

/** Builds `bun life computer-screen`: that page's permissions as they stand now, and `ask <check>`, which shows him the one to turn on. */
export function buildComputerScreenCommand(slot: ExitSlot): Command {
  const cmd = new Command("computer-screen");
  addSub(cmd, "status", slot, () =>
    refusingCommand(async () =>
      printJson(await hostPlatform.screenAccess.read())
    )
  );
  addSub(cmd, "ask <check>", slot, (asked: string) =>
    refusingCommand(async () => {
      const check = COMPUTER_SCREEN_CHECKS.find((c) => c === asked);
      if (check === undefined) {
        throw notDone(
          `computer-screen ask takes ${COMPUTER_SCREEN_CHECKS.join(", ")}.`
        );
      }
      await hostPlatform.screenAccess.ask(check);
      return printJson({ asked: check });
    })
  );
  return cmd;
}

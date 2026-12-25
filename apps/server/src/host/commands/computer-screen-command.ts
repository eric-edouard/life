import { Command } from "commander";

import { clock, MIN } from "../../core/clock";
import { notDone } from "../../core/refused";
import { screenWordsRefOf } from "../../memory/refs/refs";
import { readScreenWordsDaySummary } from "../../memory/search/search";
import { deleteFromMemoryAndTodoItems } from "../acts/deletion-door";
import { deletionThreadReads } from "../life-thread/life-thread";
import { hostPlatform } from "../platform/host-platform";
import type { ScreenCheck } from "../platform/host-platform-contract";
import { isValidBcp47Tag } from "../platform/screen-windows";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

/** What setup's computer-screen flow walks through, in its order: the access checks behind its rows. */
const COMPUTER_SCREEN_CHECKS = [
  "screen_recording",
  "microphone",
  "accessibility",
] as const satisfies readonly ScreenCheck[];

/**
 * Builds `bun life computer-screen`: permissions status, `ask <check>`, `ocr-status`, `install-ocr <language>`,
 * `today` (today's screen-words count & marks), and `forget <minutes>` (owner tap deletion through `deleteFromMemoryAndTodoItems`).
 */
export function buildComputerScreenCommand(slot: ExitSlot): Command {
  const cmd = new Command("computer-screen");
  addSub(cmd, "status", slot, () =>
    refusingCommand(async () =>
      printJson(await hostPlatform.screenAccess.read())
    )
  );
  addSub(cmd, "ocr-status", slot, () =>
    refusingCommand(async () =>
      printJson(
        hostPlatform.screenAccess.ocrStatus
          ? await hostPlatform.screenAccess.ocrStatus()
          : { ok: true }
      )
    )
  );
  addSub(cmd, "install-ocr <language>", slot, (language: string) =>
    refusingCommand(async () => {
      if (!isValidBcp47Tag(language)) {
        throw notDone(`invalid language tag: ${language}`);
      }
      if (!hostPlatform.screenAccess.installOcr) {
        throw notDone("OCR language installation is only needed on Windows.");
      }
      const status = await hostPlatform.screenAccess.installOcr(language);
      return printJson({ language, status });
    })
  );
  addSub(cmd, "today", slot, () =>
    refusingCommand(() => printJson(readScreenWordsDaySummary()))
  );
  addSub(cmd, "forget <minutes>", slot, (raw: string) =>
    refusingCommand(async () => {
      const minutes = Number(raw);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
        throw notDone("forget takes a number of minutes between 1 and 1440.");
      }
      const now = clock();
      const from = new Date(now.getTime() - minutes * MIN).toISOString();
      const ref = screenWordsRefOf({ from, to: now.toISOString() });
      const said = `forget last ${minutes} minutes of screen`;
      let preview: Awaited<ReturnType<typeof deleteFromMemoryAndTodoItems>>;
      try {
        preview = await deleteFromMemoryAndTodoItems(
          { refs: [ref], said },
          deletionThreadReads
        );
      } catch (error) {
        if (error instanceof Error && /no screen words/i.test(error.message)) {
          return printJson({ forgotten: 0, ref });
        }
        throw error;
      }
      if (!("confirm" in preview)) {
        return printJson({ forgotten: 0, ref });
      }
      const done = await deleteFromMemoryAndTodoItems(
        { confirm: preview.confirm, refs: [ref], said },
        deletionThreadReads
      );
      return printJson({ done, ref });
    })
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

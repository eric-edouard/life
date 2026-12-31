import { Command } from "commander";

import { notDone } from "../../core/refused";
import { convertInstructionsToV2 } from "../../memory/matters/convert-instructions-v2";
import type {
  Effect,
  OwnerInstruction,
} from "../../memory/matters/instructions";
import { readInstructions } from "../../memory/matters/instructions";
import { matterOpsOf } from "../../memory/matters/matter-controls";
import { applyInstruction } from "../../memory/matters/matter-direct";
import { readInstructionsView } from "../../memory/reads/memory-holdings";
import { deleteFromMemoryAndTodoItems } from "../acts/deletion-door";
import { deletionThreadReads } from "../life-thread/life-thread";
import { hostObserverReaders } from "../matters/observer-readers";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

// `bun life instructions`: his instructions from a shell, run by his own sessions on his words (`--said`), never by a
// registered agent (`host/cli.ts` refuses the writes under the agents' mark (`UNDER_AGENT_ENV`)).

function lineOf(id: string | undefined) {
  const line = readInstructions().find((i) => i.id === id);
  if (!line) {
    throw notDone(`no instruction ${id ?? "named"}.`);
  }
  return line;
}

/** A line's code effect as the writer takes it again (`effect`, `about`, `alert`): a replacement keeps it unless given. */
function effectArgsOf(was: OwnerInstruction, effect?: Effect) {
  if (effect !== undefined) {
    return { about: was.effect?.about, effect };
  }
  if (was.effect === undefined) {
    return {};
  }
  return {
    about: was.effect.about,
    effect: was.effect.kind,
    ...(was.effect.spec ? { alert: was.effect.spec } : {}),
  };
}

/** Builds `bun life instructions` (`list|add|replace|end|delete|convert-v2`). Zero options on `instructions` itself. */
export function buildInstructionsCommand(slot: ExitSlot): Command {
  const cmd = new Command("instructions");
  addSub(
    cmd,
    "list",
    slot,
    (v: { allLines?: boolean; scope?: string }) =>
      refusingCommand(async () =>
        printJson(
          await readInstructionsView({ history: v.allLines, scope: v.scope })
        )
      ),
    { options: ["--scope <scope>", "--all-lines"] }
  );
  addSub(
    cmd,
    "add",
    slot,
    (v: {
      about?: string;
      effect?: Effect;
      said: string;
      scope?: string;
      text?: string;
      until?: string;
    }) =>
      refusingCommand(async () => {
        if (v.effect === "send-on-schedule") {
          throw notDone(
            "only the main session on his words of this turn, or his own Life app, may set `send-on-schedule`."
          );
        }
        return printJson(
          await applyInstruction(
            {
              about: v.about,
              effect: v.effect,
              said: v.said,
              scope: v.scope ?? "everything",
              text: v.text ?? "",
              until: v.until,
            },
            matterOpsOf(hostObserverReaders())
          )
        );
      }),
    {
      options: [
        "--scope <words>",
        "--effect <effect>",
        "--about <subject>",
        "--text <text>",
        "--until <iso>",
      ],
      required: ["--said <words>"],
    }
  );
  addSub(
    cmd,
    "replace <id>",
    slot,
    (
      id: string,
      v: { effect?: Effect; said: string; text?: string; until?: string }
    ) =>
      refusingCommand(async () => {
        const was = lineOf(id);
        if (
          v.effect === "send-on-schedule" ||
          (v.effect === undefined && was.effect?.kind === "send-on-schedule")
        ) {
          throw notDone(
            "only the main session on his words of this turn, or his own Life app, may set or renew `send-on-schedule`."
          );
        }
        return printJson(
          await applyInstruction(
            {
              ...effectArgsOf(was, v.effect),
              replaces: was.id,
              said: v.said,
              scope: was.scope,
              text: v.text ?? "",
              until: v.until,
            },
            matterOpsOf(hostObserverReaders())
          )
        );
      }),
    {
      options: ["--effect <effect>", "--text <text>", "--until <iso>"],
      required: ["--said <words>"],
    }
  );
  addSub(
    cmd,
    "end <id>",
    slot,
    (id: string, v: { said: string }) =>
      refusingCommand(async () => {
        const was = lineOf(id);
        return printJson(
          await applyInstruction(
            {
              ...effectArgsOf(was),
              replaces: was.id,
              said: v.said,
              scope: was.scope,
              text: was.text,
              until: "now",
            },
            matterOpsOf(hostObserverReaders())
          )
        );
      }),
    { required: ["--said <words>"] }
  );
  addSub(
    cmd,
    "delete <id>",
    slot,
    (id: string, v: { digest?: string; said: string }) =>
      refusingCommand(async () =>
        printJson(
          await deleteFromMemoryAndTodoItems(
            {
              confirm: v.digest,
              refs: [lineOf(id).id],
              said: v.said,
            },
            deletionThreadReads
          )
        )
      ),
    { options: ["--digest <confirm>"], required: ["--said <words>"] }
  );
  // One-time, his yes of 17 Dec 2026: run once from the live checkout, then deleted with its converter.
  addSub(
    cmd,
    "convert-v2",
    slot,
    (v: { dryRun?: boolean }) =>
      // An owner write (`OWNER_WRITES`): refused to a registered agent by `host/cli.ts` and the send guard.
      refusingCommand(async () => {
        const done = await convertInstructionsToV2({ dryRun: v.dryRun });
        if (done === null) {
          throw notDone(
            "another run holds the memory lock; try again once it ends."
          );
        }
        return printJson(done);
      }),
    { options: ["--dry-run"] }
  );
  return cmd;
}

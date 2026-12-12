import { Command } from "commander";
import { applyInstruction } from "../../memory/ledger/apply-instruction";
import type { EFFECTS } from "../../memory/ledger/instructions";
import { readInstructions } from "../../memory/ledger/instructions";
import { matterOpsOf } from "../../memory/matters/matter-catch";
import { readInstructionsView } from "../../memory/reads/instructions-view";
import { deleteFromMemoryAndTodoItems } from "../acts/deletion-door";
import { hostObserverReaders } from "../matters/observer-readers";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

// `bun life instructions`: his instructions from a shell, run by his own sessions on his words (`--said`), never by a
// registered agent (`host/cli.ts` refuses the writes under `LIFE_DESK_AGENT`).

type Effect = (typeof EFFECTS)[number];

function lineOf(id: string | undefined) {
  const line = readInstructions().find((i) => i.id === id);
  if (!line) {
    throw new Error(`Not done: no instruction ${id ?? "named"}.`);
  }
  return line;
}

const effectOf = (e: string | undefined) =>
  e === "what-to-ask" ? undefined : (e as Effect | undefined);

/** Builds `bun life instructions` (`list|add|replace|end|delete`). Zero options on `instructions` itself. */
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
      effect?: Effect;
      said: string;
      scope?: string;
      text?: string;
      until?: string;
    }) =>
      refusingCommand(async () =>
        printJson(
          await applyInstruction(
            {
              effect: v.effect,
              said: v.said,
              scope: v.scope ?? "",
              text: v.text ?? "",
              until: v.until,
            },
            matterOpsOf(hostObserverReaders()),
            true
          )
        )
      ),
    {
      options: [
        "--scope <scope>",
        "--effect <effect>",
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
        return printJson(
          await applyInstruction(
            {
              effect: v.effect ?? effectOf(was.effect),
              replaces: was.id,
              said: v.said,
              scope: was.scope,
              text: v.text ?? "",
              until: v.until,
            },
            matterOpsOf(hostObserverReaders()),
            true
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
              effect: effectOf(was.effect),
              replaces: was.id,
              said: v.said,
              scope: was.scope,
              text: was.text,
              until: "now",
            },
            matterOpsOf(hostObserverReaders()),
            true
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
          await deleteFromMemoryAndTodoItems({
            confirm: v.digest,
            refs: [lineOf(id).id],
            said: v.said,
          })
        )
      ),
    { options: ["--digest <confirm>"], required: ["--said <words>"] }
  );
  return cmd;
}

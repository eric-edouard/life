import { Command } from "commander";
import { applyInstruction } from "../memory/apply-instruction";
import { EFFECTS, readInstructions } from "../memory/instructions";
import { readInstructionsView } from "../memory/instructions-view";
import {
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";

// `bun life instructions`: his instructions from a shell, run by his own sessions on his words (`--said`), never by a
// desk agent (`host/cli.ts` refuses the writes under `LIFE_DESK_AGENT`). The same reads and writers as the connector's
// `read_instructions` and `record_instruction` (`applyInstruction`); a delete is `deleteFromMemory`'s preview, then
// its write on `--digest`.

type Effect = (typeof EFFECTS)[number];

/** The line `id` he gave, in force or not. */
function lineOf(id: string | undefined) {
  const line = readInstructions().find((i) => i.id === id);
  if (!line) {
    throw new Error(`Not done: no instruction ${id ?? "named"}.`);
  }
  return line;
}

/** Builds `bun life instructions` (`list|add|replace|end|delete`). Zero options on `instructions` itself. */
export function buildInstructionsCommand(slot: ExitSlot): Command {
  const cmd = new Command("instructions").description(
    `His instructions (effects: ${EFFECTS.join(", ")})`
  );

  cmd
    .command("list")
    .description("List instructions")
    .option("--scope <scope>", "filter by scope")
    .option("--all-lines", "include replaced and ended lines")
    .action(
      setExit(slot, (v: { allLines?: boolean; scope?: string }) =>
        refusingCommand(async () =>
          printJson(
            await readInstructionsView({
              history: v.allLines,
              scope: v.scope,
            })
          )
        )
      )
    );

  cmd
    .command("add")
    .description("Add an instruction on his words")
    .option("--scope <scope>", "instruction scope")
    .option("--effect <effect>", `effect (${EFFECTS.join(", ")})`)
    .option("--text <text>", "instruction text")
    .requiredOption("--said <words>", "his words")
    .option("--until <iso>", "expiry ISO instant")
    .action(
      setExit(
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
                {},
                true
              )
            )
          )
      )
    );

  cmd
    .command("replace")
    .description("Replace an existing instruction on his words")
    .argument("<id>", "instruction id")
    .option("--effect <effect>", `effect (${EFFECTS.join(", ")})`)
    .option("--text <text>", "instruction text")
    .requiredOption("--said <words>", "his words")
    .option("--until <iso>", "expiry ISO instant")
    .action(
      setExit(
        slot,
        (
          id: string,
          v: {
            effect?: Effect;
            said: string;
            text?: string;
            until?: string;
          }
        ) =>
          refusingCommand(async () => {
            const was = lineOf(id);
            return printJson(
              await applyInstruction(
                {
                  effect:
                    v.effect ??
                    (was.effect === "what-to-ask" ? undefined : was.effect),
                  replaces: was.id,
                  said: v.said,
                  scope: was.scope,
                  text: v.text ?? "",
                  until: v.until,
                },
                {},
                true
              )
            );
          })
      )
    );

  cmd
    .command("end")
    .description("End an instruction on his words")
    .argument("<id>", "instruction id")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (id: string, v: { said: string }) =>
        refusingCommand(async () => {
          // End: a line replacing it that holds until now, so neither holds; History can turn it back on.
          const was = lineOf(id);
          return printJson(
            await applyInstruction(
              {
                effect: was.effect === "what-to-ask" ? undefined : was.effect,
                replaces: was.id,
                said: v.said,
                scope: was.scope,
                text: was.text,
                until: "now",
              },
              {},
              true
            )
          );
        })
      )
    );

  cmd
    .command("delete")
    .description("Preview or delete an instruction on his words")
    .argument("<id>", "instruction id")
    .requiredOption("--said <words>", "his words")
    .option("--digest <confirm>", "preview confirmation digest")
    .action(
      setExit(slot, (id: string, v: { digest?: string; said: string }) =>
        refusingCommand(async () =>
          printJson(
            await deleteFromMemoryAndTodoItems({
              confirm: v.digest,
              refs: [lineOf(id).id],
              said: v.said,
            })
          )
        )
      )
    );

  return cmd;
}

export const instructionsCommand = (args: string[]) =>
  runCommander(buildInstructionsCommand, args);

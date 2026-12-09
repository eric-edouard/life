import { parseArgs } from "node:util";
import { clock } from "../core/clock";
import { applyInstruction } from "../memory/apply-instruction";
import { EFFECTS, readInstructions } from "../memory/instructions";
import { readInstructionsView } from "../memory/instructions-view";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";

// `bun life instructions`: his instructions from a shell, run by his own sessions on his words (`--said`), never by a
// desk agent (`host/cli.ts` refuses the writes under `LIFE_DESK_AGENT`). The same reads and writers as the connector's
// `read_instructions` and `record_instruction` (`applyInstruction`); a delete is `deleteFromMemory`'s preview, then
// its write on `--digest`.

const USAGE = `usage: bun life instructions list [--scope <scope>] [--all-lines]
  | add --scope <scope> [--effect <effect>] --text '…' --said '…' [--until <ISO>]
  | replace <ins_id> [--effect <effect>] --text '…' --said '…' [--until <ISO>]
  | end <ins_id> --said '…'
  | delete <ins_id> --said '…' [--digest <confirm>]
effects: ${EFFECTS.join(", ")}`;

const OPTIONS = {
  "all-lines": { type: "boolean" },
  digest: { type: "string" },
  effect: { type: "string" },
  said: { type: "string" },
  scope: { type: "string" },
  text: { type: "string" },
  until: { type: "string" },
} as const;

const print = (v: unknown) => {
  console.log(JSON.stringify(v, null, 2));
  return 0;
};

/** The line `id` he gave, in force or not. */
function lineOf(id: string | undefined) {
  const line = readInstructions().find((i) => i.id === id);
  if (!line) {
    throw new Error(`Not done: no instruction ${id ?? "named"}.`);
  }
  return line;
}

/** Runs `bun life instructions <verb> …`; a usage mistake prints the usage, a refusal its reason. */
export async function instructionsCommand(args: string[]) {
  try {
    return await run(args);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

async function run(args: string[]) {
  // The verb first, always: the desk's refusal and the send guard read it there (`OWNER_WRITES`, `host/cli.ts`).
  const [verb = "", ...rest] = args;
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    args: rest,
    options: OPTIONS,
  });
  const [id] = positionals;
  const effect = v.effect as (typeof EFFECTS)[number] | undefined;
  if (verb === "list") {
    return print(
      await readInstructionsView({ history: v["all-lines"], scope: v.scope })
    );
  }
  if (!v.said) {
    console.error(USAGE);
    return 2;
  }
  switch (verb) {
    case "add":
      return print(
        await applyInstruction(
          {
            effect,
            said: v.said,
            scope: v.scope ?? "",
            text: v.text ?? "",
            until: v.until,
          },
          {},
          true
        )
      );
    case "replace": {
      const was = lineOf(id);
      return print(
        await applyInstruction(
          {
            effect:
              effect ?? (was.effect === "what-to-ask" ? undefined : was.effect),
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
    }
    case "end": {
      // End: a line replacing it that holds until now, so neither holds; History can turn it back on.
      const was = lineOf(id);
      return print(
        await applyInstruction(
          {
            effect: was.effect === "what-to-ask" ? undefined : was.effect,
            replaces: was.id,
            said: v.said,
            scope: was.scope,
            text: was.text,
            until: clock().toISOString(),
          },
          {},
          true
        )
      );
    }
    case "delete":
      return print(
        await deleteFromMemoryAndTodoItems({
          confirm: v.digest,
          refs: [lineOf(id).id],
          said: v.said,
        })
      );
    default:
      console.error(USAGE);
      return 2;
  }
}
